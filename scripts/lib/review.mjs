/**
 * AFNJP ─ 投稿の前の見直し（書いた回とは別の回が、記事を出典と照らす）の、通信をしない部分
 *
 * 見直す回が返すのは「ここをこう直す」という差分だけ。記事を書き直させないのは、
 * 直したつもりで別の誤りが入るのを防ぐためと、利用枠を節約するため。
 * 差分を当てるのも、当てたあとに投稿してよいかを決めるのも、ここ（コード側）。
 *
 * 投稿に進めるのは、見直しが終わり、誤りがすべて直ったものだけ。
 * 見直せなかった・直しきれなかった記事は、投稿せずに #記事下書き で人の ✅ を待つ。
 */

import { problemsOf } from './article.mjs';

export const ISSUES = {
    number: '数字', name: '名前', date: '日付や提供の段階', overclaim: '言い過ぎ', unsupported: '出典に見つからない内容',
};
/** 投稿を止めた理由。モデルやページの文をそのまま出さず、必ずここから選ぶ */
export const HOLDS = {
    unread: '見直しができませんでした（出典を読み直せなかったか、処理が途中で止まりました）',
    reject: '記事の主題が、出典と合っていない可能性があります',
    many: '直すところが多く、記事ぜんたいを信用できません',
    broken: '見つけた誤りを、うまく直せませんでした',
    unresolved: '直し方を決められないところが残りました',
};
/** これより多く直すことになった記事は、残りにも誤りがあると見て投稿しない */
const MAX_FIXES = 6;

const CONFIDENCE_ORDER = ['low', 'mid', 'high'];
/** リークの確度は、書いた回と見直した回の低いほうを採る。片方でも選べていなければ「低」 */
export const lowerConfidence = (a, b) => CONFIDENCE_ORDER[Math.max(0, Math.min(CONFIDENCE_ORDER.indexOf(a), CONFIDENCE_ORDER.indexOf(b)))];

const issue = { type: 'string', enum: Object.keys(ISSUES) };
export const REVIEW_SCHEMA = {
    type: 'object',
    properties: {
        status: { type: 'string', enum: ['ok', 'reject', 'unreadable'] },
        fixes: { type: 'array', maxItems: 12, items: {
            type: 'object', properties: { issue, from: { type: 'string' }, to: { type: 'string' } }, required: ['issue', 'from', 'to'], additionalProperties: false } },
        unresolved: { type: 'array', maxItems: 8, items: {
            type: 'object', properties: { issue, quote: { type: 'string' } }, required: ['issue', 'quote'], additionalProperties: false } },
    },
    required: ['status', 'fixes', 'unresolved'],
    additionalProperties: false,
};

/** 操作盤に出してよい形にする。記事の中に実際にある文字列だけを、短く切って出す */
const quoted = (x, text, article) => {
    const inside = (article.title + '\n' + article.body).includes(text);
    const s = text.replace(/\s+/g, ' ').trim();
    return `${ISSUES[x.issue] ?? '内容'}${inside && s ? `: 「${s.length > 60 ? `${s.slice(0, 59)}…` : s}」` : ''}`;
};

/**
 * 見直しの結果を記事に当てる。
 * @returns {{ title, body, fixed: number, hold: null | { why: string, points: string[] } }}
 *   hold があれば投稿しない。そのとき返す記事は、直せたところだけを直したもの
 */
export function applyReview(article, answer, url) {
    const held = (why, points = [], a = article, fixed = 0) => ({ title: a.title, body: a.body, fixed, hold: { why, points } });
    if (!answer) return held('unread');
    if (answer.status === 'reject') return held('reject');
    if (answer.status !== 'ok') return held('unread');

    const { fixes = [], unresolved = [] } = answer;
    if (fixes.length > MAX_FIXES) return held('many', fixes.slice(0, 5).map(x => quoted(x, x.from, article)));

    let { title, body } = article, fixed = 0;
    const missed = [];
    for (const x of fixes) {
        // 抜き出した文字列が記事に無い、または短すぎてほかの場所まで変わるものは、直せなかったと数える
        const hits = title.split(x.from).length + body.split(x.from).length - 2;
        if (x.from.trim().length < 2 || !hits || (x.from.length < 6 && hits > 1)) { missed.push(x); continue; }
        if (x.from === x.to) continue;
        title = title.split(x.from).join(x.to);
        body = body.split(x.from).join(x.to);
        fixed++;
    }
    const done = { title: title.replace(/\s+/g, ' ').trim(), body: body.replace(/\n{3,}/g, '\n\n').trim() };
    const problems = problemsOf(done, url);
    if (problems.length) return held('broken', problems);
    if (missed.length) return held('broken', missed.map(x => quoted(x, x.from, article)), done, fixed);
    if (unresolved.length) return held('unresolved', unresolved.map(x => quoted(x, x.quote, done)), done, fixed);
    return { ...done, fixed, hold: null };
}
