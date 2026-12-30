/**
 * AFNJP ─ qwen.ai の発表の一覧を、一次情報ウォッチの新着の形にする
 *
 * Qwen の公式ブログは 2025年9月に qwenlm.github.io から qwen.ai へ移り、前の RSS は更新が止まった。
 * 新しい場所には RSS も使える sitemap も無いので、一覧のページ自身が読んでいる JSON を読む（robots.txt は許している）。
 * 1回が大きい（本文ごと届く）ので、watch-sources.json の everyMinutes で回数を減らしてある。
 */

const plain = s => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export function postsOf(json) {
    const list = json?.data?.articles;
    if (!Array.isArray(list)) throw new Error('形が変わった可能性');
    return list.filter(a => /^[\w.-]+$/.test(a?.path ?? '') && a.title).map(a => {
        let extra = {};
        try { extra = JSON.parse(a.extra) ?? {}; } catch { /* 無くてもよい */ }
        const at = new Date(extra.date ?? NaN);
        return {
            title: plain(a.title),
            url: `https://qwen.ai/blog?id=${a.path}`,
            date: Number.isNaN(at.getTime()) ? null : at.toISOString(),
            dateKind: 'published',
            summary: plain(extra.description || extra.introduction).slice(0, 320) || null,
        };
    }).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}
