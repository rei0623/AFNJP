import test from 'node:test';
import assert from 'node:assert/strict';
import { isDue, noticeOf, track, troubleOf } from './watch-health.mjs';
import { postsOf } from './qwen.mjs';

const NOW = Date.parse('2026-12-31T00:01:00Z'), H = 3600e3;
const src = { id: 'a', label: 'A社' };

test('3日続いたら1度だけ知らせ、直れば忘れる', () => {
    const health = {};
    assert.deepEqual(track(health, src, 'zero', NOW), { changed: true, tell: false });
    assert.deepEqual(track(health, src, 'error', NOW + 71 * H), { changed: false, tell: false });
    assert.deepEqual(track(health, src, 'zero', NOW + 72 * H), { changed: false, tell: true });
    health.a.told = 'x';
    assert.equal(track(health, src, 'zero', NOW + 900 * H).tell, false);
    assert.deepEqual(track(health, src, null, NOW + 901 * H), { changed: true, tell: false });
    assert.deepEqual(health, {});
    assert.deepEqual(track(health, src, null), { changed: false, tell: false });
});

test('更新の止まったブログに気づく。公開日が分からない一覧では判断しない', () => {
    const at = (d, dateKind = 'published') => [{ date: d, dateKind }];
    assert.equal(troubleOf(at('2025-09-23T00:00:00Z'), null, NOW), 'stale');
    assert.equal(troubleOf(at('2026-12-01T00:00:00Z'), null, NOW), null);
    assert.equal(troubleOf(at('2025-09-23T00:00:00Z', 'lastmod'), null, NOW), null);
    assert.equal(troubleOf(at(null), null, NOW), null);
    assert.equal(troubleOf([], null, NOW), 'zero');
    assert.equal(track({}, src, 'stale', NOW).tell, true);
    assert.match(noticeOf([{ source: src, trouble: 'stale' }]), /- A社: .*5か月以上前/);
});

test('大きい一覧は、決めた間隔で1回だけ見る', () => {
    const runs = Array.from({ length: 24 }, (_, i) => NOW + i * 300e3);
    assert.equal(runs.filter(t => isDue({ everyMinutes: 30 }, t)).length, 4);
    assert.ok(isDue({}, NOW));
});

test('qwen.ai の一覧を新着の形にし、形が変わったら気づく', () => {
    const [a, b] = postsOf({ data: { articles: [
        { path: 'old', title: '古い', extra: '{"date":"2026-01-02T00:00:00Z","introduction":"<b>前</b> の話"}' },
        { path: 'qwen-image-3.5', title: 'Qwen-Image-3.5', extra: '{"date":"2026-12-30T00:00:00Z"}' }, { path: '../x', title: 'y' }] } });
    assert.deepEqual([a.url, a.dateKind, b.summary], ['https://qwen.ai/blog?id=qwen-image-3.5', 'published', '前 の話']);
    assert.equal(postsOf({ data: { articles: [{ path: 'x', title: 't', extra: '壊れ' }] } })[0].date, null);
    assert.throws(() => postsOf({ data: {} }), /形が変わった/);
});
