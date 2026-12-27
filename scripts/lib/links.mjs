/**
 * AFNJP ─ 人が #記事下書き に貼ったリンクを、記事の材料にする
 *
 * 貼られるのは、会社の公式ブログや公式サイトのページ。監視先（watch-sources.json）に無い会社でもよい。
 * 受け付けるのは、承認できる人（flow.mjs）が、返信ではなく新しいメッセージとして貼ったものだけ。
 * 1つのメッセージで記事1本。リンクが複数あれば、全部を読んで1本にまとめ、参考文献に並べる。
 *
 * X の投稿は読まない（X は自動での読み取りを断っている）。X のリンクだけが貼られたら、
 * 記事にせず、公式ページのリンクを貼ってほしいと知らせる。
 *
 * 種類（モデル公開・機能追加）の絞り込みはしない。人が選んで貼ったものだから。
 * 同じリンク・同じ発表の記事がもうあるときだけ、書かずに知らせる（🔁 で書ける）。
 */

const MAX_LINKS = 4;

const parse = u => { try { return new URL(u); } catch { return null; } };
const bare = u => u.hostname.toLowerCase().replace(/^www\./, '');

/** X の投稿か、X の短縮リンク。行き先を読めないので材料にできない */
export const isX = url => { const u = parse(url); return Boolean(u) && /^(?:mobile\.)?(?:x|twitter)\.com$|^t\.co$/.test(bare(u)); };

/** 同じページかを見分ける形。計測用の印や末尾の / の違いは無視する */
export function urlKey(url) {
    const u = parse(url);
    if (!u) return '';
    const keep = [...u.searchParams].filter(([k]) => !/^(?:utm_\w+|fbclid|gclid|twclid|ref|ref_src|mc_cid|mc_eid|_ga)$/i.test(k)).sort();
    return bare(u) + u.pathname.replace(/\/$/, '') + (keep.length ? `?${new URLSearchParams(keep)}` : '');
}

/** 文の中のリンクを、貼られた順に取り出す。Discord の <…> 囲みと、文末の句読点は外す */
export function linksIn(text = '') {
    const out = [];
    for (const [raw] of String(text).matchAll(/https?:\/\/[^\s<>"'`「」『』（）、。|\\]+/gi)) {
        const url = raw.replace(/[),.!?\]*_~]+$/, '').replace(/^https?/i, s => s.toLowerCase());
        const u = parse(url);
        // 参考文献にそのまま載るので、ふつうのページのアドレスだけを通す
        if (!u || u.protocol !== 'https:' || u.username || u.port || !u.hostname.includes('.') || /^[\d.]+$/.test(u.hostname)) continue;
        if (/(?:^|\.)(?:discord\.com|discordapp\.com|discordapp\.net|discord\.gg)$/i.test(u.hostname)) continue;
        if (!out.some(x => urlKey(x) === urlKey(url))) out.push(url);
    }
    return out.slice(0, MAX_LINKS);
}

/** Discord で転送されたメッセージは、中身が別の場所に入っている */
const bodyOf = m => m.message_snapshots?.[0]?.message ?? m;
const isReply = m => Boolean(m.message_reference) && !m.message_snapshots?.length;

/** 記事にしてほしいリンクが貼られたメッセージか */
export const isLinkPost = (m, approvers) => approvers.has(m.author?.id) && !isReply(m) && linksIn(bodyOf(m).content).length > 0;

/** 貼られたメッセージから、書く側に渡す1件ぶんを作る。X だけなら onlyX が付く */
export function itemOf(message) {
    const { content = '', embeds = [] } = bodyOf(message);
    const all = linksIn(content);
    const pages = all.filter(u => !isX(u));
    const url = pages[0] ?? all[0];
    // 見出しは Discord のプレビューから。出ていなければリンクのままでよい（書く側がページを読む）
    const title = embeds.find(e => e.url && urlKey(e.url) === urlKey(url))?.title;
    return {
        watchId: message.id, url, link: true,
        title: String(title || url).replace(/\s+/g, ' ').slice(0, 200),
        ...(pages.length > 1 ? { refs: pages } : {}),
        ...(pages.length ? {} : { onlyX: true }),
    };
}

/** もうある記事を、リンクから引く表にする */
export function articlesByUrl(posts) {
    const map = new Map();
    for (const p of posts) for (const u of [p.source_url, ...(p.source_urls || [])]) if (u && !map.has(urlKey(u))) map.set(urlKey(u), p);
    return map;
}
