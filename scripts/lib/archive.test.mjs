import test from 'node:test';
import assert from 'node:assert/strict';
import { isNewer, mayBeEdited, missingPosts } from './archive.mjs';

const NOW = Date.parse('2026-12-27T00:00:00Z'), DAY = 86400e3;
const ago = d => new Date(NOW - d * DAY).toISOString();

test('読み直すのは、Bot が出して間もない記事だけ', () => {
    assert.ok(mayBeEdited({ owner_id: 'b' }, NOW - 2 * DAY, 'b', NOW));
    assert.ok(!mayBeEdited({ owner_id: 'b' }, NOW - 8 * DAY, 'b', NOW));
    assert.ok(!mayBeEdited({ owner_id: 'person' }, NOW, 'b', NOW));
});

test('消えたか確かめるのは、一覧に無い Bot の新しい記事だけ', () => {
    const posts = [{ id: '1', bot: true, date: ago(1) }, { id: '2', bot: true, date: ago(1) }, { id: '3', date: ago(1) }, { id: '4', bot: true, date: ago(20) }];
    assert.deepEqual(missingPosts(posts, new Set(['1']), NOW).map(p => p.id), ['2']);
});

test('記事が消えて前の記事が先頭に来ても、新着とは数えない', () => {
    assert.ok(isNewer('1586535685819596852', '1586375982015713320'));
    assert.ok(!isNewer('1586375982015713320', '1586535685819596852'));
    assert.ok(!isNewer('5', '5'));
});
