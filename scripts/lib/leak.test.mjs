import test from 'node:test';
import assert from 'node:assert/strict';

import { createDiscord } from './discord.mjs';
import { CONFIDENCE, hasConfidence, isLeakUrl, leakWatchRoom, looksLikeLeak, parseFeed, run, withConfidence } from './leak.mjs';

const GUILD = '1', BOT = '900', ROOM = '50', NOW = Date.parse('2026-12-27T00:00:00Z');
const channels = (hidden = true) => [{
    id: ROOM, type: 0, name: '🕵️｜リークウォッチ', permission_overwrites: hidden ? [{ id: GUILD, allow: '0', deny: String(1n << 10n) }] : [],
}];
const url = n => `https://www.testingcatalog.com/${n}/`;

function fake({ list = channels(), at = NOW } = {}) {
    const s = { messages: [], clock: at, writes: 0 };
    s.d = createDiscord({ token: 'x', pause: 0, fetchImpl: async (u, init) => {
        const path = new URL(u).pathname.replace('/api/v10', '');
        if (path === `/guilds/${GUILD}/channels`) return Response.json(list);
        if (path === '/users/@me') return Response.json({ id: BOT });
        assert.equal(path, `/channels/${ROOM}/messages`);
        if (init.method === 'GET') {
            const before = new URL(u).searchParams.get('before');
            const from = before ? s.messages.findIndex(m => m.id === before) + 1 : 0;
            return Response.json(s.messages.slice(from, from + 100));
        }
        s.writes++;
        s.messages.unshift({ id: String(100 + s.writes), author: { id: BOT }, timestamp: new Date(s.clock).toISOString(), ...JSON.parse(init.body) });
        return Response.json({ id: 'x' });
    } });
    s.go = (items, over = {}) => run(s.d, { guildId: GUILD, posts: [], now: s.clock, log: () => { }, feed: async () => items, ...over });
    return s;
}

test('見出しから、リークと発表ずみのニュースを分ける', () => {
    for (const t of ['OpenAI prepares Biz, a private business Dot for ChatGPT', 'Google is working on PixelBots, new AI agents for Antigravity',
        'Gemini 4 Live spotted in Google Cloud billing catalog', 'Grok 4.8 teaser hints at December 9 release date',
        'Early outputs: Anthropic is A/B testing Claude Opus 5.6', 'Mistral develops Bytes, new proactive AI agents for Vibe']) assert.ok(looksLikeLeak(t), t);
    for (const t of ['Anthropic launches Claude Opus 5.6 and Sonnet 5.6', 'Mistral launches $74.99 Vibe Max plan with 5x Pro usage',
        'Google DeepMind releases CellGemma to predict cell responses', 'Muse AI agent from Meta is now available in the EU']) assert.ok(!looksLikeLeak(t), t);
});

test('最初の実行は案内だけを出し、過去の記事は流さない。そのあとの新着を1回だけ出す', async () => {
    const s = fake();
    const old = { title: 'OpenAI prepares Old', url: url('old'), at: NOW - 3600e3 };
    assert.equal(await s.go([old]), 0);
    assert.equal(s.messages.length, 1);
    s.clock = NOW + 7200e3;
    const items = [old, { title: 'OpenAI prepares New [x](y)', url: url('new'), at: NOW + 3600e3 }, { title: 'OpenAI launches Z', url: url('z'), at: NOW + 3600e3 }];
    assert.equal(await s.go(items), 1);
    assert.equal(s.messages[0].embeds[0].url, url('new'));
    assert.ok(!s.messages[0].embeds[0].title.includes('[x]('));
    assert.equal(await s.go(items), 0, '同じ候補を二度出さない');
    assert.equal(await s.go([{ ...items[1], url: url('done') }], { posts: [{ source_url: url('done') }] }), 0, '記事にしたものは出さない');
});

test('一度に出しすぎず、長く止まっていても古い記事は流さない', async () => {
    const s = fake();
    await s.go([]);
    s.clock = NOW + 10 * 86400e3;
    const many = Array.from({ length: 8 }, (_, i) => ({ title: `Google tests ${i}`, url: url(i), at: s.clock - (i + 1) * 3600e3 }));
    const stale = { title: 'Google tests stale', url: url('stale'), at: NOW + 86400e3 };
    assert.equal(await s.go([...many, stale]), 5);
    assert.equal(await s.go([...many, stale]), 3);
    assert.ok(!s.messages.some(m => m.embeds[0].url === url('stale')));
});

test('部屋が無い、または2つあるなら何もしない', async () => {
    for (const list of [[], [...channels(), ...channels()]]) {
        const s = fake({ list });
        assert.ok(leakWatchRoom(list).problem);
        assert.equal(await s.go([]), 0);
        assert.equal(s.writes, 0);
    }
});

test('公開の部屋でも動き、候補には必ず「未確認」と付く', async () => {
    const s = fake({ list: channels(false) });
    await s.go([]);
    assert.match(s.messages[0].embeds[0].description, /確認の取れていない/);
    s.clock = NOW + 7200e3;
    assert.equal(await s.go([{ title: 'OpenAI prepares New', url: url('new'), at: NOW + 3600e3 }]), 1);
    assert.match(s.messages[0].embeds[0].description, /未確認/);
});

test('参加者の会話で埋もれても、始め直さず、同じ候補を二度出さない', async () => {
    const s = fake({ list: channels(false) });
    await s.go([]);
    s.clock = NOW + 7200e3;
    const items = [{ title: 'OpenAI prepares New', url: url('new'), at: NOW + 3600e3 }];
    assert.equal(await s.go(items), 1);
    const chat = n => Array.from({ length: n }, (_, i) => ({ id: `c${n}-${i}`, author: { id: '7' }, timestamp: new Date(s.clock).toISOString(), embeds: [] }));
    s.messages.unshift(...chat(450));
    assert.equal(await s.go(items), 0);
    assert.equal(s.writes, 2);
    s.messages.unshift(...chat(2500));
    assert.equal(await s.go(items), 0, '遡り切れないときは何もしない');
    assert.equal(s.writes, 2);
});

test('フィードを読み、ほかのサイトへのリンクは捨てる', () => {
    const item = (t, u) => `<item><title><![CDATA[ ${t} ]]></title><link>${u}</link><pubDate>Sat, 26 Dec 2026 13:33:18 +0000</pubDate></item>`;
    const got = parseFeed(item('A &amp; B', url('a')) + item('C', 'https://evil.example/testingcatalog.com'));
    assert.deepEqual(got, [{ title: 'A & B', url: url('a'), at: Date.parse('2026-12-26T13:33:18Z') }]);
    assert.ok(!isLeakUrl('https://testingcatalog.com.evil.example/'));
});

test('確度の行は必ず1つだけ付き、選べていなければ「低」になる', () => {
    assert.ok(withConfidence('本文', 'high').startsWith('**確度 高**'));
    for (const bad of [undefined, 'sure', 'constructor']) assert.ok(withConfidence('本文', bad).startsWith('**確度 低**'));
    const twice = withConfidence(withConfidence('本文', 'mid'), 'low');
    assert.equal(twice.match(/確度/g).length, 1);
    assert.ok(hasConfidence(twice));
    // サイトの抜粋は「20字より長い最初の段落」を使う。確度の行がそこに入り込むと、記事の要約が出なくなる
    for (const line of Object.values(CONFIDENCE)) assert.ok(line.replace(/\*\*/g, '').length <= 20, `${line} ${line.replace(/\*\*/g, '').length}`);
});
