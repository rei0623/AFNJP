import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { categoryLookup } from './rooms.mjs';

const before = [
    { category: 'Google', channels: ['gemini', 'antigravity'] },
    { category: 'Space X', channels: ['grok', 'grok-build'] },
    { category: 'その他', channels: ['glm', 'kimi', 'その他'] },
];

test('部屋を別のカテゴリへ移すと、過去の記事もいまのカテゴリになる', () => {
    assert.equal(categoryLookup(before)('glm', 'その他'), 'その他', '移す前は変わらない');
    const after = [...before.slice(0, 2), { category: 'その他', channels: ['kimi', 'その他'] }, { category: 'Z.ai', channels: ['glm'] }];
    assert.equal(categoryLookup(after)('glm', 'その他'), 'Z.ai');
    assert.equal(categoryLookup(after)('kimi', 'その他'), 'その他');
});

test('改名した部屋は行き先で引き、しまった部屋は前のカテゴリのまま', () => {
    const now = categoryLookup(before);
    assert.equal(now('cursor', 'その他'), 'Space X');
    assert.equal(now('jules', 'Google'), 'Google');
    assert.equal(now('genspark', 'その他'), 'その他');
    assert.equal(now('constructor', 'その他'), 'その他');
    assert.equal(categoryLookup([])('glm', 'その他'), 'その他', 'チャンネル一覧が読めなくても壊れない');
});

test('同期は、すべての記事のカテゴリを合わせ直す', async () => {
    const sync = await readFile(new URL('../sync-discord.mjs', import.meta.url), 'utf8');
    assert.match(sync, /categoryNow\(p\.channel, p\.category\)/);
});
