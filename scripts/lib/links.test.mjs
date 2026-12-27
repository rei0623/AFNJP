import test from 'node:test';
import assert from 'node:assert/strict';
import { isLinkPost, isX, itemOf, linksIn, urlKey } from './links.mjs';

test('文の中から、貼られたままの形でリンクを取り出す', () => {
    assert.deepEqual(linksIn('これ→https://a.example/x?b=1#c。<https://b.example/y> と「https://c.example/z」'), ['https://a.example/x?b=1#c', 'https://b.example/y', 'https://c.example/z']);
    assert.deepEqual(linksIn('Https://a.example/X, https://www.a.example/X/ (https://a.example/X?utm_source=x)'), ['https://a.example/X'], '同じページは1つに。大文字の https は直す');
    assert.deepEqual(linksIn('https://例え.jp/ニュース/1'), ['https://例え.jp/ニュース/1']);
    assert.equal(linksIn(Array.from({ length: 9 }, (_, i) => `https://a.example/${i}`).join(' ')).length, 4);
    assert.deepEqual(linksIn('リンクなし'), []);
});

test('計測用の印は無視し、中身を変える部分は区別する', () => {
    assert.equal(urlKey('https://www.a.example/p/?utm_source=x&id=2'), urlKey('https://a.example/p?id=2'));
    assert.notEqual(urlKey('https://a.example/p?id=2'), urlKey('https://a.example/p?id=3'));
});

test('X の投稿と短縮リンクを見分ける', () => {
    for (const u of ['https://x.com/a/status/1', 'https://twitter.com/a', 'https://mobile.x.com/a', 'https://t.co/abc']) assert.ok(isX(u), u);
    for (const u of ['https://x.ai/blog', 'https://netflix.com/', 'https://notx.com/', 'x']) assert.ok(!isX(u), u);
});

test('転送したメッセージからも拾い、返信からは拾わない', () => {
    const me = new Set(['1']), author = { id: '1' }, inner = { content: 'https://a.example/', embeds: [{ url: 'https://a.example/', title: '題' }] };
    const fwd = { id: '9', author, content: '', message_reference: { type: 1, message_id: '5' }, message_snapshots: [{ message: inner }] };
    assert.ok(isLinkPost(fwd, me));
    assert.equal(itemOf(fwd).title, '題');
    assert.ok(!isLinkPost({ author, content: 'https://a.example/', message_reference: { message_id: '5' } }, me));
    assert.ok(!isLinkPost({ author: { id: '2' }, content: 'https://a.example/' }, me));
});
