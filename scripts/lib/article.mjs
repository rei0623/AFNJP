/**
 * AFNJP ─ 記事の下書きと投稿まわりの、通信をしない純粋な処理
 *
 * article-flow.mjs（Discord 側）と write-article.mjs（記事を書く側）の両方が使う。
 * 記事を書くのはモデルだが、「出してよい形か」を決めるのはここ（コード側）。
 */

/* ═══════════ 印 ═══════════ */

/** 人が付ける印 */
export const APPROVE = '✅';
export const FIRST = '1️⃣';
export const SECOND = '2️⃣';
export const THIRD = '3️⃣';
export const REJECT = '❌';
export const RETRY = '🔁';

/** Bot が付ける印。これが「済んだかどうか」の記録そのものになる */
export const CLAIMED = '📝';   // 記事の作成を受け付けた
export const DONE = '🚀';      // 投稿した
export const DROPPED = '🗑️';   // 見送った

/**
 * 投稿先の候補と、それを選ぶ印。上から順に第1〜第3候補。
 * 部屋に自信があるときだけ第1候補を ✅ にする。自信が無いときは 1️⃣ にして、
 * 「とりあえず ✅」で意図しない部屋へ出るのを防ぐ。
 */
export const picksFor = sure => [sure ? APPROVE : FIRST, SECOND, THIRD];

/* ═══════════ 部屋 ═══════════ */

/*
 * 記事の部屋かどうかの線引き。sync-discord.mjs の同名の定数と同じ内容にしておくこと。
 * ずれると「投稿したのにサイトに載らない部屋」ができる（article.test.mjs で一致を見ている）。
 */
export const PRIVATE_CATEGORIES = [/運営/, /保管庫/];
export const NON_ARTICLE_CATEGORIES = [/運営/, /保管庫/, /Welcome/i, /コミュニティ/, /デイリーレポート/];
const FORUM_TYPES = new Set([15, 16]);
/** フォーラムの「タグ必須」の印 */
const REQUIRE_TAG = 1 << 4;

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2190}-\u{2BFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;

/** チャンネル名から飾りを落とす（sync-discord.mjs の clean と同じ） */
export function clean(name = '') {
    return name
        .replace(EMOJI, '')
        .replace(/[｜|・:：]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[-_\s]+|[-_\s]+$/g, '');
}

/** サーバーのチャンネル一覧から、記事を投稿してよい部屋だけを取り出す */
export function articleRooms(channels) {
    const cats = new Map(channels.filter(c => c.type === 4)
        .map(c => [c.id, clean(c.name).replace(/^[=＝\-—\s]+|[=＝\-—\s]+$/g, '').trim() || c.name]));
    return channels
        .filter(c => FORUM_TYPES.has(c.type))
        .map(c => ({
            id: c.id,
            name: clean(c.name),
            category: cats.get(c.parent_id) ?? 'その他',
            needsTag: Boolean((c.flags || 0) & REQUIRE_TAG),
            channel: c,
        }))
        .filter(r => r.name && !NON_ARTICLE_CATEGORIES.some(re => re.test(r.category)));
}

/** 下書きを出す部屋。名前で探すので、IDを設定に書かなくてよい */
export const isDraftRoom = c => c.type === 0 && /記事.?下書き/.test(clean(c.name));

export function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

/** 過去からの順位で、1位が2位をこれだけ引き離していれば「はっきりしている」と見なす */
const CLEAR_MARGIN = 0.5;

/**
 * モデルの案と、過去の記事から出した順位（lib/rooms.mjs）を合わせて候補を最大3つにする。
 *
 * sure になるのは、両方の第1候補が同じで、過去からの順位もはっきりしているときだけ。
 * 2026-12-25 に過去の記事で測った結果（部屋を伏せて題名・URL・この順位から選び、答え合わせ）:
 *   無作為の57件       … 第1候補 50 / 候補3つ 57
 *   会社とモデルの部屋で迷う45件 … 第1候補 38 / 候補3つ 44
 *   sure と言えたもの  … 56件中 51
 */
export function decideRooms(suggested, ranked, rooms) {
    const byName = new Map(rooms.map(r => [r.name, r]));
    const mine = (suggested || []).filter(n => byName.has(n));
    const past = ranked.map(r => r.name).filter(n => byName.has(n));
    // モデルの第1候補 → 過去からの第1候補 → 残り、の順
    const names = [mine[0], past[0], ...mine.slice(1), ...past.slice(1)].filter(Boolean);
    return {
        rooms: [...new Set(names)].map(n => byName.get(n)).slice(0, 3),
        sure: Boolean(mine[0]) && mine[0] === past[0]
            && ranked[0].score - (ranked[1]?.score ?? 0) >= CLEAR_MARGIN,
    };
}

/* ═══════════ 記事 ═══════════ */

/** Discord の1通の上限。タイトルはスレッド名になるので数えず、本文と参考文献だけで見る */
export const ARTICLE_LIMIT = 2000;
/** フォーラムのスレッド名の上限（Discord の仕様） */
export const NAME_LIMIT = 100;
/** これより短いものは、本文を取れていない疑いが濃い */
const BODY_MIN = 400;

export const threadNameOf = title => `🚨${title}`;

const tooLong = n => `本文が参考文献を含めて${n}字あり、上限の${ARTICLE_LIMIT}字を${n - ARTICLE_LIMIT}字超えています。構成と内容は変えずに、少しだけ短くしてください`;

/** 参考文献はモデルに書かせず、必ずここで足す。元のURLだけが載ることを保証するため。url は1つでも、並びでもよい */
export const contentOf = (body, url) => `${body.trim()}\n\n## 参考文献\n\n${[url].flat().map(u => `- ${u}`).join('\n')}`;

/** モデルが付けがちな飾りを落とす。中身は変えない */
export function tidy({ title = '', body = '' }) {
    let b = String(body).replace(/\r\n/g, '\n').trim();
    b = b.replace(/^```(?:markdown)?\n([\s\S]*?)\n```$/, '$1').trim();
    b = b.replace(/^#\s+.*\n+/, '');                              // タイトル行が混ざったとき
    b = b.replace(/\n#{1,3}\s*参考文献[\s\S]*$/, '').trim();
    const t = String(title).replace(/^#\s*/, '').replace(/^🚨\s*/u, '').replace(/\s+/g, ' ').trim();
    return { title: t, body: b };
}

/**
 * 2000字を超えたとき、最後の「今後の展望」を消せば収まるなら、そこだけ消す。
 * 消しても収まらないときは何もしない（少し短く書き直してもらう）。
 * 途中で切ったり、参考文献を落としたりはしない。
 */
export function dropOutlook({ title, body }, url) {
    if (contentOf(body, url).length <= ARTICLE_LIMIT) return null;
    const at = body.search(/\n##\s+今後の展望[^\n]*(?:\n(?!#{1,2}\s)[^\n]*)*\s*$/);
    if (at < 0) return null;
    const rest = body.slice(0, at).trimEnd();
    return contentOf(rest, url).length <= ARTICLE_LIMIT ? { title, body: rest } : null;
}

/** 下書きに添える、手を入れたことの断り書き */
export const CUTS = {
    outlook: '2000字を超えたので「今後の展望」を消しました',
    shortened: '2000字を超えたので、少し短く書き直しました',
};

/**
 * 出してよい形かを調べる。問題があれば日本語で並べて返す（空なら合格）。
 * 返した文は書き直しの指示にもそのまま使う。
 */
export function problemsOf({ title, body }, url) {
    const out = [];
    const name = threadNameOf(title);
    const content = contentOf(body, url);

    if (!title) out.push('タイトルがありません');
    if (name.length > NAME_LIMIT) out.push(`タイトルが長すぎます（${title.length}字。${NAME_LIMIT - 2}字以内にする）`);
    if (content.length > ARTICLE_LIMIT) out.push(tooLong(content.length));
    if (body.length < BODY_MIN) out.push(`本文が短すぎます（${body.length}字）`);
    if ((body.match(/^##\s+\S/gm) || []).length < 2) out.push('「##」の見出しが2つ以上ありません');
    if (/^\s*\|.*\|\s*$/m.test(body)) out.push('Markdownの表が含まれています');
    if (/```/.test(body)) out.push('コードブロックが含まれています');
    if (/〚|〛|【\d+】|\[\d+\]|※\d|（(?:出典|参考)\d+）|<\/?cite/i.test(title + body)) out.push('引用記号や出典番号が含まれています');
    // 取得したページに誘導リンクを混ぜられても、記事には載らないようにする
    if (/https?:\/\/|www\.|discord\.gg|\]\(/i.test(title + body)) out.push('本文にURLやリンクが含まれています（URLは参考文献だけに載せる）');
    if (/@everyone|@here|<[@#][!&]?\d+>/.test(title + body)) out.push('メンションが含まれています');
    return out;
}

/* ═══════════ 下書きの操作盤 ═══════════
 *
 * 確認なしで投稿する記事は、操作盤（埋め込み）の1通だけ。本文は部屋に出さず、そのまま投稿する。
 * 投稿の前に人の確認を待つ記事だけ、2通で1組になる。
 *   1通目 … 記事の本文。投稿されるものと1文字も違わない
 *   2通目 … 操作盤。投稿先の案と、付ける印の説明。1通目への返信
 * 必要なことは全部ここに書いてあるので、別の置き場所に状態を持たない。
 */

const FOOT = { draft: 'AFNJP記事の下書き', failed: 'AFNJP記事を書けなかった', limit: 'AFNJP記事は利用枠待ち', retried: 'AFNJP記事を書き直した', posted: 'AFNJP記事を投稿した', dropped: 'AFNJP記事を見送った' };

/** 操作盤のフッターに付ける札。AUTO=✅ なしで選ばれた新着、GO=✅ を待たずに投稿してよい下書き、LINK=人が貼ったリンク */
const AUTO = '自動', GO = '確認なし', LINK = '貼ったリンク';
const tags = o => `${o.auto ? ` · ${AUTO}` : ''}${o.go ? ` · ${GO}` : ''}${o.link ? ` · ${LINK}` : ''}`;

export function draftPanel({ name, url, rooms, sure, watchId, length, cut, auto = false, go = false, link = false, fixed = 0, hold = null }) {
    const picks = picksFor(sure);
    const lines = rooms.map((r, i) => `${picks[i]} <#${r.id}>${r.needsTag ? '（タグ必須の部屋なので投稿に失敗します）' : ''}`);
    return {
        title: name,
        url,
        description: [
            ...(hold ? ['**AI の見直しで気になる点が残ったので、投稿していません**', hold.text, ...hold.points.map(p => `- ${p}`), ''] : []),
            go ? '**投稿しています**' : sure ? '**よければ ✅ を押してください。下の部屋に投稿します**'
                : '**部屋に迷っています。番号で選んでください**',
            ...lines,
            ...(go ? [] : [`${REJECT} 見送る`]),
            ...(CUTS[cut] ? [`✂ ${CUTS[cut]}`] : []),
            ...(fixed ? [`🔎 AI の見直しで ${fixed} か所を直しました`] : []),
            ...(go ? [] : ['-# ほかの部屋にするときは、このメッセージに返信で #部屋名 だけを送ってください']),
        ].join('\n'),
        color: 0xf5a623,
        footer: { text: `${FOOT.draft} · ${length}字 · watch:${watchId}${tags({ auto, go, link })}` },
    };
}

export function failedPanel({ title, url, reason, watchId, limit = false, passed = false, auto = false, link = false, retry = true, head = null }) {
    return {
        title: (title || url).slice(0, 250),
        url,
        description: limit
            ? `**記事は順番待ちです**\n${reason}\n\n${RETRY} を押すと、待たずに試します`
            : `**${head ?? (passed ? (link ? '記事にしませんでした' : '自動では記事にしませんでした') : '記事を書けませんでした')}**\n${reason}${retry ? `\n\n${RETRY} を押すと、${passed ? '記事にします' : 'もう一度書きます'}` : ''}`,
        color: 0x8b8e93,
        footer: { text: `${limit ? FOOT.limit : FOOT.failed} · watch:${watchId}${tags({ auto, link })}` },
    };
}

export function closedPanel(embed, kind, note) {
    return {
        title: embed.title,
        url: embed.url,
        description: note,
        color: kind === 'posted' ? 0x10a37f : 0x8b8e93,
        footer: { text: (embed.footer?.text || '').replace(/^[^·]+(?= ·|$)/, FOOT[kind]) },
    };
}

/** Bot 自身の操作盤を読み戻す。操作盤でなければ null */
export function readPanel(message, botId) {
    if (message.author?.id !== botId) return null;
    const embed = message.embeds?.[0];
    const text = embed?.footer?.text || '';
    const kind = Object.keys(FOOT).find(k => text.startsWith(FOOT[k]));
    if (!kind) return null;
    const rooms = {};
    for (const m of (embed.description || '').matchAll(/^(✅|1️⃣|2️⃣|3️⃣) <#(\d+)>/gmu)) rooms[m[1]] = m[2];
    return {
        kind, embed, rooms,
        id: message.id,
        name: embed.title,
        url: embed.url,
        watchId: text.match(/watch:(\S+)/)?.[1] ?? null,
        bodyId: message.message_reference?.message_id ?? null,
        at: new Date(message.edited_timestamp || message.timestamp).getTime(),
        edited: Boolean(message.edited_timestamp),
        reactions: message.reactions || [],
        auto: text.split(' · ').includes(AUTO),
        notes: (embed.description || '').split('\n').filter(l => /^(?:✂|🔎|↪) /u.test(l)),
        go: text.split(' · ').includes(GO),
        link: text.split(' · ').includes(LINK),
        threadId: kind === 'posted' ? (embed.description || '').match(/<#(\d+)> に投稿しました/)?.[1] ?? null : null,
    };
}

/**
 * 押された印と返信から投稿先を決める。決められなければ null。
 * 返信で部屋を指定したらそれが最優先、番号は ✅ より優先、番号が2つなら決めない。
 */
export function chosenRoom(panel, pressed, replyRoom = null) {
    if (replyRoom) return replyRoom;
    const nums = [FIRST, SECOND, THIRD].filter(e => pressed.has(e) && panel.rooms[e]);
    if (nums.length > 1) return null;
    return panel.rooms[nums[0] ?? (pressed.has(APPROVE) ? APPROVE : '')] ?? null;
}

/** 投稿したあとの操作盤の文面。直し方も毎回ここに書き、覚えておかなくて済むようにする */
export const postedNote = (threadId, others = [], notes = []) => [
    `${DONE} <#${threadId}> に投稿しました`,
    ...notes,
    ...(others.length ? [`🤔 部屋に迷いました。ほかの候補: ${others.map(id => `<#${id}>`).join(' ')}`] : []),
    '',
    '-# 直すときは、このメッセージに返信してください（5分ほどで直ります）',
    '-# ・一部だけ: 古い言葉 → 新しい言葉（何行でも）',
    '-# ・全文: 投稿の本文をコピーして直したもの',
    '-# ・部屋: #部屋名',
    '-# タイトルの変更と投稿の削除は、投稿を長押しするとできます',
].join('\n');

/** 返信が部屋の指定だけなら、その部屋のIDを返す */
export const roomInReply = text => String(text || '').trim().match(/^<#(\d+)>$/)?.[1] ?? null;
