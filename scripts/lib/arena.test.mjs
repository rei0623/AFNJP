import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { createDiscord } from './discord.mjs';
import { BOARDS, boardEmbed, changesOf, createSource, dateIn, isRankingThread, modelKey, newsEmbed, run, threadNameOf } from './arena.mjs';

/* 偽物の Discord とデータセット。ネットワークには一切出ない（知らない宛先は例外になる） */
const GUILD = '1', BOT = '900', ROOM = '40';
const row = (rank, model_name, rating, date, over = {}) => ({
    model_name, organization: 'acme', rating, rating_lower: rating - 5, rating_upper: rating + 5,
    vote_count: 5330, rank, category: 'overall', leaderboard_publish_date: date, ...over,
});
/** 1位から順に並べた名前から、10位までの行を作る */
const rows = (date, names, over) => [...names, ...Array.from({ length: 10 }, (_, i) => `Filler ${i}`)].slice(0, 10)
    .map((n, i) => row(i + 1, n, 1550 - i * 20, date, over));

function fakeData(days) {
    const s = { days, down: 0 };
    s.fetch = async url => {
        const u = new URL(url);
        assert.equal(u.hostname, 'datasets-server.huggingface.co');
        if (s.down-- > 0) return new Response('{"error":"the dataset index is loading"}', { status: 503 });
        const where = u.searchParams.get('where');
        const until = where.match(/<='(\d{4}-\d\d-\d\d)'/)?.[1];
        const dates = Object.keys(s.days).sort();
        const picked = u.searchParams.get('split') === 'latest'
            ? s.days[dates.at(-1)] : dates.filter(d => d <= until).flatMap(d => s.days[d]);
        const offset = Number(u.searchParams.get('offset'));
        return Response.json({ rows: picked.slice(offset, offset + 100).map(r => ({ row: r })), num_rows_total: picked.length });
    };
    return s;
}

function fakeDiscord() {
    let next = 100;
    const s = { threads: [], messages: new Map(), writes: [], failReply: false };
    s.fetch = async (url, init) => {
        const u = new URL(url), path = u.pathname.replace('/api/v10', '');
        const body = init.body ? JSON.parse(init.body) : undefined;
        if (init.method !== 'GET') s.writes.push(`${init.method} ${path}`);
        const json = (b, status = 200) => Response.json(b, { status });
        let m;
        if (path === '/users/@me') return json({ id: BOT });
        if (path === `/guilds/${GUILD}/channels`) return json([
            { id: ROOM, type: 15, name: '⚔️｜arena-ai' }, { id: '41', type: 15, name: 'gemini' }]);
        if (path === `/guilds/${GUILD}/threads/active`) return json({ threads: s.threads.filter(t => !t.thread_metadata.archived) });
        if (path === `/channels/${ROOM}/threads/archived/public`) return json({ threads: s.threads.filter(t => t.thread_metadata.archived), has_more: false });
        if (path === `/channels/${ROOM}/threads`) {
            const id = String(next++);
            s.threads.push({ id, parent_id: ROOM, name: body.name, owner_id: BOT, thread_metadata: { archived: false } });
            s.messages.set(id, [{ id, author: { id: BOT }, ...body.message }]);
            return json({ id }, 201);
        }
        if ((m = path.match(/^\/channels\/(\d+)$/)) && init.method === 'PATCH') {
            Object.assign(s.threads.find(t => t.id === m[1]).thread_metadata, body);
            return json({});
        }
        if ((m = path.match(/^\/channels\/(\d+)\/messages$/))) {
            if (init.method === 'GET') return json([...s.messages.get(m[1])].reverse());
            if (s.failReply) return json({ message: 'x' }, 500);
            s.messages.get(m[1]).push({ id: String(next++), author: { id: BOT }, ...body });
            return json({ id: 'x' });
        }
        if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
            const msg = s.messages.get(m[1]).find(x => x.id === m[2]);
            if (init.method === 'PATCH') {
                assert.equal(s.threads.find(t => t.id === m[1]).thread_metadata.archived, false, 'しまわれた投稿は書き換えられない');
                Object.assign(msg, body);
            }
            return json(msg);
        }
        throw new Error(`偽の Discord が知らない宛先: ${init.method} ${path}`);
    };
    s.d = createDiscord({ token: 'x', fetchImpl: s.fetch, pause: 0 });
    return s;
}
const go = (s, data) => run(s.d, createSource({ fetchImpl: data.fetch, waits: [0, 0] }), { guildId: GUILD, log: () => { } });
const N = BOARDS.length;

test('最初の実行は順位表を置くだけで、過去の更新は1件も知らせない', async () => {
    const s = fakeDiscord();
    const data = fakeData({ '2026-12-01': rows('2026-12-01', ['Old 1']), '2026-12-15': rows('2026-12-15', ['New 1', 'Old 1']) });
    assert.deepEqual(await go(s, data), { posted: N, news: 0, updated: 0, failed: 0 });
    assert.deepEqual(s.threads.map(t => t.name), BOARDS.map(threadNameOf));
    for (const m of s.messages.values()) assert.equal(m.length, 1, '返信は無い');
    const wrote = s.writes.length;
    assert.deepEqual(await go(s, data), { posted: 0, news: 0, updated: 0, failed: 0 });
    assert.equal(s.writes.length, wrote, '同じ公開日なら何も書かない');
});

test('1位の交代と新しいモデルだけを、1つの返信で知らせる', async () => {
    const s = fakeDiscord();
    const data = fakeData({ '2026-12-01': rows('2026-12-01', ['Gemini 4 Carbon (High)', 'Claude Fable 5.2 (Max)']) });
    await go(s, data);
    s.threads[0].thread_metadata.archived = true;
    data.days['2026-12-15'] = rows('2026-12-15', ['GPT-6.3 Astra (Max)', 'Gemini 4 Carbon (High)', 'Mistral 5 (Max)', 'Claude Fable 5.2 (Max)']);
    assert.deepEqual(await go(s, data), { posted: 0, news: N, updated: N, failed: 0 });
    const [starter, reply, more] = s.messages.get(s.threads[0].id);
    assert.equal(more, undefined);
    assert.equal(dateIn(starter), '2026-12-15');
    assert.match(starter.embeds[0].description, /\*\*1位\*\* GPT-6\.3 Astra \(Max\)｜acme｜1,550点（5,330票）/);
    assert.equal(reply.embeds[0].title, '文章｜1位が入れ替わりました');
    assert.match(reply.embeds[0].description, /GPT-6\.3 Astra \(Max\)\*\*（前回の1位は Gemini 4 Carbon \(High\)）/);
    assert.match(reply.embeds[0].description, /🆕 3位に \*\*Mistral 5 \(Max\)\*\*/);
    assert.match(reply.embeds[0].description, /CC BY 4\.0/);
    assert.deepEqual(reply.allowed_mentions, { parse: [] });
    assert.equal((await go(s, data)).news, 0);
});

test('点数の上下や、前にも入っていたモデルの出入りでは知らせない', async () => {
    const s = fakeDiscord();
    const data = fakeData({
        '2026-11-20': rows('2026-11-20', ['A', 'B', 'C']),
        '2026-12-01': rows('2026-12-01', ['A', 'B']), // C が10位の外へ
    });
    await go(s, data);
    data.days['2026-12-15'] = rows('2026-12-15', ['A (High)', 'C', 'B']); // C が戻り、A は設定違い
    assert.deepEqual(await go(s, data), { posted: 0, news: 0, updated: N, failed: 0 });
});

test('モデル名の書き方がまとめて変わっても、誤って知らせない', () => {
    // 2026年10月に実際に起きた書き換え
    assert.equal(modelKey('GPT-Image-2.5 Sunburst'), modelKey('gpt-image-2.5-sunburst'));
    const past = rows('2026-10-13', Array.from({ length: 10 }, (_, i) => `gemini-${i}-argon-high`)).map(toRow);
    const now = rows('2026-10-15', Array.from({ length: 10 }, (_, i) => `Gemini ${i} Argon (High)`)).map(toRow);
    assert.deepEqual(changesOf(now, past), { renamed: true, top: null, fresh: [] });
});
const toRow = r => ({ name: r.model_name, org: r.organization, rank: r.rank, date: r.leaderboard_publish_date, rating: r.rating, low: r.rating_lower, high: r.rating_upper, votes: r.vote_count });

test('データが取れないときは何も書かず、次の実行で取りこぼさない', async () => {
    const s = fakeDiscord();
    const data = fakeData({ '2026-12-01': rows('2026-12-01', ['A']) });
    data.down = 2; // 索引の準備中。待てば通る
    assert.equal((await go(s, data)).posted, N);
    data.days['2026-12-15'] = rows('2026-12-15', ['B', 'A']);
    data.down = 999;
    const wrote = s.writes.length;
    assert.deepEqual(await go(s, data), { posted: 0, news: 0, updated: 0, failed: N });
    assert.equal(s.writes.length, wrote);
    data.down = 0;
    assert.equal((await go(s, data)).news, N);

    data.days['2026-12-20'] = [{ ...row(1, 'C', 1500, '2026-12-20'), rank: 'x' }];
    assert.equal((await go(s, data)).failed, N, '形が変わったら載せない');
});

test('返信のあとで止まっても、二重に知らせない', async () => {
    const s = fakeDiscord();
    const data = fakeData({ '2026-12-01': rows('2026-12-01', ['A']) });
    await go(s, data);
    data.days['2026-12-15'] = rows('2026-12-15', ['B', 'A']);
    s.failReply = true;
    await assert.rejects(go(s, data));
    assert.equal(dateIn(s.messages.get(s.threads[0].id)[0]), '2026-12-01', '返信できていなければ公開日を進めない');
    s.failReply = false;
    await go(s, data);
    const list = s.messages.get(s.threads[0].id);
    list[0].embeds = [boardEmbed(BOARDS[0], data.days['2026-12-01'].map(toRow))]; // 本文の更新だけ失敗した状態に戻す
    assert.deepEqual(await go(s, data), { posted: 0, news: 0, updated: 1, failed: 0 });
    assert.equal(list.length, 2);
});

test('文面: 誤差の範囲は断り、データの文字列は飾りにならず、エージェントは順位だけを載せる', () => {
    const near = rows('2026-12-15', ['B*[x](https://evil.example)', 'A']).map(toRow);
    near[0].low = 1500;
    const e = newsEmbed(BOARDS[0], near, changesOf(near, rows('2026-12-01', ['A']).map(toRow)));
    assert.match(e.description, /誤差の範囲/);
    assert.ok(!e.description.includes('[x](https://evil'));
    const agent = BOARDS.find(b => b.config === 'agent');
    assert.ok(!/点/.test(boardEmbed(agent, near).description.split('\n\n')[0]));
    for (const b of BOARDS) assert.ok(boardEmbed(b, near).description.length < 4096);
});

test('順位表はサイトの記事として数えない', async () => {
    for (const b of BOARDS) assert.ok(isRankingThread(threadNameOf(b)));
    assert.ok(!isRankingThread('🚨Arena、新しい評価方式を発表'));
    const sync = await readFile(new URL('../sync-discord.mjs', import.meta.url), 'utf8');
    assert.match(sync, /\.filter\(t => !isRankingThread\(t\.name\)\)/);
});
