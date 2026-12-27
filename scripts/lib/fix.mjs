/**
 * AFNJP ─ 投稿したあとの記事を、返信で直す
 *
 * Bot が立てた投稿の本文は、Discord の仕組みで Bot にしか書き換えられない。
 * そこで、#記事下書き に残した操作盤への返信を、直す指示として受け取る。
 * 本文の写しが残っているもの（2026-12-28 より前の記事と、確認を待った記事）は、写しへの返信でもよい。
 *
 *   #部屋名                    … その部屋へ移す（出し直して、返信の無い古い投稿は消す）
 *   古い言葉 → 新しい言葉       … その言葉だけを置き換える（1行に1つ。本文とタイトルの両方）
 *   直した全文                  … 本文をまるごと差し替える
 *
 * タイトルの変更と投稿の削除は、サーバーの持ち主が Discord でそのままできるので、ここでは扱わない。
 *
 * 同じ指示を二度実行しないよう、手を付ける前に返信へ 📝 を付ける。
 * 終わったら結果を返信する。📝 だけ付いて返事が無ければ、途中で止まっている（もう一度返信すればよい）。
 */

import { ARTICLE_LIMIT, CLAIMED, NAME_LIMIT, closedPanel, contentOf, postedNote, readPanel, roomInReply } from './article.mjs';
import { DRAFT_PAGES, history, markedByMe } from './flow.mjs';
import { confidenceOf } from './leak.mjs';

/** 指示どおりに直せないとき。文面はそのまま返信に出す */
class Refuse extends Error { }

const PAIR = /^\s*(.+?)\s*(?:→|⇒|->)\s*(.*?)\s*$/;
const unquote = s => s.replace(/^[「『"“](.*)[」』"”]$/, '$1');

/** 返信が何の指示かを読む */
export function readFix(text = '') {
    const t = text.replace(/\r\n/g, '\n').trim();
    const room = roomInReply(t);
    if (room) return { kind: 'room', room };
    const lines = t.split('\n').filter(l => l.trim());
    if (lines.length && lines.every(l => PAIR.test(l))) {
        return { kind: 'swap', pairs: lines.map(l => { const m = l.match(PAIR); return [m[1], m[2]]; }) };
    }
    if (t.length >= 300 || (t.match(/^##\s+\S/gm) || []).length >= 2) return { kind: 'whole', body: t };
    return { kind: 'unknown' };
}

/** 置き換える。1つでも見つからなければ、何も変えない */
export function swap({ name, content }, pairs) {
    let n = 0;
    for (let [from, to] of pairs) {
        const count = s => s.split(from).length - 1;
        if (!count(name) && !count(content)) [from, to] = [unquote(from), unquote(to)];
        if (from.length < 2) throw new Refuse(`「${from}」は短すぎて、ほかの場所まで変わります。前後の言葉も入れてください`);
        const hits = count(name) + count(content);
        if (!hits) throw new Refuse(`「${from}」が記事に見つかりませんでした。何も変えていません`);
        name = name.split(from).join(to);
        content = content.split(from).join(to);
        n += hits;
    }
    return { name, content, n };
}

/** 差し替える全文を整える。出典のURLと、リークの確度の行は、抜けていたら元の投稿から戻す */
export function whole(body, before, url) {
    let b = body.trim();
    const title = b.match(/^(?:#\s+|🚨)(.*)\n+/u);
    if (title) b = b.slice(title[0].length).trim();
    const level = confidenceOf(before.content);
    if (level && !confidenceOf(b)) b = `${level}\n\n${b}`;
    if (!b.includes(url)) {
        const refs = before.content.match(/\n## 参考文献\n\n((?:- \S+\n?)+)$/)?.[1].trim().split('\n').map(l => l.slice(2));
        b = contentOf(b.replace(/\n#{1,3}\s*参考文献[\s\S]*$/, ''), refs?.includes(url) ? refs : url);
    }
    return { name: title ? `🚨${title[1].replace(/^🚨\s*/u, '').trim()}` : before.name, content: b };
}

function check({ name, content }, url) {
    if (content.length > ARTICLE_LIMIT) throw new Refuse(`直すと本文が${content.length}字になり、上限の${ARTICLE_LIMIT}字を超えます。何も変えていません`);
    if (name.length > NAME_LIMIT || !name.trim()) throw new Refuse('タイトルが空か、長すぎます。何も変えていません');
    if (!content.includes(url)) throw new Refuse('出典のURLが無くなるので、何も変えていません');
}

async function apply(d, g, p, fix) {
    const thread = await d.get(`/channels/${p.threadId}`).catch(e => {
        if (e.status === 404) throw new Refuse('その投稿はもう消えています');
        throw e;
    });
    if (thread.owner_id !== g.botId) throw new Refuse('Bot が出した投稿ではないので直せません');
    const starter = await d.get(`/channels/${thread.id}/messages/${thread.id}`);
    const before = { name: thread.name, content: starter.content };
    const panelTo = async (id, title = p.embed.title) => d.send('PATCH', `/channels/${g.draftRoom.id}/messages/${p.id}`, {
        embeds: [closedPanel({ ...p.embed, title }, 'posted', postedNote(id, [], p.notes))],
    });

    if (fix.kind === 'room') {
        const target = g.rooms.find(r => r.id === fix.room);
        if (!target) throw new Refuse('記事の部屋ではないので、移していません');
        if (target.needsTag) throw new Refuse('タグ必須の部屋なので、移せません');
        if (thread.parent_id === target.id) return 'もうその部屋にあります';
        const moved = await d.send('POST', `/channels/${target.id}/threads`, {
            name: before.name, message: { content: before.content, allowed_mentions: { parse: [] } },
        });
        await panelTo(moved.id);
        const old = `古い投稿 <#${thread.id}> は`;
        if (thread.message_count > 0) return `<#${moved.id}> に出し直しました。${old}返信が付いているので残しました`;
        // 消すには「スレッドの管理」の権限が要る。無ければ持ち主に任せる
        const gone = await d.send('DELETE', `/channels/${thread.id}`).then(() => true, () => false);
        return gone ? `<#${moved.id}> に移しました` : `<#${moved.id}> に出し直しました。${old}Bot では消せないので、長押しして消してください`;
    }

    const after = fix.kind === 'swap' ? swap(before, fix.pairs) : whole(fix.body, before, p.url);
    check(after, p.url);
    // しばらく動きの無い投稿は閉じていて、そのままでは書き換えられない
    if (thread.thread_metadata?.archived) await d.send('PATCH', `/channels/${thread.id}`, { archived: false });
    if (after.content !== before.content) {
        await d.send('PATCH', `/channels/${thread.id}/messages/${thread.id}`, { content: after.content, allowed_mentions: { parse: [] } });
        // 次に写すときのために、手元の写しもそろえる
        if (p.bodyId) await d.send('PATCH', `/channels/${g.draftRoom.id}/messages/${p.bodyId}`, { content: after.content, allowed_mentions: { parse: [] } }).catch(() => { });
    }
    if (after.name !== before.name) {
        await d.send('PATCH', `/channels/${thread.id}`, { name: after.name });
        await panelTo(thread.id, after.name);
    }
    return fix.kind === 'swap' ? `直しました（${after.n}か所）` : '本文を差し替えました';
}

const HOW = '直し方が読み取れませんでした。「古い言葉 → 新しい言葉」、直した全文、`#部屋名` のどれかで返信してください';

export async function applyFixes(d, g, { log = console.log } = {}) {
    const room = g.draftRoom.id;
    const drafts = await history(d, room, DRAFT_PAGES);
    const byId = new Map(drafts.map(m => [m.id, m]));
    const byBody = new Map(drafts.filter(m => m.author?.id === g.botId && m.message_reference?.message_id).map(m => [m.message_reference.message_id, m]));
    // リンクを貼った人には「投稿しました」と返信している。そこや、貼ったメッセージへの返信でも直せるようにする
    const byLink = new Map(drafts.map(m => [m, readPanel(m, g.botId)]).filter(([, p]) => p?.link && p.kind === 'posted').map(([m, p]) => [p.watchId, m]));
    let n = 0;

    for (const m of [...drafts].reverse()) {
        const to = m.message_reference?.message_id;
        if (!to || !g.approvers.has(m.author?.id) || markedByMe(m, CLAIMED)) continue;
        const panel = [byId.get(to), byBody.get(to), byLink.get(to), byLink.get(byId.get(to)?.message_reference?.message_id), m.referenced_message].find(x => x && readPanel(x, g.botId)?.kind === 'posted');
        const p = panel && readPanel(panel, g.botId);
        // 投稿より前の返信は、投稿先を選んだときのもの
        if (!p?.threadId || BigInt(m.id) < BigInt(p.threadId)) continue;

        await d.react(room, m.id, CLAIMED);
        let answer;
        try {
            const fix = readFix(m.content);
            answer = fix.kind === 'unknown' ? HOW : await apply(d, g, p, fix);
            n++;
        } catch (e) {
            answer = e instanceof Refuse ? e.message : `直せませんでした（${e.status ?? '不明'}）。もう一度返信すると、やり直します`;
            log(`  ✗ 直せませんでした: ${p.url}${e instanceof Refuse ? '' : ` — ${e.message}`}`);
        }
        await d.send('POST', `/channels/${room}/messages`, {
            content: answer, message_reference: { message_id: m.id }, allowed_mentions: { parse: [] },
        });
    }
    if (n) log(`✓ 直す指示: ${n} 件`);
    return n;
}
