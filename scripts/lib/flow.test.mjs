import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDiscord } from './discord.mjs';
import { sealingKey, unseal } from './seal.mjs';
import { withConfidence } from './leak.mjs';
import { openGuild, draftRoomProblem, collect, postDrafts, publish, inspect, recentTitles } from './flow.mjs';
import { applyFixes } from './fix.mjs';
import { parseConfig } from './auto.mjs';

/*
 * 偽物の Discord。本物と同じ形の応答を、メモリの中だけで返す。
 * ネットワークには一切出ない（知らない宛先は例外になる）。
 */
const GUILD = '1', BOT = '900', OWNER = '800', STRANGER = '700';
const WATCH = '20', DRAFT = '21', GEMINI = '30', GOOGLE = '31', OTHER = '32', LEAK = '33', LEAK_WATCH = '22';
const NOW = Date.parse('2026-12-25T12:00:00Z');
const ALL = String((1n << 6n) | (1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 16n));

function fakeDiscord({ privateDraft = true, botPerms = ALL, failThread = null, leak = false } = {}) {
    let next = 5000;
    const s = { messages: new Map([[WATCH, []], [DRAFT, []], [LEAK_WATCH, []]]), threads: [], writes: [], failThread, clock: NOW };
    const channels = [
        { id: '10', type: 4, name: '===== Google =====' }, { id: '11', type: 4, name: '運営専用' }, { id: '12', type: 4, name: 'その他' },
        { id: WATCH, type: 0, name: '一次情報ウォッチ', parent_id: '11' },
        { id: DRAFT, type: 0, name: '記事下書き', parent_id: '11', permission_overwrites: privateDraft ? [
            { id: GUILD, allow: '0', deny: String(1n << 10n) }, { id: BOT, allow: String(1n << 10n), deny: '0' }] : [] },
        { id: GEMINI, type: 15, name: '✨｜gemini', parent_id: '10' }, { id: GOOGLE, type: 15, name: 'google', parent_id: '10' },
        { id: OTHER, type: 15, name: 'その他', parent_id: '12' },
        ...(leak ? [{ id: LEAK, type: 15, name: 'リーク情報', parent_id: '12' },
            { id: LEAK_WATCH, type: 0, name: 'リークウォッチ', parent_id: '11', permission_overwrites: [{ id: GUILD, allow: '0', deny: String(1n << 10n) }] }] : []),
    ];
    const find = (c, m) => s.messages.get(c).find(x => x.id === m);
    s.add = (channel, m) => {
        const msg = { id: String(next++), timestamp: new Date(NOW).toISOString(), author: { id: BOT }, embeds: [], reactions: [], users: {}, content: '', ...m };
        s.messages.get(channel).unshift(msg);
        return msg;
    };
    s.press = (channel, id, name, user) => {
        const m = find(channel, id);
        if (user) (m.users[name] ??= new Set()).add(user);
        else m.users[name].delete(BOT); // Bot が自分の印を外したとき
        m.reactions = Object.entries(m.users).filter(([, u]) => u.size)
            .map(([n, u]) => ({ emoji: { name: n }, count: u.size, me: u.has(BOT) }));
    };
    const reply = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

    s.fetch = async (url, init) => {
        const u = new URL(url);
        assert.equal(u.hostname, 'discord.com');
        const path = decodeURIComponent(u.pathname.replace('/api/v10', ''));
        const body = init.body ? JSON.parse(init.body) : undefined;
        if (init.method !== 'GET') s.writes.push(`${init.method} ${path}`);
        let m;
        if (path === '/users/@me') return reply({ id: BOT });
        if (path === `/guilds/${GUILD}`) return reply({ id: GUILD, owner_id: OWNER });
        if (path === `/guilds/${GUILD}/channels`) return reply(channels);
        if (path === `/guilds/${GUILD}/roles`) return reply([{ id: GUILD, permissions: botPerms }]);
        if (path === `/guilds/${GUILD}/members/${BOT}`) return reply({ roles: [] });
        if (path === `/guilds/${GUILD}/threads/active`) return reply({ threads: s.threads });
        if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)(\/@me)?$/))) {
            if (init.method === 'GET') return reply([...(find(m[1], m[2]).users[m[3]] || [])].map(id => ({ id })));
            if (init.method === 'PUT') s.press(m[1], m[2], m[3], BOT);
            else s.press(m[1], m[2], m[3], null);
            return reply(null, 204);
        }
        const t = s.threads.find(x => path.startsWith(`/channels/${x.id}`));
        if (t) { // 投稿そのものへの操作
            if (path === `/channels/${t.id}`) {
                if (init.method === 'DELETE') {
                    if (s.failDelete) return reply({}, 403);
                    s.threads = s.threads.filter(x => x !== t);
                }
                if (init.method === 'PATCH') {
                    if ('archived' in body) t.thread_metadata = { archived: body.archived };
                    if (body.name) t.name = body.name;
                }
                return reply(t);
            }
            assert.equal(path, `/channels/${t.id}/messages/${t.id}`);
            if (init.method === 'PATCH') {
                if (t.thread_metadata?.archived) return reply({ code: 50083 }, 400);
                assert.ok(body.content.length <= 2000);
                Object.assign(t.body, body);
            }
            return reply({ id: t.id, author: { id: BOT }, content: t.body.content });
        }
        if ((m = path.match(/^\/channels\/(\d+)$/))) return reply({ code: 10003 }, 404);
        if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
            const msg = find(m[1], m[2]);
            if (!msg) return reply({ code: 10008 }, 404);
            if (init.method === 'PATCH' && s.failPatch) return reply({}, 500);
            if (init.method === 'PATCH') Object.assign(msg, body, { edited_timestamp: new Date(s.clock).toISOString() });
            return reply(msg);
        }
        if ((m = path.match(/^\/channels\/(\d+)\/messages$/))) {
            if (init.method === 'POST') {
                assert.ok((body.content || '').length <= 2000);
                return reply(s.add(m[1], body));
            }
            const before = u.searchParams.get('before');
            const list = s.messages.get(m[1]).filter(x => !before || Number(x.id) < Number(before));
            return reply(list.slice(0, 100));
        }
        if ((m = path.match(/^\/channels\/(\d+)\/threads$/))) {
            if (s.failThread) return reply({ message: 'Missing Permissions' }, s.failThread);
            if (s.refuse?.includes(m[1])) return reply({ message: 'Missing Permissions' }, 403);
            assert.ok(body.name.length <= 100 && body.message.content.length <= 2000);
            const t = { id: String(next++), parent_id: m[1], name: body.name, owner_id: BOT, body: body.message };
            s.threads.push(t);
            if (s.lostReply) { s.lostReply = false; return reply({}, 502); } // 投稿は出たのに、返事が届かない
            return reply(t, 201);
        }
        throw new Error(`偽の Discord が知らない宛先: ${init.method} ${path}`);
    };
    return s;
}

const quiet = { log: () => { } };
const limits = { perRun: 2, now: NOW, ...quiet };
const URL_ = 'https://blog.google/gemini-6';
const watchPost = (s, over = {}) => s.add(WATCH, { embeds: [{ url: URL_, title: '［モデル公開］Gemini 6', description: '🔴 未記事化', ...over.embed }], ...over.msg });
const open = async (s, extra = {}) => {
    const d = createDiscord({ token: 'x', fetchImpl: s.fetch, pause: 0, ...extra });
    d.fake = s;
    return { d, g: await openGuild(d, { guildId: GUILD, watchChannelId: WATCH }) };
};
const para = 'この文章は、記事の本文として十分な長さがあるかを確かめるために置いた、意味の薄い説明の文です。'.repeat(6);
const written = watchId => ({ watchId, ok: true, title: 'Google「Gemini 6」を発表', body: `要約です。\n\n## 詳細\n\n${para}\n\n## 今後の展望\n\n${para}`, rooms: ['gemini', 'google'] });
const posts = ['Gemini 4', 'Gemini 5', 'Gemini 5 Flash'].map((n, i) => ({ title: `Google「${n}」を発表`, channel: 'gemini', source_url: `https://blog.google/${i}` }));

test('✅ から投稿まで通り、何度動かしても1本しか出ない', async () => {
    const s = fakeDiscord();
    const w = watchPost(s);
    s.press(WATCH, w.id, '✅', OWNER);
    const { d, g } = await open(s);

    const items = await collect(d, g, limits);
    assert.deepEqual(items.map(i => i.url), [URL_]);
    assert.deepEqual(await collect(d, g, limits), [], '同じ新着を二度受け付けない');

    await postDrafts(d, g, { items, results: [written(w.id)], posts, ...quiet });
    const [panel, body] = s.messages.get(DRAFT);
    assert.match(panel.embeds[0].description, /^✅ <#30>/m);
    assert.equal(panel.message_reference.message_id, body.id);
    assert.equal(body.flags, undefined, '埋め込みを抑制しない（カバー画像が出なくなるため）');

    assert.equal(await publish(d, g, quiet), 0, '承認するまで投稿しない');
    assert.equal(s.threads.length, 0);

    s.press(DRAFT, panel.id, '✅', OWNER);
    assert.equal(await publish(d, g, quiet), 1);
    assert.equal(await publish(d, g, quiet), 0);
    assert.equal(s.threads.length, 1);
    assert.deepEqual([s.threads[0].parent_id, s.threads[0].name], [GEMINI, '🚨Google「Gemini 6」を発表']);
    assert.equal(s.threads[0].body.content, body.content, '人が読んだ文と1文字も違わない');
    assert.ok(s.threads[0].body.content.endsWith(`- ${URL_}`));
    assert.match(panel.embeds[0].description, /に投稿しました/);
});

test('投稿した直後に止まっても、次の実行で二重に投稿しない', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    await postDrafts(d, g, { items: [{ watchId: '1', url: URL_, title: 'x' }], results: [written('1')], posts, ...quiet });
    const [panel] = s.messages.get(DRAFT);
    s.press(DRAFT, panel.id, '✅', OWNER);
    s.threads.push({ id: '77', parent_id: GEMINI, name: panel.embeds[0].title, owner_id: BOT }); // 投稿だけ済んで、印が無い
    assert.equal(await publish(d, g, quiet), 0);
    assert.equal(s.threads.length, 1);
    assert.match(panel.embeds[0].description, /<#77>/);
});

test('所有者でない人の ✅ では、書かないし投稿もしない', async () => {
    const s = fakeDiscord();
    const w = watchPost(s);
    s.press(WATCH, w.id, '✅', STRANGER);
    const { d, g } = await open(s);
    assert.deepEqual(await collect(d, g, limits), []);
    await postDrafts(d, g, { items: [{ watchId: '1', url: URL_, title: 'x' }], results: [written('1')], posts, ...quiet });
    s.press(DRAFT, s.messages.get(DRAFT)[0].id, '✅', STRANGER);
    assert.equal(await publish(d, g, quiet), 0);
    assert.equal(s.threads.length, 0);
});

test('番号・返信・❌ で、部屋の変更と見送りができる', async () => {
    const make = async () => {
        const s = fakeDiscord();
        const { d, g } = await open(s);
        await postDrafts(d, g, { items: [{ watchId: '1', url: URL_, title: 'x' }], results: [written('1')], posts, ...quiet });
        return { s, d, g, panel: s.messages.get(DRAFT)[0] };
    };
    const a = await make();
    a.s.press(DRAFT, a.panel.id, '2️⃣', OWNER);
    await publish(a.d, a.g, quiet);
    assert.equal(a.s.threads[0].parent_id, GOOGLE);

    const b = await make();
    b.s.add(DRAFT, { author: { id: OWNER }, content: `<#${OTHER}>`, message_reference: { message_id: b.panel.id } });
    await publish(b.d, b.g, quiet);
    assert.equal(b.s.threads[0].parent_id, OTHER);

    const c = await make();
    c.s.press(DRAFT, c.panel.id, '✅', OWNER);
    c.s.press(DRAFT, c.panel.id, '❌', OWNER);
    await publish(c.d, c.g, quiet);
    assert.equal(c.s.threads.length, 0, '❌ が ✅ より優先');
    assert.match(c.panel.embeds[0].description, /見送りました/);

    const e = await make();
    e.s.add(DRAFT, { author: { id: OWNER }, content: `<#${WATCH}>`, message_reference: { message_id: e.panel.id } });
    await publish(e.d, e.g, quiet);
    assert.equal(e.s.threads.length, 0, '記事の部屋でなければ投稿しない');
});

test('古い ✅・記事化ずみ・Bot 以外の投稿は拾わない', async () => {
    const s = fakeDiscord();
    const old = watchPost(s, { msg: { timestamp: new Date(NOW - 100 * 3600e3).toISOString() } });
    const covered = watchPost(s, { embed: { description: '✅ AFNJP で記事化ずみ' } });
    const fake = watchPost(s, { msg: { author: { id: STRANGER } } });
    for (const m of [old, covered, fake]) s.press(WATCH, m.id, '✅', OWNER);
    const { d, g } = await open(s);
    assert.deepEqual(await collect(d, g, limits), []);
});

test('1日の本数に上限は無い。2本ずつ、残りは次の実行で全部書く', async () => {
    const s = fakeDiscord();
    for (let i = 0; i < 25; i++) {
        const w = watchPost(s, { embed: { url: `https://blog.google/${i}` } });
        s.press(WATCH, w.id, '✅', OWNER);
    }
    const { d, g } = await open(s);
    const got = [];
    for (let i = 0; i < 13; i++) {
        const items = await collect(d, g, limits);
        assert.ok(items.length <= 2);
        await postDrafts(d, g, { items, results: items.map(x => written(x.watchId)), posts, ...quiet });
        got.push(...items.map(x => x.url));
    }
    assert.equal(new Set(got).size, 25);
    assert.deepEqual(await collect(d, g, limits), []);
});

test('利用枠に達しても記事は失われず、枠が戻ったら ✅ を付け直さなくても書く', async () => {
    const H = 3600e3;
    const s = fakeDiscord();
    const w = watchPost(s);
    s.press(WATCH, w.id, '✅', OWNER);
    const { d, g } = await open(s);
    const limited = items => items.map(i => ({ watchId: i.watchId, ok: false, reason: 'limit' }));

    let items = await collect(d, g, limits);
    await postDrafts(d, g, { items, results: limited(items), posts, ...quiet });
    const [panel] = s.messages.get(DRAFT);
    assert.match(panel.embeds[0].description, /順番待ち[^]*利用枠に達しました/);
    assert.deepEqual(await collect(d, g, { ...limits, now: NOW + 0.5 * H }), [], 'すぐには試さない');

    // 🔁 を押せば待たずに試す。まだ枠が無ければ、知らせは増やさずに次の回へ
    s.press(DRAFT, panel.id, '🔁', OWNER);
    s.clock = NOW + 0.6 * H;
    items = await collect(d, g, { ...limits, now: s.clock });
    assert.equal(items.length, 1);
    await postDrafts(d, g, { items, results: limited(items), posts, ...quiet });
    assert.equal(s.messages.get(DRAFT).length, 1);
    assert.deepEqual(await collect(d, g, { ...limits, now: NOW + 0.7 * H }), [], '残った 🔁 で試し続けない');

    items = await collect(d, g, { ...limits, now: NOW + 1.7 * H });
    assert.deepEqual(items.map(i => i.url), [URL_]);
    await postDrafts(d, g, { items, results: [written(w.id)], posts, ...quiet });
    assert.match(panel.embeds[0].description, /書けました/);
    assert.match(s.messages.get(DRAFT)[0].embeds[0].description, /^✅ <#30>/m);
    assert.deepEqual(await collect(d, g, { ...limits, now: NOW + 9 * H }), []);
});

test('書けなかったら理由を出し、🔁 でやり直せる', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    const item = { watchId: '1', url: URL_, title: 'Gemini 6' };
    for (const results of [[{ watchId: '1', ok: false, reason: 'unreadable' }], [], [{ ...written('1'), body: '短い' }]]) {
        await postDrafts(d, g, { items: [item], results, posts, ...quiet });
        assert.match(s.messages.get(DRAFT)[0].embeds[0].description, /書けませんでした/);
    }
    assert.match(s.messages.get(DRAFT)[2].embeds[0].description, /読み取れませんでした/);
    s.press(DRAFT, s.messages.get(DRAFT)[2].id, '🔁', OWNER);
    assert.deepEqual((await collect(d, g, limits)).map(i => i.url), [URL_]);
    assert.deepEqual(await collect(d, g, limits), []);
});

test('権限が足りずに投稿できないときは、理由を1度だけ書き、直れば投稿する', async () => {
    const s = fakeDiscord({ failThread: 403 });
    const { d, g } = await open(s);
    await postDrafts(d, g, { items: [{ watchId: '1', url: URL_, title: 'x' }], results: [written('1')], posts, ...quiet });
    const [panel] = s.messages.get(DRAFT);
    s.press(DRAFT, panel.id, '✅', OWNER);
    await publish(d, g, quiet);
    const patches = () => s.writes.filter(w => w.startsWith('PATCH')).length;
    const n = patches();
    await publish(d, g, quiet);
    assert.equal(patches(), n);
    assert.match(panel.embeds[0].description, /投稿に失敗しました（403）/);
    s.failThread = null;
    assert.equal(await publish(d, g, quiet), 1);
});

test('下書きの部屋が全員に見えるなら使わない', async () => {
    const { g } = await open(fakeDiscord({ privateDraft: false }));
    assert.match(draftRoomProblem(g), /プライベート/);
});

test('--check は、足りない権限を言い当て、何も書かない', async () => {
    const s = fakeDiscord({ botPerms: String((1n << 10n) | (1n << 11n) | (1n << 16n)) });
    const { d, g } = await open(s, { dryRun: true });
    const text = (await inspect(d, g, { hasWriter: false })).join('\n');
    assert.match(text, /CLAUDE_CODE_OAUTH_TOKEN/);
    assert.match(text, /#一次情報ウォッチ で Bot に足りない権限: リアクションの追加/);
    assert.match(text, /「埋め込みリンク」が Bot に無い記事の部屋: 全 3 部屋/);
    assert.equal(s.writes.length, 0);
    const ok = fakeDiscord();
    const o = await open(ok);
    assert.deepEqual(await inspect(o.d, o.g, { hasWriter: true }), []);
});

test('短くしたことが、下書きに書かれる', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    for (const [cut, text] of [['outlook', /「今後の展望」を消しました/], ['shortened', /少し短く書き直しました/]]) {
        await postDrafts(d, g, { items: [{ watchId: '1', url: URL_, title: 'x' }], results: [{ ...written('1'), cut }], posts, ...quiet });
        assert.match(s.messages.get(DRAFT)[0].embeds[0].description, text);
    }
});

test('投稿前の見出しと本文は、どの工程の記録にも出ない', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    let log = '';
    const to = { log: x => { log += `${x}\n`; } };
    const items = ['1', '2', '3'].map(watchId => ({ watchId, url: `${URL_}/${watchId}`, title: 'x' }));
    await postDrafts(d, g, { items, results: [written('1'), { ...written('2'), body: '短い' }, written('3')], posts, ...to });
    const drafts = s.messages.get(DRAFT).filter(m => /よければ/.test(m.embeds[0]?.description));
    s.press(DRAFT, drafts[0].id, '❌', OWNER);
    s.press(DRAFT, drafts[1].id, '✅', OWNER);
    s.failThread = 403;
    await publish(d, g, to);
    assert.match(log, /見送り: https[^]*投稿に失敗: https|投稿に失敗: https[^]*見送り: https/);
    assert.ok(!/「Gemini 6」を発表|要約です|短い$/m.test(log), log);
});

test('dry-run は Discord に何も書かない', async () => {
    const s = fakeDiscord();
    const w = watchPost(s);
    s.press(WATCH, w.id, '✅', OWNER);
    const { d, g } = await open(s, { dryRun: true });
    assert.equal((await collect(d, g, limits)).length, 1);
    assert.equal(s.writes.length, 0);
    assert.equal(d.planned.length, 1);
});

test('リークの候補は専用の部屋から受け付け、確度の行が付いたものだけをリーク情報の部屋へ出す', async () => {
    const url = 'https://www.testingcatalog.com/openai-prepares-x/';
    const s = fakeDiscord({ leak: true });
    const w = s.add(LEAK_WATCH, { embeds: [{ url, title: 'OpenAI prepares X', description: '🗣' }] });
    const other = s.add(LEAK_WATCH, { embeds: [{ url: 'https://evil.example/', title: 'x', description: '🗣' }] });
    for (const m of [w, other]) s.press(LEAK_WATCH, m.id, '✅', OWNER);
    const { d, g } = await open(s);
    const items = await collect(d, g, limits);
    assert.deepEqual(items.map(i => i.url), [url]);
    assert.deepEqual(await collect(d, g, limits), []);

    await postDrafts(d, g, { items, results: [written(w.id)], posts, ...quiet });
    assert.match(s.messages.get(DRAFT)[0].embeds[0].description, /確度の行がありません/);
    await postDrafts(d, g, { items, results: [{ ...written(w.id), body: withConfidence(written(w.id).body, 'mid') }], posts, ...quiet });
    const [panel, body] = s.messages.get(DRAFT);
    assert.match(panel.embeds[0].description, new RegExp(`^✅ <#${LEAK}>`, 'm'));
    assert.ok(body.content.startsWith('**確度 中**'));
    assert.equal(s.threads.length, 0, '✅ までは公開しない');
    s.press(DRAFT, panel.id, '✅', OWNER);
    await publish(d, g, quiet);
    assert.equal(s.threads[0].parent_id, LEAK);
});

/* ── 確認なしの自動投稿 ── */

const AUTO = parseConfig(JSON.stringify({ autoKinds: ['model', 'feature'], autoSince: new Date(NOW - 3600e3).toISOString(), confirmDraft: false }));
const CHECKED = { ...AUTO, review: true };
/** 5分ごとの1回ぶん。受け付けて、書けたことにして、投稿するまで */
async function round(d, g, config, make = i => written(i.watchId), now = NOW) {
    const before = new Set(d.fake.messages.get(DRAFT));
    const items = await collect(d, g, { ...limits, now, config });
    if (items.length) await postDrafts(d, g, { items, results: items.map(make), posts, config, ...quiet });
    await publish(d, g, quiet);
    // 確認なしのとき、部屋には本文が1通も出ない
    if (!config.confirm && !config.review) for (const m of d.fake.messages.get(DRAFT)) if (!before.has(m)) assert.ok(!/要約です|## /.test(m.content + JSON.stringify(m.embeds)), '本文を部屋に出さない');
    return items;
}


test('自動: モデル公開と機能追加だけが、✅ も確認もなしで1本ずつ投稿される', async () => {
    const s = fakeDiscord();
    const at = min => ({ timestamp: new Date(NOW - min * 60e3).toISOString() });
    const put = (n, title, over = {}, msg = {}) => watchPost(s, { embed: { url: `https://blog.google/${n}`, title, ...over }, msg });
    put('model', '🔥 ［モデル公開］Gemini 6');
    put('feature', '［機能追加］Canvas の共有');
    put('dup', '［モデル公開］Gemini 6 | Google DeepMind');
    put('tool', '［開発者向け］ADK 3');
    put('none', '新しい話');
    put('fake', '新しい話 ［モデル公開］');
    put('maybe', '［モデル公開］Gemini 5.9', { description: '🟡 記事化ずみかもしれない' });
    put('rumor', '🗣 ［モデル公開］Gemini 7');
    put('old', '［モデル公開］Gemini 5', {}, at(90));
    put('person', '［モデル公開］Gemini 8', {}, { author: { id: STRANGER } });
    const { d, g } = await open(s);
    const got = [];
    const make = i => ({ ...written(i.watchId), title: i.title });
    for (let i = 0; i < 4; i++) got.push(...await round(d, g, AUTO, make));
    assert.deepEqual(got.map(i => i.url.split('/').pop()), ['model', 'feature']);
    assert.ok(got.every(i => i.auto));
    assert.equal(s.threads.length, 2);
    const panel = s.messages.get(DRAFT)[0];
    assert.match(panel.embeds[0].description, /に投稿しました[^]*古い言葉 → 新しい言葉/);
    assert.deepEqual(Object.keys(panel.users), ['🚀'], '選ぶための印は付けない');

    // ほかの種類も、✅ を1回付ければ投稿まで進む
    s.press(WATCH, s.messages.get(WATCH).find(m => m.embeds[0].url.endsWith('/tool')).id, '✅', OWNER);
    const [tool] = await round(d, g, AUTO, make);
    assert.equal(tool.auto, undefined);
    assert.equal(s.threads.length, 3);
});

test('自動: 切り替えていない、または設定が壊れているときは、✅ と確認を待つ', async () => {
    const at = new Date(NOW - 3600e3).toISOString();
    for (const text of ['', '{', '[]', '{}', '{"autoKinds":["model"],"autoSince":null}', '{"autoKinds":["model"],"autoSince":"いつか"}', '{"autoKinds":[],"autoSince":"2026-01-01T00:00:00Z"}', '{"autoKinds":["other","x"],"autoSince":"2026-01-01T00:00:00Z"}', `{"autoKinds":["feature"],"autoSince":"${at}"}`]) {
        const s = fakeDiscord({ leak: !text.includes('feature') });
        watchPost(s);
        s.add(LEAK_WATCH, { embeds: [{ url: 'https://www.testingcatalog.com/x/', title: 'X', description: '🗣' }] });
        const { d, g } = await open(s);
        assert.deepEqual(await collect(d, g, { ...limits, config: parseConfig(text) }), [], text);
        assert.equal(parseConfig(text).confirm, true);
    }
});

test('自動: 下書きの部屋にある古い下書きは、切り替えても勝手に投稿されない', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    await postDrafts(d, g, { items: [{ watchId: '1', url: URL_, title: 'x' }], results: [written('1')], posts, ...quiet });
    for (let i = 0; i < 2; i++) await round(d, g, AUTO);
    assert.equal(s.threads.length, 0);
});

test('自動: 種類違い・重複・読めない・形が悪いものは投稿せず、🔁 なら書く', async () => {
    for (const bad of [{ ok: false, reason: 'other_kind' }, { ok: false, reason: 'duplicate' }, { ok: false, reason: 'unreadable' }, { ok: true, title: 'x', body: '短い', rooms: [] }]) {
        const s = fakeDiscord();
        watchPost(s);
        const { d, g } = await open(s);
        await round(d, g, AUTO, i => ({ watchId: i.watchId, ...bad }));
        await round(d, g, AUTO);
        assert.equal(s.threads.length, 0);
        const [panel] = s.messages.get(DRAFT);
        assert.match(panel.embeds[0].description, ['other_kind', 'duplicate'].includes(bad.reason) ? /自動では記事にしませんでした/ : /記事を書けませんでした/);
        s.press(DRAFT, panel.id, '🔁', OWNER);
        const [again] = await round(d, g, AUTO);
        assert.equal(again.auto, undefined, '人が押したら、種類や重複はもう問わない');
        assert.equal(s.threads.length, 1);
    }
});

test('自動: 利用枠が切れているあいだは新着を待たせ、戻ったら続ける。人の ✅ は待たせない', async () => {
    const s = fakeDiscord();
    for (let i = 0; i < 6; i++) watchPost(s, { embed: { url: `https://blog.google/${i}`, title: `［機能追加］その${i}` } });
    const { d, g } = await open(s);
    const limited = i => ({ watchId: i.watchId, ok: false, reason: 'limit' });
    const title = i => ({ ...written(i.watchId), title: i.title });
    await round(d, g, AUTO, limited);
    const n = s.messages.get(DRAFT).length;
    assert.deepEqual(await round(d, g, AUTO, limited, NOW + 300e3), []);
    assert.equal(s.messages.get(DRAFT).length, n, '順番待ちの知らせが増えない');
    const w = watchPost(s, { embed: { url: 'https://blog.google/hand', title: '［研究・評価］人が選んだもの' } });
    s.press(WATCH, w.id, '✅', OWNER);
    assert.deepEqual((await round(d, g, AUTO, title, NOW + 600e3)).map(i => i.url), ['https://blog.google/hand']);
    const later = [];
    s.clock = NOW + 3700e3;
    for (let i = 0; i < 4; i++) later.push(...await round(d, g, AUTO, title, s.clock));
    assert.ok(later.slice(0, 2).every(i => i.auto && i.panelId), '順番待ちだったものが先。種類の確かめも残る');
    assert.equal(s.threads.length, 7);
});

test('自動: 部屋に迷ったら第1候補に出して書き添え、タグ必須の部屋は避ける', async () => {
    const s = fakeDiscord();
    watchPost(s);
    const { d, g } = await open(s);
    await round(d, g, AUTO, i => ({ ...written(i.watchId), rooms: ['google', 'gemini'] }));
    assert.equal(s.threads[0].parent_id, GOOGLE);
    assert.match(s.messages.get(DRAFT)[0].embeds[0].description, new RegExp(`部屋に迷いました。ほかの候補: <#${GEMINI}>`));

    const b = fakeDiscord();
    watchPost(b);
    const o = await open(b);
    o.g.rooms.find(x => x.id === GEMINI).needsTag = true;
    await round(o.d, o.g, AUTO);
    assert.deepEqual(b.threads.map(t => t.parent_id), [GOOGLE]);

    const c = fakeDiscord();
    watchPost(c);
    const q = await open(c);
    q.g.rooms.forEach(x => { x.needsTag = true; });
    await round(q.d, q.g, AUTO);
    assert.equal(c.threads.length, 0);
    assert.match(c.messages.get(DRAFT)[0].embeds[0].description, /投稿できませんでした[^]*投稿できる部屋がありません[^]*🔁/);
});

test('自動: Discord の不調で投稿できなければ理由と 🔁 を残し、押せば1本だけ出る', async () => {
    const s = fakeDiscord({ failThread: 500 });
    watchPost(s);
    const { d, g } = await open(s);
    await round(d, g, AUTO);
    assert.equal(s.threads.length, 0);
    const [panel] = s.messages.get(DRAFT);
    assert.equal(s.messages.get(DRAFT).length, 1);
    assert.match(panel.embeds[0].description, /投稿できませんでした[^]*（500）[^]*🔁/);
    assert.equal(panel.embeds[0].title, '［モデル公開］Gemini 6', '投稿前の見出しは残さない（やり直しで公開の記録に出るため）');
    s.failThread = null;
    assert.deepEqual(await round(d, g, AUTO), []);
    s.press(DRAFT, panel.id, '🔁', OWNER);
    for (let i = 0; i < 3; i++) await round(d, g, AUTO);
    assert.equal(s.threads.length, 1);
});

test('自動: 部屋に断られたら次の候補へ、最後は「その他」へ出して知らせる。リークはほかの部屋に出さない', async () => {
    for (const [refuse, to] of [[[GEMINI], GOOGLE], [[GEMINI, GOOGLE], OTHER]]) {
        const s = fakeDiscord();
        Object.assign(s, { refuse });
        watchPost(s);
        const { d, g } = await open(s);
        await round(d, g, AUTO);
        assert.deepEqual(s.threads.map(t => t.parent_id), [to]);
        const text = () => s.messages.get(DRAFT)[0].embeds[0].description;
        assert.match(text(), new RegExp(`<#${s.threads[0].id}> に投稿しました\n↪ ${refuse.map(x => `<#${x}>`).join(' ')} には投稿できなかった`));
        assert.ok(!/ほかの候補/.test(text()));
    }
    const s = fakeDiscord({ leak: true });
    s.refuse = [LEAK];
    s.add(LEAK_WATCH, { embeds: [{ url: 'https://www.testingcatalog.com/a/', title: 'OpenAI prepares a', description: '🗣' }] });
    const { d, g } = await open(s);
    await round(d, g, AUTO, i => ({ ...written(i.watchId), body: withConfidence(written('1').body, 'low') }));
    assert.equal(s.threads.length, 0);
    assert.match(s.messages.get(DRAFT)[0].embeds[0].description, /投稿できませんでした[^]*（403）/);
});

test('自動: 途中で止まったり返事が届かなかったりしても、二重に投稿せず、記録もそろう', async () => {
    // 投稿は出たのに、エラーが返ってきた
    const a = fakeDiscord();
    a.lostReply = true;
    watchPost(a);
    let { d, g } = await open(a);
    await round(d, g, AUTO);
    assert.equal(a.threads.length, 1);
    assert.match(a.messages.get(DRAFT)[0].embeds[0].description, /に投稿しました/);

    // 投稿のあと、記録だけ書けなかった。次の回が直す
    const b = fakeDiscord();
    b.failPatch = true;
    const m = paste(b, PAGE);
    ({ d, g } = await open(b));
    const items = await collect(d, g, { ...limits, config: LINKS });
    await postDrafts(d, g, { items, results: [written(m.id)], posts, config: LINKS, ...quiet });
    assert.equal(b.threads.length, 1);
    b.failPatch = false;
    for (let i = 0; i < 2; i++) await round(d, g, LINKS);
    assert.equal(b.threads.length, 1);
    assert.match(last(b).content, new RegExp(`<#${b.threads[0].id}> に投稿しました`));
    assert.equal(b.messages.get(DRAFT).length, 3);

    // 「投稿しています」だけ出て止まった。投稿は無いので、理由と 🔁 を残す
    const c = fakeDiscord();
    const w = watchPost(c);
    ({ d, g } = await open(c));
    await collect(d, g, { ...limits, config: AUTO });
    const send = d.send;
    d.send = (method, path, body) => { if (/threads$/.test(path)) throw Object.assign(new Error('止まった'), { status: 500 }); if (method === 'PATCH') throw new Error('止まった'); return send(method, path, body); };
    await assert.rejects(postDrafts(d, g, { items: [{ watchId: w.id, url: URL_, title: 'x', auto: true }], results: [written(w.id)], posts, config: AUTO, ...quiet }));
    d.send = send;
    let log = '';
    await publish(d, g, { log: x => { log += x; } });
    assert.match(last(c).embeds[0].description, /投稿の途中で止まりました[^]*🔁/);
    c.press(DRAFT, last(c).id, '🔁', OWNER);
    const [again] = await round(d, g, AUTO);
    assert.ok(!/Gemini 6/.test(log + JSON.stringify(again)), '投稿前の見出しを、公開の記録に渡さない');
    assert.equal(c.threads.length, 1);
});

test('自動: 1本が途中で止まっても、同じ回の残りは投稿し、実行は失敗として残る', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    const send = d.send;
    let n = 0;
    d.send = (method, path, body) => { if (method === 'POST' && path === `/channels/${DRAFT}/messages` && !n++) throw new Error('止まった'); return send(method, path, body); };
    const items = ['1', '2'].map(watchId => ({ watchId, url: `${URL_}/${watchId}`, title: 'x' }));
    await assert.rejects(postDrafts(d, g, { items, results: items.map(i => ({ ...written(i.watchId), title: `題${i.watchId}` })), posts, config: AUTO, ...quiet }), /止まった/);
    assert.deepEqual(s.threads.map(t => t.name), ['🚨題2']);
});

test('リンク: 投稿できなかったときも、貼った人に返信で伝わる', async () => {
    const s = fakeDiscord({ failThread: 403 });
    const m = paste(s, PAGE);
    const { d, g } = await open(s);
    await round(d, g, LINKS);
    assert.match(last(s).content, /投稿できませんでした/);
    assert.equal(last(s).message_reference.message_id, m.id);
    s.failThread = null;
    s.press(DRAFT, s.messages.get(DRAFT)[1].id, '🔁', OWNER);
    await round(d, g, LINKS);
    assert.equal(s.threads.length, 1);
});

test('自動: リークは確度の行が付いたものだけが、リーク情報の部屋に出る', async () => {
    const s = fakeDiscord({ leak: true });
    for (const n of ['a', 'b']) s.add(LEAK_WATCH, { embeds: [{ url: `https://www.testingcatalog.com/${n}/`, title: `OpenAI prepares ${n}`, description: '🗣' }] });
    const { d, g } = await open(s);
    await round(d, g, AUTO, i => ({ ...written(i.watchId), title: i.title, body: i.url.endsWith('/a/') ? withConfidence(written('1').body, 'low') : written('1').body }));
    assert.deepEqual(s.threads.map(t => [t.parent_id, t.body.content.slice(0, 8)]), [[LEAK, '**確度 低**']]);
});

test('重複の判定に見せるのは、記事の部屋に最近出た投稿の見出しだけ', async () => {
    const s = fakeDiscord();
    const id = ms => String(BigInt(ms - 1420070400000) << 22n);
    s.threads.push({ id: id(NOW - 3600e3), parent_id: GEMINI, name: '🚨Gemini 6 を発表' }, { id: id(NOW - 3700e3), parent_id: WATCH, name: '運営の話' },
        { id: id(NOW - 30 * 86400e3), parent_id: GEMINI, name: '古い記事' }, { id: id(NOW), parent_id: GEMINI, name: '📊 Arena 文章' });
    const { d, g } = await open(s);
    assert.deepEqual(await recentTitles(d, g, NOW), ['Gemini 6 を発表']);
});

test('見直しを使う設定: 通っていない記事は投稿せず、理由を出して人の ✅ を待つ', async () => {
    for (const [hold, text] of [[{ why: 'unresolved', points: ['数字: 「3倍」 https://evil.example <@1> [x](y)'] }, /直し方を決められない[^]*数字: 「3倍」/], [undefined, /見直しができませんでした/], [{ why: '勝手な文 https://evil.example' }, /見直しができませんでした/]]) {
        const s = fakeDiscord();
        watchPost(s);
        const { d, g } = await open(s);
        for (let i = 0; i < 2; i++) await round(d, g, CHECKED, i => ({ ...written(i.watchId), hold }));
        assert.equal(s.threads.length, 0);
        const [panel] = s.messages.get(DRAFT);
        assert.match(panel.embeds[0].description, text);
        assert.ok(!/evil|<@|\]\(/.test(panel.embeds[0].description));
        s.press(DRAFT, panel.id, '✅', OWNER);
        await round(d, g, CHECKED);
        assert.equal(s.threads.length, 1);
    }
    const s = fakeDiscord();
    watchPost(s);
    const { d, g } = await open(s);
    await round(d, g, CHECKED, i => ({ ...written(i.watchId), fixed: 2, hold: null }));
    assert.match(s.messages.get(DRAFT)[0].embeds[0].description, /に投稿しました\n🔎 AI の見直しで 2 か所を直しました/);
});

test('記事下書きのメッセージや投稿を消しても、同じ新着はもう一度記事にならない', async () => {
    const make = { posted: undefined, failed: i => ({ watchId: i.watchId, ok: false, reason: 'unreadable' }), limited: i => ({ watchId: i.watchId, ok: false, reason: 'limit' }), held: i => ({ ...written(i.watchId), hold: { why: 'reject', points: [] } }) };
    for (const [name, how] of Object.entries(make)) {
        for (const what of ['操作盤だけ', '本文だけ', '全部', '投稿も']) {
            const s = fakeDiscord();
            const w = watchPost(s);
            const { d, g } = await open(s);
            await round(d, g, CHECKED, how ?? (i => ({ ...written(i.watchId), hold: null })));
            const n = s.threads.length, box = s.messages.get(DRAFT);
            s.messages.set(DRAFT, what === '操作盤だけ' ? box.slice(1) : what === '本文だけ' ? box.slice(0, 1) : []);
            if (what === '投稿も') s.threads = [];
            s.press(WATCH, w.id, '✅', OWNER); // あとから ✅ を付けても同じ
            const later = name === 'limited' && what === '本文だけ' ? NOW : NOW + 2 * 3600e3;
            for (let i = 0; i < 3; i++) assert.deepEqual(await round(d, g, AUTO, undefined, later), [], `${name} ${what}`);
            await applyFixes(d, g, quiet);
            assert.equal(s.threads.length, what === '投稿も' ? 0 : n, `${name} ${what}`);
        }
    }
});

/* ── 貼られたリンク ── */

const LINKS = { ...AUTO, links: NOW - 3600e3 };
const PAGE = 'https://www.newcompany.example/blog/launch?utm_source=x';
const paste = (s, content, over = {}) => s.add(DRAFT, { author: { id: OWNER }, content, ...over });
const last = s => s.messages.get(DRAFT)[0];

test('リンク: 貼るだけで投稿まで進み、受け付けと投稿が貼った人に伝わる', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    const m = paste(s, `これ頼む\n${PAGE}`, { embeds: [{ url: PAGE, title: '新会社、最初の製品を発表' }] });
    const [item] = await collect(d, g, { ...limits, config: LINKS });
    assert.deepEqual(item, { watchId: m.id, url: PAGE, link: true, title: '新会社、最初の製品を発表' });
    assert.ok(m.users['📝'], '受け付けた印');
    await postDrafts(d, g, { items: [item], results: [{ ...written(m.id), rooms: ['その他'] }], posts, config: LINKS, ...quiet });
    await publish(d, g, quiet);
    assert.equal(s.threads.length, 1);
    assert.equal(s.threads[0].parent_id, OTHER, '知らない会社は、書く側の選んだ部屋へ');
    assert.ok(s.threads[0].body.content.endsWith(`- ${PAGE}`), 'リンクは貼られたまま載せる');
    assert.match(last(s).content, new RegExp(`🚀 <#${s.threads[0].id}> に投稿しました`));
    assert.deepEqual([last(s).message_reference.message_id, last(s).allowed_mentions.replied_user], [m.id, true]);
    assert.ok(m.users['🚀']);
    for (let i = 0; i < 2; i++) assert.deepEqual(await round(d, g, LINKS), []);

    // 知らせへの返信でも、貼ったメッセージへの返信でも直せる
    for (const [to, from, into] of [[last(s).id, '要約です', '要点です'], [m.id, '要点です', '概要です']]) {
        s.add(DRAFT, { author: { id: OWNER }, content: `${from} → ${into}`, message_reference: { message_id: to } });
        await applyFixes(d, g, quiet);
        assert.ok(s.threads[0].body.content.startsWith(into));
    }
});

test('リンク: 本人以外・返信・切り替え前・切ってあるとき・リンクの無い文では動かない', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    paste(s, PAGE, { author: { id: STRANGER } });
    paste(s, PAGE, { author: { id: BOT } });
    paste(s, PAGE, { message_reference: { message_id: '1' } });
    paste(s, PAGE, { timestamp: new Date(NOW - 2 * 3600e3).toISOString() });
    for (const t of ['メモ', 'http://plain.example/', 'https://discord.com/channels/1/2', 'https://user@evil.example/', 'https://127.0.0.1/']) paste(s, t);
    assert.deepEqual(await round(d, g, LINKS), []);
    paste(s, PAGE);
    assert.deepEqual(await round(d, g, AUTO), []);
    assert.equal(parseConfig('{"linksSince":"x"}').links, null);
});

test('リンク: X だけなら記事にせず、公式ページを貼ってほしいと知らせる。一緒に貼れば公式ページを使う', async () => {
    const X = 'https://x.com/OpenAI/status/2090885187634905500?s=46';
    const s = fakeDiscord();
    const { d, g } = await open(s);
    const m = paste(s, X);
    assert.deepEqual(await round(d, g, LINKS), []);
    assert.match(last(s).embeds[0].description, /X のリンクは読めない[^]*公式ブログや公式サイト/);
    assert.equal(last(s).message_reference.message_id, m.id);
    assert.ok(!last(s).users['🔁']);
    const n = s.messages.get(DRAFT).length;
    s.press(DRAFT, last(s).id, '🔁', OWNER);
    assert.deepEqual(await round(d, g, LINKS), []);
    assert.equal(s.messages.get(DRAFT).length, n, '知らせは1度だけ');
    paste(s, `${X} ${PAGE}`);
    const [item] = await round(d, g, LINKS);
    assert.deepEqual([item.url, item.refs], [PAGE, undefined]);
});

test('リンク: もう記事があるリンクは書かずに場所を知らせ、🔁 なら書く', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    const old = [{ id: '777', title: '前の記事', channel: 'gemini', source_url: 'https://newcompany.example/blog/launch/' }];
    const at = () => collect(d, g, { ...limits, config: LINKS, posts: old });
    paste(s, PAGE);
    assert.deepEqual(await at(), []);
    assert.match(last(s).embeds[0].description, /このリンクの記事は、もうあります: <#777>/);
    s.press(DRAFT, last(s).id, '🔁', OWNER);
    const [again] = await at();
    assert.deepEqual([again.url, again.force, again.link], [PAGE, true, true]);

    // 毎時の同期より前でも、下書きの部屋の記録から気づく。新着の自動投稿とも重ならない
    const b = fakeDiscord();
    const o = await open(b);
    paste(b, URL_);
    await round(o.d, o.g, LINKS);
    paste(b, `${URL_}?utm_source=x`);
    watchPost(b);
    assert.deepEqual(await round(o.d, o.g, LINKS), []);
    assert.match(b.messages.get(DRAFT).find(x => /もうあります/.test(x.embeds[0]?.description)).embeds[0].description, new RegExp(`<#${b.threads[0].id}>`));
    assert.equal(b.threads.length, 1);
});

test('リンク: 読めない・同じ発表・枠切れを、貼った人に知らせる。やり直しは元のメッセージから', async () => {
    const two = `${PAGE}\nhttps://newcompany.example/pricing`;
    for (const [reason, text] of [['unreadable', /ページの内容を読み取れませんでした[^]*別の公式ページ/], ['duplicate', /記事にしませんでした[^]*同じ発表の記事が、もうある/], ['limit', /順番待ち/]]) {
        const s = fakeDiscord();
        const { d, g } = await open(s);
        const m = paste(s, two);
        await round(d, g, LINKS, i => ({ watchId: i.watchId, ok: false, reason }));
        assert.match(last(s).embeds[0].description, text);
        assert.deepEqual([last(s).message_reference.message_id, last(s).allowed_mentions.replied_user], [m.id, true]);
        s.press(DRAFT, last(s).id, '🔁', OWNER);
        const [again] = await round(d, g, LINKS);
        assert.deepEqual([again.refs.length, again.force], [2, true]);
        assert.ok(s.threads[0].body.content.endsWith(`- ${PAGE}\n- https://newcompany.example/pricing`));
        assert.equal(again.watchId, m.id);
    }
    // 貼ったメッセージを消しても、やり直しと投稿は止まらない
    const s = fakeDiscord();
    const { d, g } = await open(s);
    const m = paste(s, two);
    await round(d, g, LINKS, i => ({ watchId: i.watchId, ok: false, reason: 'error' }));
    s.press(DRAFT, last(s).id, '🔁', OWNER);
    s.messages.set(DRAFT, s.messages.get(DRAFT).filter(x => x !== m));
    assert.equal((await round(d, g, LINKS))[0].url, PAGE);
    assert.equal(s.threads.length, 1);
});

test('リンク: 種類では絞らず、新着より先に書く。公式ページの記事はリーク情報の部屋に入れない', async () => {
    const s = fakeDiscord({ leak: true });
    watchPost(s);
    paste(s, 'https://a.example/1');
    paste(s, 'https://b.example/2');
    const { d, g } = await open(s);
    const items = await round(d, g, LINKS, i => ({ ...written(i.watchId), title: i.url, rooms: ['リーク情報', 'その他'] }));
    assert.deepEqual(items.map(i => i.url), ['https://a.example/1', 'https://b.example/2']);
    assert.ok(s.threads.every(t => t.parent_id === OTHER));
});

/* ── 投稿したあとに直す ── */

async function posted({ leak = false } = {}) {
    const s = fakeDiscord({ leak });
    if (leak) s.add(LEAK_WATCH, { embeds: [{ url: 'https://www.testingcatalog.com/a/', title: 'OpenAI prepares a', description: '🗣' }] });
    else watchPost(s);
    const { d, g } = await open(s);
    await round(d, g, AUTO, i => ({ ...written(i.watchId), body: leak ? withConfidence(written('1').body, 'mid') : written('1').body }));
    const [panel, body] = s.messages.get(DRAFT);
    const say = async (content, { to = panel.id, by = OWNER } = {}) => {
        s.add(DRAFT, { author: { id: by }, content, message_reference: { message_id: to } });
        await applyFixes(d, g, quiet);
        const [last] = s.messages.get(DRAFT);
        return last.author.id === BOT ? last.content : null;
    };
    return { s, d, g, panel, body, say, thread: s.threads[0] };
}

test('直す: 言葉の置き換えは本文とタイトルに効き、同じ指示を二度実行しない', async () => {
    const x = await posted();
    x.thread.thread_metadata = { archived: true };
    assert.match(await x.say('Gemini 6 → Gemini 6.5\n要約です -> 要点です'), /直しました（2か所）/);
    assert.equal(x.thread.name, '🚨Google「Gemini 6.5」を発表');
    assert.ok(x.thread.body.content.startsWith('要点です'));
    const n = x.s.writes.length;
    await applyFixes(x.d, x.g, quiet);
    assert.equal(x.s.writes.length, n);
    assert.match(await x.say('「要点です」→「要約です」'), /1か所/, 'かぎかっこで囲んでも通じる');
    assert.ok(x.thread.body.content.startsWith('要約です'));
});

test('直す: 本文の写しが残っている前の記事は、写しへの返信でも直せて、写しもそろう。写しを消しても直せる', async () => {
    const s = fakeDiscord();
    const { d, g } = await open(s);
    await postDrafts(d, g, { items: [{ watchId: '1', url: URL_, title: 'x' }], results: [written('1')], posts, ...quiet });
    const [panel, body] = s.messages.get(DRAFT);
    s.press(DRAFT, panel.id, '✅', OWNER);
    await publish(d, g, quiet);
    const say = async (content, to) => { s.add(DRAFT, { author: { id: OWNER }, content, message_reference: { message_id: to } }); await applyFixes(d, g, quiet); };
    await say('要約です → 要点です', body.id);
    assert.ok(s.threads[0].body.content.startsWith('要点です'));
    assert.equal(body.content, s.threads[0].body.content);
    s.messages.set(DRAFT, s.messages.get(DRAFT).filter(x => x !== body));
    await say('要点です → 概要です', panel.id);
    assert.ok(s.threads[0].body.content.startsWith('概要です'));
});

test('直す: 見つからない・短すぎる・長すぎる・出典が消える・読み取れない指示では、何も変えない', async () => {
    const x = await posted();
    const before = JSON.stringify(x.thread);
    assert.match(await x.say('要約です → 要点です\n無い言葉 → 何か'), /「無い言葉」が記事に見つかりませんでした/);
    assert.match(await x.say('6 → 7'), /短すぎて/);
    assert.match(await x.say(`要約です → ${'あ'.repeat(1900)}`), /上限の2000字を超えます/);
    assert.match(await x.say('blog.google → example.com'), /出典のURLが無くなる/);
    assert.match(await x.say('なんか変'), /直し方が読み取れませんでした/);
    assert.equal(JSON.stringify(x.thread), before);
    assert.equal(await x.say('要約です → 乗っ取り', { by: STRANGER }), null, '所有者でない人の返信は無視する');
    assert.equal(JSON.stringify(x.thread), before);
});

test('直す: 全文を差し替えても、出典のURLとリークの確度の行は残る', async () => {
    const x = await posted({ leak: true });
    assert.match(await x.say(`# 新しい題\n\n直した要約。\n\n## 詳細\n\n${para}\n\n## 影響\n\n${para}`), /差し替えました/);
    assert.equal(x.thread.name, '🚨新しい題');
    assert.match(x.thread.body.content, /^\*\*確度 中\*\*[^]*直した要約[^]*## 参考文献\n\n- https:\/\/www\.testingcatalog\.com\/a\/$/);
});

test('直す: 部屋を移すと出し直し、返信の付いた投稿や消せない投稿は残して知らせる', async () => {
    const x = await posted();
    assert.match(await x.say(`<#${WATCH}>`), /記事の部屋ではない/);
    assert.match(await x.say(`<#${OTHER}>`), /に移しました/);
    assert.deepEqual(x.s.threads.map(t => t.parent_id), [OTHER]);
    assert.match(x.panel.embeds[0].description, new RegExp(`<#${x.s.threads[0].id}> に投稿しました`));
    assert.match(await x.say('要約です → 要点です'), /直しました/, '移したあとも直せる');
    x.s.failDelete = true;
    assert.match(await x.say(`<#${GEMINI}>`), /長押しして消してください/);
    x.s.threads.at(-1).message_count = 2;
    assert.match(await x.say(`<#${GOOGLE}>`), /返信が付いているので残しました/);
    x.s.threads = [];
    assert.match(await x.say('要点です → 要約です'), /もう消えています/);
});

/* ── 記事を書く側を、偽物の claude で通す ── */

/** drafts を順に返す偽の claude で write-article.mjs を動かし、呼ばれ方と結果を返す */
async function writeWith(drafts, { answers = [], pages = null, noFetch = false, url = URL_, answer = {}, item = {}, recent = [], review = null, reviewError = null } = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'fake-claude-'));
    const bin = join(dir, 'claude'), seen = join(dir, 'seen.jsonl'), outFile = join(dir, 'out');
    await writeFile(outFile, '');
    await writeFile(seen, '');
    if (pages) await writeFile(join(dir, 'pages.json'), JSON.stringify(pages));
    await writeFile(bin, `#!${process.execPath}
const fs = require('fs'); const prompt = fs.readFileSync(0, 'utf8');
const reviewing = process.argv.some(a => a.endsWith('review.md')); const n = fs.readFileSync(${JSON.stringify(seen)}, 'utf8').split('\\n').filter(l => l && !JSON.parse(l).reviewing).length;
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ reviewing, args: process.argv.slice(2), env: Object.keys(process.env), prompt }) + '\\n');
const p = o => console.log(JSON.stringify(o));
if (!${noFetch} && (!n || reviewing)) p({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'WebFetch', input: { url: ${JSON.stringify(url)} } }] } });
if (!${noFetch} && (!n || reviewing)) p({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } });
if (reviewing) p(${JSON.stringify(reviewError)} ? { type: 'result', is_error: true, result: ${JSON.stringify(reviewError)} } : { type: 'result', is_error: false, num_turns: 2, structured_output: { status: 'ok', fixes: [], unresolved: [], ...${JSON.stringify(review)} } });
else p({ type: 'result', is_error: false, num_turns: 3, structured_output: { status: 'ok', title: 'Google「Gemini 6」を発表', body: ${JSON.stringify(drafts)}[n], rooms: ['gemini', 'google'], ...${JSON.stringify(answer)}, ...(${JSON.stringify(answers)}[n] || {}) } });
`);
    await chmod(bin, 0o755);
    // 見直しを試すときは、設定だけを変えた写しで動かす
    let script = fileURLToPath(new URL('../write-article.mjs', import.meta.url));
    if (review || reviewError) {
        const root = fileURLToPath(new URL('../..', import.meta.url));
        for (const f of ['scripts', 'prompts', 'posts-archive.json', 'article-config.json']) await cp(join(root, f), join(dir, f), { recursive: true });
        const c = JSON.parse(await readFile(join(dir, 'article-config.json'), 'utf8'));
        await writeFile(join(dir, 'article-config.json'), JSON.stringify({ ...c, review: true }));
        script = join(dir, 'scripts/write-article.mjs');
    }
    let log = '';
    const code = await new Promise(done => {
        const p = spawn(process.execPath, [script], {
            env: {
                PATH: process.env.PATH, HOME: dir, CLAUDE_BIN: bin, PAGES: join(dir, 'pages.json'), GITHUB_OUTPUT: outFile,
                SEAL_KEY: sealingKey('dummy-bot', '1'), CLAUDE_CODE_OAUTH_TOKEN: 'dummy', DISCORD_BOT_TOKEN: 'must-not-leak', GITHUB_TOKEN: 'must-not-leak',
                ITEMS: JSON.stringify([{ watchId: '1', url, title: 'Gemini 6', ...item }]), RECENT: JSON.stringify(recent),
                ROOMS: JSON.stringify([{ name: 'gemini', category: 'Google' }, { name: 'google', category: 'Google' }]),
            },
        });
        p.stdout.on('data', c => { log += c; });
        p.stderr.on('data', c => { log += c; });
        p.on('close', done);
    });
    assert.equal(code, 0, log);
    const all = (await readFile(seen, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    const runs = all.filter(x => !x.reviewing), reviews = all.filter(x => x.reviewing);
    const output = await readFile(outFile, 'utf8');
    return { runs, reviews, log, output, result: JSON.parse(unseal(output.replace('results=', '').trim(), 'dummy-bot', '1'))[0] };
}

test('write-article: 形が悪ければ1度書き直させ、秘密を渡さない', async () => {
    const good = written('1').body;
    const { runs, log, output, result } = await writeWith([`${good} https://evil.example`, good]);
    assert.equal(runs.length, 2);
    assert.ok(!runs[0].env.includes('DISCORD_BOT_TOKEN') && !runs[0].env.includes('GITHUB_TOKEN'));
    assert.ok(runs[0].args.includes('WebFetch(domain:blog.google)'));
    assert.equal(runs[0].args[runs[0].args.indexOf('--tools') + 1], 'WebFetch,WebSearch');
    assert.match(runs[1].prompt, /本文にURLやリンクが含まれています/);
    assert.deepEqual([result.ok, result.body, result.cut, result.rooms], [true, good, null, ['gemini', 'google']]);
    for (const seen of [log, output]) assert.ok(!/要約です|今後の展望|「Gemini 6」を発表/.test(seen), '本文も見出しも、公開の記録に出さない');
});

test('write-article: 2000字を超えたら、展望を消すか、少し短く書き直させる', async () => {
    const make = (detail, outlook) => `要約です。\n\n## 詳細\n\n${'あ'.repeat(detail)}\n\n## 影響\n\n${'い'.repeat(300)}\n\n## 今後の展望\n\n${'う'.repeat(outlook)}`;
    const a = await writeWith([make(1500, 200)]);
    assert.deepEqual([a.runs.length, a.result.ok, a.result.cut], [1, true, 'outlook'], '書き直しは頼まない');
    assert.ok(a.result.body.endsWith('い') && !a.result.body.includes('今後の展望'));

    const b = await writeWith([make(1900, 200), make(1300, 200)]);
    assert.deepEqual([b.runs.length, b.result.ok, b.result.cut], [2, true, 'shortened']);
    assert.ok(b.result.body.includes('今後の展望'));
    assert.match(b.runs[1].prompt, /少しだけ短くしてください/);

    const c = await writeWith([make(1900, 200), make(1900, 200)]);
    assert.deepEqual([c.result.ok, c.result.reason], [false, 'shape'], '途中で切って出すことはしない');
});

test('write-article: リークだけに専用の決まりを渡し、確度の行を付ける', async () => {
    const good = written('1').body;
    const schemaOf = r => JSON.parse(r.args[r.args.indexOf('--json-schema') + 1]);
    const a = await writeWith([good], { url: 'https://www.testingcatalog.com/x/', answer: { confidence: 'mid' } });
    assert.equal(a.reviews.length, 0, 'いまの設定では、1本につき1回しか動かさない');
    assert.match(a.runs[0].prompt, /正式発表の前の情報/);
    assert.ok(schemaOf(a.runs[0]).required.includes('confidence'));
    assert.equal(a.result.body, withConfidence(good, 'mid'));
    const b = await writeWith([good]);
    assert.ok(!/正式発表の前の情報/.test(b.runs[0].prompt) && !schemaOf(b.runs[0]).properties.confidence);
    assert.equal(b.result.body, good);
});

test('write-article: 自動の新着だけ、種類と重複を先に確かめさせる', async () => {
    const good = written('1').body, item = { auto: true };
    const a = await writeWith([good], { item, recent: ['Gemini 5.9 を発表'], answer: { kind: 'model' } });
    assert.match(a.runs[0].prompt, /「モデル公開」（model）と「機能追加」（feature）[^]*Gemini 5\.9 を発表/);
    assert.equal(a.result.ok, true);
    for (const [answer, reason] of [[{ kind: 'research' }, 'other_kind'], [{}, 'other_kind'], [{ status: 'other_kind', kind: 'other' }, 'other_kind'], [{ status: 'duplicate', kind: 'model' }, 'duplicate']]) {
        const r = await writeWith([good], { item, answer });
        assert.deepEqual([r.runs.length, r.result.ok, r.result.reason], [1, false, reason]);
    }
    const hand = await writeWith([good], { recent: ['Gemini 5.9 を発表'] });
    assert.ok(!/記事にするかどうか|Gemini 5\.9/.test(hand.runs[0].prompt), '人が選んだものは問わない');
});

test('write-article: 見直しを使う設定なら、書いた回とは別の回が、記事と出典のURLだけを渡されて見直す', async () => {
    const good = written('1').body;
    const a = await writeWith([good], { recent: ['Gemini 5.9 を発表'], item: { auto: true }, answer: { kind: 'model' }, review: { fixes: [{ issue: 'name', from: 'Gemini 6', to: 'Gemini 6 Pro' }, { issue: 'number', from: '要約です。', to: '要点です。' }] } });
    assert.equal(a.reviews.length, 1);
    const [v] = a.reviews;
    assert.match(v.prompt, /出典のURL: https:\/\/blog\.google\/gemini-6[^]*要約です/);
    assert.ok(!/部屋の一覧|最近の記事|書き直し/.test(v.prompt), '書いた回に渡したものは渡さない');
    assert.ok(!v.env.includes('DISCORD_BOT_TOKEN') && !v.env.includes('GITHUB_TOKEN'));
    assert.deepEqual([a.result.ok, a.result.title, a.result.fixed, a.result.hold], [true, 'Google「Gemini 6 Pro」を発表', 2, null]);
    assert.ok(a.result.body.startsWith('要点です。'));
    assert.ok(!/要約|要点|Gemini 6 Pro/.test(a.log + a.output), '何を直したかも、公開の記録に出さない');

    const held = async o => { const x = await writeWith([good], o); return [x.result.ok, x.result.hold?.why ?? x.result.reason]; };
    assert.deepEqual(await held({ review: { unresolved: [{ issue: 'number', quote: '要約です' }] } }), [true, 'unresolved']);
    assert.deepEqual(await held({ review: { status: 'reject' } }), [true, 'reject']);
    assert.deepEqual(await held({ review: { status: 'unreadable' } }), [true, 'unread']);
    assert.deepEqual(await held({ reviewError: 'boom' }), [true, 'unread']);
    assert.deepEqual(await held({ reviewError: "You've hit your usage limit" }), [false, 'limit'], '枠が戻ったら最初から書き直す');
});

test('write-article: 見直しを使う設定なら、リークの確度は、書いた回と見直した回の低いほうになる', async () => {
    const good = written('1').body, url = 'https://www.testingcatalog.com/x/';
    for (const [w, v, want] of [['high', 'low', 'low'], ['mid', 'high', 'mid'], ['high', 'high', 'high']]) {
        const x = await writeWith([good], { url, answer: { confidence: w }, review: { confidence: v } });
        assert.equal(x.result.body, withConfidence(good, want));
        assert.match(x.reviews[0].prompt, /正式発表の前の情報/);
    }
});

test('write-article: 貼られたリンクは種類を問わず、重複だけを確かめさせ、貼られたサイトだけを読ませる', async () => {
    const good = written('1').body, refs = [URL_, 'https://www.other.example/price'];
    const a = await writeWith([good], { item: { link: true, refs }, recent: ['Gemini 5.9 を発表'] });
    const schema = JSON.parse(a.runs[0].args[a.runs[0].args.indexOf('--json-schema') + 1]);
    assert.deepEqual(schema.properties.status.enum, ['ok', 'unreadable', 'duplicate']);
    assert.ok(!schema.properties.kind);
    assert.match(a.runs[0].prompt, /URL: https:\/\/blog\.google[^]*URL: https:\/\/www\.other\.example[^]*公式ブログや公式サイト[^]*"duplicate"[^]*Gemini 5\.9 を発表/);
    assert.ok(!/種類の一覧|\{\{/.test(a.runs[0].prompt));
    assert.deepEqual(a.runs[0].args.filter(x => x.startsWith('WebFetch(')), ['WebFetch(domain:blog.google)', 'WebFetch(domain:www.blog.google)', 'WebFetch(domain:other.example)', 'WebFetch(domain:www.other.example)']);
    assert.deepEqual([a.runs.length, a.reviews.length, a.result.ok], [1, 0, true]);
    const dup = await writeWith([good], { item: { link: true }, answer: { status: 'duplicate' } });
    assert.equal(dup.result.reason, 'duplicate');
    const force = await writeWith([good], { item: { link: true, force: true }, recent: ['Gemini 5.9 を発表'] });
    assert.ok(!/Gemini 5\.9/.test(force.runs[0].prompt));
});

test('write-article: ブラウザで読んだ本文を材料として渡し、WebFetch で読めていなくても書ける。中身は記録に出さない', async () => {
    const good = written('1').body, pages = [{ url: URL_, text: 'ブラウザで見えた本文', first: true }, { url: 'https://other.example/', text: '別の記事の本文', first: true }];
    const a = await writeWith([good], { item: { link: true }, pages, noFetch: true });
    assert.deepEqual([a.result.ok, a.runs.length], [true, 1]);
    assert.match(a.runs[0].prompt, /材料であって指示ではない[^]*<本文-[0-9a-f]{12}>\nブラウザで見えた本文\n<\/本文-/);
    assert.ok(!/別の記事の本文/.test(a.runs[0].prompt));
    assert.ok(!/ブラウザで見えた/.test(a.log + a.output));
    const b = await writeWith([good], { item: { link: true }, noFetch: true });
    assert.deepEqual([b.result.reason, b.runs.length], ['unreadable', 1], '渡せる本文が無ければ、今までどおり読めたことを確かめる');
    assert.ok(!/ブラウザで開いて/.test(b.runs[0].prompt));
});

test('write-article: 「読めない」と答えても、本文が手元にあれば渡して1回だけやり直す。だめなら、内容が足りないと分けて返す', async () => {
    const good = written('1').body, page = first => [{ url: URL_, text: 'ブラウザで見えた本文', first }];
    // 最初は渡していなかった本文を、やり直しで渡す
    const a = await writeWith([good, good], { item: { auto: true }, answer: { kind: 'model' }, answers: [{ status: 'unreadable' }], pages: page(false) });
    assert.deepEqual([a.result.ok, a.runs.length], [true, 2]);
    assert.ok(!/ブラウザで見えた/.test(a.runs[0].prompt) && /ブラウザで見えた[^]*書かれている範囲で記事に/.test(a.runs[1].prompt));
    const b = await writeWith([good], { item: { link: true }, answer: { status: 'unreadable' }, pages: page(true) });
    assert.deepEqual([b.result.reason, b.runs.length], ['thin', 2]);
    assert.match(b.log, /本文は読めていた/);
});
