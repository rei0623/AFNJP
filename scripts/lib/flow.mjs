/**
 * AFNJP ─ 記事の下書きから投稿までの流れ（Discord 側の本体）
 *
 *   collect … #記事下書き に貼られたリンク（lib/links.mjs）と、#一次情報ウォッチ の新着のうち、✅ が付いたものと
 *             自動の対象（lib/auto.mjs）を受け付ける（📝 を付ける）
 *   draft   … 書けた記事を #記事下書き に出す。書けなければ理由を出す
 *   publish … 「確認なし」の下書きと、✅（または番号）が付いた下書きを、その部屋のフォーラムへ投稿する
 *   fix     … 投稿ずみの操作盤への返信どおりに、投稿を直す（lib/fix.mjs）
 *
 * 状態の置き場所:
 *   リポジトリにも KV にも書かない。Discord のメッセージに Bot が付けた印と、
 *   #記事下書き の操作盤そのものが記録になる。人が見て分かり、ずれようがない。
 *
 * 二重投稿を防ぐ歯止め（どれか1つが効けば止まる）:
 *   - 投稿した下書きには 🚀 を付ける
 *   - 操作盤を「投稿した」に書き換える
 *   - 投稿の直前に、Bot が立てた同名のスレッドが既に無いかを見る
 *
 * 承認できる人:
 *   #一次情報ウォッチ と #リークウォッチ は参加者にも見えるので、✅ なら誰のものでもよいことにはしない。
 *   サーバーの所有者と、ARTICLE_APPROVERS に書いた人の印だけを数える。直す指示の返信も同じ。
 */

import {
    APPROVE, FIRST, SECOND, THIRD, REJECT, RETRY, CLAIMED, DONE, DROPPED,
    articleRooms, isDraftRoom, readPanel, chosenRoom, roomInReply, picksFor, decideRooms,
    draftPanel, failedPanel, closedPanel, postedNote, threadNameOf, contentOf, tidy, problemsOf,
} from './article.mjs';
import { rankRooms } from './rooms.mjs';
import { isRankingThread } from './arena.mjs';
import { PERM, permissionsIn } from './discord.mjs';
import { MANUAL, isAuto, sameKey } from './auto.mjs';
import { HOLDS } from './review.mjs';
import { articlesByUrl, isLinkPost, isX, itemOf, urlKey } from './links.mjs';
import { LEAK_ROOM, hasConfidence, isLeakUrl, leakWatchRoom } from './leak.mjs';

const HOUR = 3600 * 1000;
/** これより古い新着の ✅ は拾わない。導入した日に、昔付けた ✅ の記事が一斉に作られるのを防ぐ */
const WATCH_WINDOW = 72 * HOUR;
/** Claude プランの利用枠に当たった記事を、次に自動で試すまでの間隔 */
const LIMIT_RETRY = 1 * HOUR;
/** #記事下書き をどこまで遡るか（1ページ100通、下書き1本で2通）。約150本ぶんの承認待ちを見る */
export const DRAFT_PAGES = 3;
/** 1回の実行で投稿する上限。事故ったときに連投しないための歯止め */
const MAX_PUBLISH = 3;

/** 書けなかった理由の文面。モデルやページの文をそのまま出さず、必ずここから選ぶ */
export const REASONS = {
    unreadable: 'ページの内容を読み取れませんでした（サイトがアクセスを断ったか、本文が取れなかった可能性があります）',
    limit: 'Claude プランの利用枠に達しました。枠が戻りしだい自動で書きます（1時間おきに試します）',
    auth: 'Claude にサインインできませんでした。CLAUDE_CODE_OAUTH_TOKEN の期限切れか、値の間違いの可能性があります',
    shape: '記事が決まりの形になりませんでした',
    error: '記事を書く処理が途中で止まりました',
    other_kind: '読んでみると、自動で記事にする種類の発表ではなさそうでした',
    duplicate: '同じ発表の記事が、もうあるようです',
    same_link: 'このリンクの記事は、もうあります',
    only_x: 'X のリンクは読めないので、記事にしていません。会社の公式ブログや公式サイトのページのリンクを、新しいメッセージで貼ってください',
    link_unreadable: 'ページの内容を読み取れませんでした。サイトが自動での読み取りを断っているか、開いたあとに中身を組み立てるページかもしれません。同じ発表の別の公式ページがあれば、そのリンクを新しいメッセージで貼ってください',
};
/** 失敗ではなく、自動では書かないと決めたもの */
const PASSED = new Set(['other_kind', 'duplicate', 'same_link', 'only_x']);

/** 書く側から来た短い文を、リンクもメンションも装飾も効かない1行にする */
const safeLine = s => String(s).replace(/https?:\/\/\S+/g, '（URL）').replace(/[<>@`*_~|\[\]\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90);

const mark = (message, emoji) => (message.reactions || []).find(r => r.emoji?.name === emoji);
/** Discord は 🗑️ のような異体字つきの絵文字を、付きでも無しでも返すことがある */
export const markedByMe = (message, emoji) =>
    Boolean(mark(message, emoji)?.me || mark(message, emoji.replace('\uFE0F', ''))?.me);

/** サーバーの状態を1回だけ読んで、以後の処理で使い回す */
export async function openGuild(d, { guildId, watchChannelId, approvers = [] }) {
    const [me, guild, channels] = [
        await d.get('/users/@me'), await d.get(`/guilds/${guildId}`), await d.get(`/guilds/${guildId}/channels`),
    ];
    const found = channels.filter(isDraftRoom);
    return {
        guildId, watchChannelId, botId: me.id, channels,
        rooms: articleRooms(channels),
        approvers: new Set([guild.owner_id, ...approvers]),
        draftRooms: found,
        draftRoom: found.length === 1 ? found[0] : null,
        leakWatch: leakWatchRoom(channels), // 無くてもよい。あれば、そこの ✅ も受け付ける
    };
}

/** 下書きの部屋が使える状態か。使えないなら、どうすればよいかを返す */
export function draftRoomProblem(g) {
    if (!g.draftRooms.length) return '「記事下書き」という名前のテキストチャンネルがありません';
    if (g.draftRooms.length > 1) return '名前に「記事下書き」を含むチャンネルが2つ以上あります。1つにしてください';
    const everyone = (g.draftRoom.permission_overwrites || []).find(o => o.id === g.guildId);
    if (!everyone || !(BigInt(everyone.deny) & PERM.VIEW_CHANNEL)) {
        return '#記事下書き が参加者全員に見える設定です。プライベートチャンネルにしてください';
    }
    return null;
}

/** 重複の判定に見せる、最近の記事の見出し（いまフォーラムに出ている投稿の名前） */
const RECENT_WINDOW = 5 * 24 * HOUR;
const RECENT_MAX = 60;
export async function recentTitles(d, g, now = Date.now()) {
    const rooms = new Set(g.rooms.map(r => r.id));
    return ((await d.get(`/guilds/${g.guildId}/threads/active`)).threads || [])
        .filter(t => rooms.has(t.parent_id) && !isRankingThread(t.name))
        .map(t => ({ name: t.name.replace(/^🚨\s*/u, ''), at: Number(BigInt(t.id) >> 22n) + 1420070400000 }))
        .filter(t => now - t.at < RECENT_WINDOW)
        .sort((a, b) => b.at - a.at).slice(0, RECENT_MAX).map(t => t.name);
}

/** その印を、承認できる人が付けているか。Bot だけが付けている印は問い合わせずに弾く */
async function approvedWith(d, g, channelId, message, emoji) {
    const r = mark(message, emoji);
    if (!r || r.count - (r.me ? 1 : 0) < 1) return false;
    const users = await d.whoReacted(channelId, message.id, emoji);
    return users.some(u => g.approvers.has(u.id));
}

export async function history(d, channelId, pages) {
    const out = [];
    for (let i = 0; i < pages; i++) {
        const before = out.length ? `&before=${out.at(-1).id}` : '';
        const page = await d.get(`/channels/${channelId}/messages?limit=100${before}`);
        out.push(...page);
        if (page.length < 100) break;
    }
    return out; // 新しい順
}

/* ═══════════ 1. 受け付ける ═══════════ */

/**
 * ✅ が付いた新着と自動の対象から、これから書くものを選ぶ。✅ が付いたものを先に書く。
 * 書き始める前に 📝 を付ける。付けられなければ書かない（同じ記事を何度も書かないため）。
 */
export async function collect(d, g, { perRun, config = MANUAL, posts = [], now = Date.now(), log = console.log }) {
    const drafts = await history(d, g.draftRoom.id, DRAFT_PAGES);
    const wanted = [], auto = [];
    const room = g.draftRoom.id;

    // もう書いた記事・いま書いている記事を、リンクから引く
    const written = articlesByUrl(posts), inDraft = new Map();
    for (const m of drafts) {
        const p = readPanel(m, g.botId);
        if (['draft', 'posted'].includes(p?.kind) && !inDraft.has(urlKey(p.url))) inDraft.set(urlKey(p.url), p);
    }

    // 人が貼ったリンク。待っている人がいるので、いちばん先に書く
    if (config.links !== null) for (const m of [...drafts].reverse()) {
        if (Date.parse(m.timestamp) <= config.links || now - Date.parse(m.timestamp) > WATCH_WINDOW) continue;
        if (!isLinkPost(m, g.approvers) || markedByMe(m, CLAIMED)) continue;
        const { onlyX, ...item } = itemOf(m);
        const old = inDraft.get(urlKey(item.url)), post = written.get(urlKey(item.url));
        const at = old?.threadId ? `<#${old.threadId}>` : !old && /^\d+$/.test(post?.id ?? '') ? `<#${post.id}>` : '';
        if (onlyX || old || post) {
            await d.react(room, m.id, CLAIMED);
            await d.send('POST', `/channels/${room}/messages`, {
                embeds: [failedPanel({ ...item, passed: true, retry: !onlyX, reason: onlyX ? REASONS.only_x : `${REASONS.same_link}${at ? `: ${at}` : ''}` })],
                ...answerTo(item),
            }).then(msg => onlyX || d.react(room, msg.id, RETRY));
            log(`  − 貼られたリンクを記事にしない（${onlyX ? 'only_x' : 'same_link'}）: ${item.url}`);
            continue;
        }
        wanted.push({ channelId: room, message: m, item });
    }


    // 書けなかったものに 🔁 が付いたら、もう一度書く。
    // 利用枠で止まったものは、🔁 が無くても時間をおいて自動で試す
    for (const m of [...drafts].reverse()) {
        const p = readPanel(m, g.botId);
        if (!['failed', 'limit'].includes(p?.kind) || markedByMe(m, CLAIMED)) continue;
        if (p.link && isX(p.url)) continue; // 読めないので、やり直しても書けない
        const due = p.kind === 'limit' && now - p.at >= LIMIT_RETRY;
        // 枠切れで試し直した後（edited）は、残っている 🔁 で5分ごとに試し続けない
        const asked = !(p.kind === 'limit' && p.edited) && !due && await approvedWith(d, g, g.draftRoom.id, m, RETRY);
        if (!due && !asked) continue;
        wanted.push({
            channelId: g.draftRoom.id, message: m,
            // 🔁 を押したのは人なので、種類や重複はもう問わない
            item: {
                ...(p.link ? await linkAgain(d, g, p) : { watchId: p.watchId, url: p.url, title: p.embed.title }),
                panelId: m.id, ...(p.auto && !asked ? { auto: true } : {}), ...(p.link && asked ? { force: true } : {}),
            },
        });
    }
    // 枠が切れているあいだは、自動の新着を受け付けない。枠を人の ✅ に残し、順番待ちの知らせを増やさないため
    const limited = drafts.some(m => { const p = readPanel(m, g.botId); return p?.kind === 'limit' && now - p.at < LIMIT_RETRY; });

    const watched = [[g.watchChannelId, () => true]];
    // リークの部屋で受け付けるのは、決めた情報源のURLだけ
    if (g.leakWatch.room) watched.push([g.leakWatch.room.id, isLeakUrl]);
    const taken = new Set(); // もう受け付けた発表の見出し
    for (const [channelId, allowed] of watched) for (const m of (await history(d, channelId, 2)).reverse()) {
        const embed = m.embeds?.[0];
        if (m.author?.id !== g.botId || !/^https:\/\//.test(embed?.url || '') || !allowed(embed.url)) continue;
        if (now - new Date(m.timestamp).getTime() > WATCH_WINDOW) continue;
        const key = sameKey(embed.title);
        if (markedByMe(m, CLAIMED)) { taken.add(key); continue; }
        if ((embed.description || '').startsWith('✅')) continue; // 既に記事がある
        const already = inDraft.has(urlKey(embed.url)); // 先に貼られたリンクから書いた。毎時の同期までは ✅ にならない
        const item = { watchId: m.id, url: embed.url, title: embed.title || embed.url };
        if (await approvedWith(d, g, channelId, m, APPROVE)) wanted.push({ channelId, message: m, item });
        else if (!limited && !already && isAuto(m, config, { leak: isLeakUrl(embed.url) })) auto.push({ channelId, message: m, key, item: { ...item, auto: true } });
    }
    for (const w of wanted) taken.add(sameKey(w.item.title));
    for (const { key, ...w } of auto) {
        if (key && taken.has(key)) continue; // 同じ見出しが別のブログにも出ている。✅ を付ければ書ける
        taken.add(key);
        wanted.push(w);
    }

    // 書いても出せないなら、受け付けない（書いた記事が行き場を失い、利用枠も無駄になる）
    const lack = wanted.length ? await lackingIn(d, g, g.draftRoom, NEED.draft) : [];
    if (lack.length) throw new Error(`#記事下書き で Bot に足りない権限: ${lack.join('、')}`);

    const items = [];
    for (const w of wanted) {
        if (items.some(i => urlKey(i.url) === urlKey(w.item.url))) continue;
        if (items.length >= perRun) break; // 残りは次の実行で受け付ける
        await d.react(w.channelId, w.message.id, CLAIMED);
        items.push(w.item);
    }
    log(`✓ 受け付け: ${items.length} 件（待っているもの ${wanted.length} 件）`);
    return items;
}

/** 貼った人への返信にして、通知が届くようにする。貼ったメッセージが消されていても投稿は続ける */
const answerTo = item => item.link ? {
    message_reference: { message_id: item.watchId, fail_if_not_exists: false }, allowed_mentions: { parse: [], replied_user: true },
} : {};

/** やり直すとき、貼られたリンクを元のメッセージから読み直す。消されていたら、操作盤に残っているリンクだけで書く */
async function linkAgain(d, g, p) {
    const saved = { watchId: p.watchId, url: p.url, title: p.embed.title, link: true };
    try {
        const m = await d.get(`/channels/${g.draftRoom.id}/messages/${p.watchId}`);
        const { onlyX, ...item } = itemOf(m);
        return urlKey(item.url) === urlKey(p.url) ? item : saved;
    } catch { return saved; }
}

/* ═══════════ 2. 下書きを出す ═══════════ */

/**
 * 書く側から受け取った結果を下書きとして出す。
 * 書く側は外部のページを読んでいるので、結果を信用せず、ここで形を検査し直す。
 */
export async function postDrafts(d, g, { items, results, posts, config = MANUAL, log = console.log }) {
    const room = g.draftRoom.id;
    const names = g.rooms.map(r => r.name);
    let ok = 0;

    for (const item of items) {
        const r = (results || []).find(x => x?.watchId === item.watchId) || { ok: false, reason: 'error' };
        const article = tidy(r);
        const problems = r.ok ? problemsOf(article, item.refs ?? item.url) : [];
        const leak = isLeakUrl(item.url);
        if (r.ok && leak && !hasConfidence(article.body)) problems.push('確度の行がありません');

        if (!r.ok || problems.length) {
            const limit = !r.ok && r.reason === 'limit', passed = !r.ok && PASSED.has(r.reason);
            const reason = REASONS[r.ok ? 'shape' : item.link && r.reason === 'unreadable' ? 'link_unreadable' : r.reason] || REASONS.error;
            const embed = failedPanel({
                ...item, limit, passed, reason: problems.length ? `${reason}: ${problems.join(' / ')}` : reason,
            });
            if (limit && item.panelId) {
                // まだ枠が戻っていない。知らせを増やさず、同じ操作盤を更新して次の回に回す
                await d.send('PATCH', `/channels/${room}/messages/${item.panelId}`, { embeds: [embed] });
                await d.unreact(room, item.panelId, CLAIMED);
                log(`  … 利用枠待ち: ${item.url}`);
                continue;
            }
            const msg = await d.send('POST', `/channels/${room}/messages`, { embeds: [embed], ...answerTo(item) });
            await d.react(room, msg.id, RETRY);
            log(`  ${passed ? '− 自動では書かない' : '✗ 書けませんでした'}（${r.ok ? 'shape' : r.reason}）: ${item.url}`);
            continue;
        }

        const name = threadNameOf(article.title);
        const content = contentOf(article.body, item.refs ?? item.url);
        const ranked = rankRooms({ url: item.url, title: article.title }, posts, names);
        const leakRoom = leak && g.rooms.find(x => x.name === LEAK_ROOM);
        const picked = leakRoom ? { rooms: [leakRoom], sure: true } : decideRooms(r.rooms, ranked, g.rooms.filter(x => x.name !== LEAK_ROOM));
        const other = g.rooms.find(x => x.name === 'その他');
        const rooms = picked.rooms.length ? picked.rooms : other ? [other] : [], { sure } = picked;
        // 確認なしで出せるのは、投稿先が決まっていて、タグが要らない部屋のときだけ。だめなら ✅ を待つ
        // 見直しを使う設定なら、通っていない記事も止める。hold が null と書かれているものだけが、見直しを通った記事
        const hold = !config.review || r.hold === null ? null
            : { text: HOLDS[r.hold?.why] ?? HOLDS.unread, points: (Array.isArray(r.hold?.points) ? r.hold.points : []).slice(0, 8).map(safeLine) };
        const go = !config.confirm && !hold && Boolean(rooms.length) && !rooms[0].needsTag;

        // 1通目は本文そのもの。リンクの埋め込みも本番と同じに出るので、カバー画像もここで確かめられる
        const body = await d.send('POST', `/channels/${room}/messages`, {
            content, allowed_mentions: { parse: [] },
        });
        const panel = await d.send('POST', `/channels/${room}/messages`, {
            embeds: [draftPanel({ name, url: item.url, rooms, sure, watchId: item.watchId, length: content.length, cut: r.cut, auto: item.auto, go, link: item.link, fixed: Number(r.fixed) || 0, hold })],
            message_reference: { message_id: body.id },
            allowed_mentions: { parse: [] },
        });
        if (!go) for (const e of [...picksFor(sure).slice(0, rooms.length), REJECT]) await d.react(room, panel.id, e);
        if (item.panelId) {
            await d.send('PATCH', `/channels/${room}/messages/${item.panelId}`, {
                embeds: [closedPanel({ title: item.title, url: item.url, footer: { text: `x · watch:${item.watchId}` } }, 'retried', '書けました。新しい下書きを見てください')],
            }).catch(() => { });
        }
        ok++;
        // 実行記録は誰でも読めるので、投稿前の見出しは出さない
        log(`  ✓ 下書き: ${item.url} → ${rooms.map(x => x.name).join(' / ')}${sure ? '' : '（部屋は未定）'}${hold ? '（見直しで止めた）' : ''}`);
    }
    log(`✓ 下書き: ${ok} 件 / 書けなかったもの ${items.length - ok} 件`);
    return ok;
}

/* ═══════════ 3. 投稿する ═══════════ */

/** リンクを貼った人に、投稿できたことを返信で知らせる */
async function tellPosted(d, g, p, threadId) {
    await d.send('POST', `/channels/${g.draftRoom.id}/messages`, {
        content: `${DONE} <#${threadId}> に投稿しました`, ...answerTo({ link: true, watchId: p.watchId }),
    });
    await d.react(g.draftRoom.id, p.watchId, DONE).catch(() => { }); // 貼ったメッセージが消されていてもよい
}

export async function publish(d, g, { log = console.log }) {
    const drafts = await history(d, g.draftRoom.id, DRAFT_PAGES);
    let threads = null; // 必要になったときだけ取る
    let done = 0;

    for (const m of [...drafts].reverse()) {
        const p = readPanel(m, g.botId);
        if (p?.kind !== 'draft' || markedByMe(m, DONE) || markedByMe(m, DROPPED)) continue;

        const pressed = new Set();
        for (const e of [APPROVE, FIRST, SECOND, THIRD, REJECT]) {
            if (await approvedWith(d, g, g.draftRoom.id, m, e)) pressed.add(e);
        }
        if (pressed.has(REJECT)) {
            await d.react(g.draftRoom.id, m.id, DROPPED);
            await d.send('PATCH', `/channels/${g.draftRoom.id}/messages/${m.id}`, {
                embeds: [closedPanel(p.embed, 'dropped', '見送りました')],
            });
            log(`  − 見送り: ${p.url}`);
            continue;
        }

        const reply = drafts.find(x => x.message_reference?.message_id === m.id
            && g.approvers.has(x.author?.id) && roomInReply(x.content));
        const roomId = chosenRoom(p, pressed, reply && roomInReply(reply.content))
            ?? (p.go ? p.rooms[APPROVE] ?? p.rooms[FIRST] : null);
        if (!roomId) continue;
        const target = g.rooms.find(r => r.id === roomId);
        if (!target) { log(`  … 記事の部屋ではないので投稿しません: ${p.url}`); continue; }
        if (done >= MAX_PUBLISH) { log('  … 残りは次回に投稿します'); break; }

        try {
            // 投稿するのは、1通目そのもの
            const body = await d.get(`/channels/${g.draftRoom.id}/messages/${p.bodyId}`);
            if (body.author?.id !== g.botId || !body.content) throw new Error('下書きの本文が見つかりません');

            threads ??= (await d.get(`/guilds/${g.guildId}/threads/active`)).threads || [];
            let thread = threads.find(t => t.owner_id === g.botId && t.name === p.name
                && g.rooms.some(r => r.id === t.parent_id));
            if (thread) {
                log(`  … 既に投稿ずみだったので、印だけ付け直します: ${p.name}`);
            } else {
                thread = await d.send('POST', `/channels/${target.id}/threads`, {
                    name: p.name,
                    message: { content: body.content, allowed_mentions: { parse: [] } },
                });
                done++;
                log(`  ✓ 投稿: ${p.name} → ${target.name}`);
            }
            await d.react(g.draftRoom.id, m.id, DONE)
                .catch(e => log(`  … 🚀 を付けられませんでした: ${e.message}`));
            await d.send('PATCH', `/channels/${g.draftRoom.id}/messages/${m.id}`, {
                embeds: [closedPanel(p.embed, 'posted', postedNote(thread.id, p.go && !p.rooms[APPROVE] ? Object.values(p.rooms).filter(id => id !== roomId) : [], p.notes))],
            });
            if (p.link) await tellPosted(d, g, p, thread.id).catch(e => log(`  … 投稿したことを知らせられませんでした: ${e.message}`));
        } catch (e) {
            // 次回もう一度試す。理由は操作盤に1度だけ書く（5分ごとに書き換え続けない）
            log(`  ✗ 投稿に失敗: ${p.url} — ${e.message}`);
            const note = `⚠ 投稿に失敗しました（${e.status ?? '不明'}）。直ると自動でやり直します`;
            if (!p.embed.description.includes(note)) {
                await d.send('PATCH', `/channels/${g.draftRoom.id}/messages/${m.id}`, {
                    embeds: [{
                        title: p.embed.title, url: p.embed.url, color: p.embed.color,
                        description: `${p.embed.description}\n\n${note}`,
                        footer: { text: p.embed.footer.text },
                    }],
                }).catch(() => { });
            }
        }
    }
    log(`✓ 投稿: ${done} 件`);
    return done;
}

/* ═══════════ 設定の確認（読むだけ） ═══════════ */

const NEED = {
    watch: { VIEW_CHANNEL: 'チャンネルを見る', READ_MESSAGE_HISTORY: 'メッセージ履歴を読む', ADD_REACTIONS: 'リアクションの追加' },
    draft: { VIEW_CHANNEL: 'チャンネルを見る', READ_MESSAGE_HISTORY: 'メッセージ履歴を読む', ADD_REACTIONS: 'リアクションの追加', SEND_MESSAGES: 'メッセージを送信', EMBED_LINKS: '埋め込みリンク' },
    // フォーラムでは「投稿を作成」が SEND_MESSAGES にあたる。
    // 「埋め込みリンク」が無いと参考文献のプレビューが出ず、カバー画像の無い記事になる
    forum: { VIEW_CHANNEL: 'チャンネルを見る', SEND_MESSAGES: '投稿を作成', EMBED_LINKS: '埋め込みリンク' },
};

/** そのチャンネルで Bot に足りない権限の名前を返す */
async function lackingIn(d, g, channel, need) {
    g.member ??= await d.get(`/guilds/${g.guildId}/members/${g.botId}`);
    g.roles ??= await d.get(`/guilds/${g.guildId}/roles`);
    const has = permissionsIn(channel, { guildId: g.guildId, member: g.member, roles: g.roles, userId: g.botId });
    return Object.keys(need).filter(k => !(has & PERM[k])).map(k => need[k]);
}

/** 足りない設定を日本語で並べて返す。空なら準備完了 */
export async function inspect(d, g, { hasWriter }) {
    const out = [];
    if (!hasWriter) out.push('GitHub の Secrets に CLAUDE_CODE_OAUTH_TOKEN がありません');
    const problem = draftRoomProblem(g);
    if (problem) out.push(problem);

    const watch = g.channels.find(c => c.id === g.watchChannelId);
    if (!watch) out.push('#一次情報ウォッチ が見つかりません');
    for (const [label, channel, need] of [['一次情報ウォッチ', watch, NEED.watch], ['記事下書き', g.draftRoom, NEED.draft]]) {
        const lack = channel ? await lackingIn(d, g, channel, need) : [];
        if (lack.length) out.push(`#${label} で Bot に足りない権限: ${lack.join('、')}`);
    }

    // リークの部屋は任意。無いだけなら足りない設定とは数えない
    if (g.leakWatch.room) {
        const lack = await lackingIn(d, g, g.leakWatch.room, NEED.draft);
        if (lack.length) out.push(`#リークウォッチ で Bot に足りない権限: ${lack.join('、')}`);
    } else if (!/がありません$/.test(g.leakWatch.problem)) out.push(g.leakWatch.problem);

    // 部屋は40ほどあるので、足りない権限ごとにまとめる
    const byLack = new Map();
    for (const r of g.rooms) {
        for (const l of await lackingIn(d, g, r.channel, NEED.forum)) byLack.set(l, [...(byLack.get(l) || []), r.name]);
    }
    for (const [l, names] of byLack) {
        out.push(`「${l}」が Bot に無い記事の部屋: ${names.length === g.rooms.length ? `全 ${names.length} 部屋` : names.join('、')}`);
    }
    const tag = g.rooms.filter(r => r.needsTag).map(r => r.name);
    if (tag.length) out.push(`タグ必須の部屋（今の仕組みでは投稿できません）: ${tag.join('、')}`);
    return out;
}
