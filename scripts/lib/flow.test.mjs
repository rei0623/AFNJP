import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDiscord } from './discord.mjs';
import { sealingKey, unseal } from './seal.mjs';
import { withConfidence } from './leak.mjs';
import { openGuild, draftRoomProblem, collect, postDrafts, publish, inspect } from './flow.mjs';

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
        if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
            const msg = find(m[1], m[2]);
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
            assert.ok(body.name.length <= 100 && body.message.content.length <= 2000);
            const t = { id: String(next++), parent_id: m[1], name: body.name, owner_id: BOT, body: body.message };
            s.threads.push(t);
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

/* ── 記事を書く側を、偽物の claude で通す ── */

/** drafts を順に返す偽の claude で write-article.mjs を動かし、呼ばれ方と結果を返す */
async function writeWith(drafts, { url = URL_, answer = {} } = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'fake-claude-'));
    const bin = join(dir, 'claude'), seen = join(dir, 'seen.jsonl'), outFile = join(dir, 'out');
    await writeFile(outFile, '');
    await writeFile(seen, '');
    await writeFile(bin, `#!${process.execPath}
const fs = require('fs'); const prompt = fs.readFileSync(0, 'utf8');
const n = fs.readFileSync(${JSON.stringify(seen)}, 'utf8').split('\\n').length - 1;
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env), prompt }) + '\\n');
const p = o => console.log(JSON.stringify(o));
if (!n) p({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'WebFetch', input: { url: ${JSON.stringify(url)} } }] } });
if (!n) p({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } });
p({ type: 'result', is_error: false, num_turns: 3, structured_output: { status: 'ok', title: 'Google「Gemini 6」を発表', body: ${JSON.stringify(drafts)}[n], rooms: ['gemini', 'google'], ...${JSON.stringify(answer)} } });
`);
    await chmod(bin, 0o755);
    let log = '';
    const code = await new Promise(done => {
        const p = spawn(process.execPath, [fileURLToPath(new URL('../write-article.mjs', import.meta.url))], {
            env: {
                PATH: process.env.PATH, HOME: dir, CLAUDE_BIN: bin, GITHUB_OUTPUT: outFile,
                SEAL_KEY: sealingKey('dummy-bot', '1'), CLAUDE_CODE_OAUTH_TOKEN: 'dummy', DISCORD_BOT_TOKEN: 'must-not-leak', GITHUB_TOKEN: 'must-not-leak',
                ITEMS: JSON.stringify([{ watchId: '1', url, title: 'Gemini 6' }]),
                ROOMS: JSON.stringify([{ name: 'gemini', category: 'Google' }, { name: 'google', category: 'Google' }]),
            },
        });
        p.stdout.on('data', c => { log += c; });
        p.stderr.on('data', c => { log += c; });
        p.on('close', done);
    });
    assert.equal(code, 0, log);
    const runs = (await readFile(seen, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    const output = await readFile(outFile, 'utf8');
    return { runs, log, output, result: JSON.parse(unseal(output.replace('results=', '').trim(), 'dummy-bot', '1'))[0] };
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
    assert.match(a.runs[0].prompt, /正式発表の前の情報/);
    assert.ok(schemaOf(a.runs[0]).required.includes('confidence'));
    assert.equal(a.result.body, withConfidence(good, 'mid'));
    const b = await writeWith([good]);
    assert.ok(!/正式発表の前の情報/.test(b.runs[0].prompt) && !schemaOf(b.runs[0]).properties.confidence);
    assert.equal(b.result.body, good);
});
