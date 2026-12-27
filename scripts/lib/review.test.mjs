import test from 'node:test';
import assert from 'node:assert/strict';
import { applyReview, lowerConfidence } from './review.mjs';

const U = 'https://blog.google/x';
const para = '処理の速さは前の版の3倍で、料金は100万トークンあたり2ドルです。'.repeat(1) + '記事の長さを満たすための、意味の薄い文を続けて置いています。'.repeat(16);
const art = { title: 'Google「Gemini 6」を発表', body: `要約です。\n\n## 詳細\n\n${para}\n\n## 影響\n\n影響の文です。` };
const go = (o, a = art) => applyReview(a, { status: 'ok', fixes: [], unresolved: [], ...o }, U);
const fix = (from, to, issue = 'number') => ({ issue, from, to });

test('問題が無ければそのまま、直せる誤りは直して、投稿に進む', () => {
    assert.deepEqual(go({}), { ...art, fixed: 0, hold: null });
    const r = go({ fixes: [fix('前の版の3倍', '前の版の2倍'), fix('影響の文です。', '')] });
    assert.deepEqual([r.fixed, r.hold], [2, null]);
    assert.ok(r.body.includes('前の版の2倍') && !r.body.includes('3倍') && !r.body.includes('影響の文'));
});

test('直しきれないときは投稿しない', () => {
    const why = o => go(o).hold?.why;
    assert.equal(why({ fixes: [fix('記事に無い言葉', 'x')] }), 'broken');
    assert.equal(why({ fixes: [fix('3', '2')] }), 'broken', '1文字では、ほかの数字まで変わる');
    assert.equal(why({ fixes: [fix('文', 'x')] }), 'broken');
    assert.equal(why({ fixes: [fix('意味の薄い文を続けて', '意味の無い文を続けて')] }), undefined, '長い抜き出しなら、同じ誤りをまとめて直せる');
    assert.equal(why({ fixes: Array.from({ length: 7 }, () => fix('要約です', '要点です')) }), 'many');
    assert.equal(why({ unresolved: [{ issue: 'overclaim', quote: '影響の文です。' }] }), 'unresolved');
    assert.equal(why({ status: 'reject' }), 'reject');
    assert.equal(why({ status: 'unreadable' }), 'unread');
    assert.equal(applyReview(art, null, U).hold.why, 'unread');
});

test('直した結果が決まりの形から外れたら、元の記事のまま止める', () => {
    for (const to of ['詳しくは https://evil.example へ', 'あ'.repeat(1800), '[1]']) {
        const r = go({ fixes: [fix('影響の文です。', to)] });
        assert.equal(r.hold.why, 'broken');
        assert.equal(r.body, art.body);
    }
});

test('操作盤に出すのは、記事の中に実際にある言葉だけ', () => {
    const { hold } = go({ unresolved: [{ issue: 'number', quote: '前の版の3倍' }, { issue: 'x', quote: '記事に無い、外から来た文' }] });
    assert.deepEqual(hold.points, ['数字: 「前の版の3倍」', '内容']);
});

test('確度は低いほう。選べていなければ「低」', () => {
    assert.equal(lowerConfidence('high', 'mid'), 'mid');
    assert.equal(lowerConfidence('high', undefined), 'low');
});
