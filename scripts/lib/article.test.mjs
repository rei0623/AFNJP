import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
    articleRooms, chosenRoom, clean, contentOf, decideRooms, draftPanel, dropOutlook, isDraftRoom, problemsOf,
    readPanel, roomInReply, tidy, NON_ARTICLE_CATEGORIES, PRIVATE_CATEGORIES,
} from './article.mjs';
import { MOVED, rankRooms, withRoomsNow } from './rooms.mjs';
import { readRun } from './claude-run.mjs';

const URL_ = 'https://example.com/news/new-model';
const para = 'この文章は、記事の本文として十分な長さがあるかを確かめるために置いた、意味の薄い説明の文です。'.repeat(6);
export const GOOD = {
    title: 'Example社、新モデル「Foo 2」を公開',
    body: `Example社は新モデルを公開しました。\n\n## 技術的詳細\n\n${para}\n\n## 今後の展望\n\n${para}`,
};

test('ふつうの記事は通る', () => assert.deepEqual(problemsOf(GOOD, URL_), []));

/** 参考文献を含めてちょうど n 字の本文を作る。増やすのは「技術的詳細」の側 */
const bodyOf = (n, outlook = 60) => {
    const tail = `\n\n## 今後の展望\n\n${'望'.repeat(outlook)}`;
    const head = '要約です。\n\n## 技術的詳細\n\n### 内訳\n\n';
    return head + '詳'.repeat(n - contentOf(head.trimEnd() + tail, URL_).length - (head.length - head.trimEnd().length)) + tail;
};

test('2000字は、参考文献を入れ、タイトルを入れずに数える', () => {
    assert.equal(contentOf(bodyOf(2000), URL_).length, 2000);
    assert.deepEqual(problemsOf({ ...GOOD, title: 'あ'.repeat(90), body: bodyOf(2000) + '' }, URL_).filter(p => /字/.test(p)), []);
    assert.match(problemsOf({ ...GOOD, body: bodyOf(2001) }, URL_).join(), /1字超えています/);
});

test('超えた分が「今後の展望」で足りるなら、そこだけ消す', () => {
    const body = bodyOf(2050);
    const got = dropOutlook({ title: 't', body }, URL_);
    assert.equal(got.body, body.slice(0, body.indexOf('\n\n## 今後の展望')), 'ほかは1文字も変えない');
    assert.ok(contentOf(got.body, URL_).endsWith(`- ${URL_}`), '参考文献は残る');
    assert.equal(dropOutlook({ title: 't', body: bodyOf(2000) }, URL_), null, '収まっているなら消さない');
    assert.equal(dropOutlook({ title: 't', body: bodyOf(2300) }, URL_), null, '消しても収まらないなら消さない');
    const middle = `要約\n\n## 今後の展望\n\n短い\n\n## 影響\n\n${'あ'.repeat(2000)}`;
    assert.equal(dropOutlook({ title: 't', body: middle }, URL_), null, '最後に無いものは消さない');
});

test('ページから混ぜられたリンクやメンションは通さない', () => {
    for (const bad of ['詳しくは https://evil.example へ', '[こちら](evil)', 'discord.gg/abc', '@everyone', '<@123>']) {
        assert.ok(problemsOf({ ...GOOD, body: `${GOOD.body}\n${bad}` }, URL_).length, bad);
    }
});

test('表・引用記号・コードブロックは通さない', () => {
    for (const bad of ['| a | b |', '増えました【1】', '増えました[2]', '※1 注', '```js\n```']) {
        assert.ok(problemsOf({ ...GOOD, body: `${GOOD.body}\n${bad}` }, URL_).length, bad);
    }
});

test('タイトル行・参考文献・囲みが混ざっても落とす', () => {
    const raw = `\`\`\`markdown\n# 🚨見出し\n\n${GOOD.body}\n\n## 参考文献\n\n- https://other.example/\n\`\`\``;
    assert.deepEqual(tidy({ title: '# 🚨 見出し', body: raw }), { title: '見出し', body: GOOD.body });
});

test('参考文献には、元のURLだけが載る', () => {
    assert.ok(contentOf(GOOD.body, URL_).endsWith(`## 参考文献\n\n- ${URL_}`));
});

test('記事の部屋の線引きが sync-discord.mjs とずれていない', async () => {
    const src = await readFile(new URL('../sync-discord.mjs', import.meta.url), 'utf8');
    assert.ok(src.includes(`const PRIVATE_CATEGORIES = [${PRIVATE_CATEGORIES.join(', ')}];`));
    assert.ok(src.includes(`const NON_ARTICLE_CATEGORIES = [${NON_ARTICLE_CATEGORIES.join(', ')}];`));
});

test('運営・コミュニティの部屋や、フォーラムでない部屋には投稿しない', () => {
    const rooms = articleRooms([
        { id: '1', type: 4, name: '====== Google ======' }, { id: '2', type: 4, name: '運営' }, { id: '3', type: 4, name: 'コミュニティ' },
        { id: '10', type: 15, name: '✨｜gemini', parent_id: '1' }, { id: '11', type: 0, name: 'google-chat', parent_id: '1' },
        { id: '12', type: 15, name: '会議', parent_id: '2' }, { id: '13', type: 15, name: 'ご意見', parent_id: '3' },
    ]);
    assert.deepEqual(rooms.map(r => [r.id, r.name, r.category]), [['10', 'gemini', 'Google']]);
    assert.equal(clean('💻｜cursor'), 'cursor');
    assert.ok(isDraftRoom({ type: 0, name: '📝｜記事-下書き' }));
    assert.ok(!isDraftRoom({ type: 0, name: 'x-下書き' }));
});

const R = ['google', 'gemini', 'その他'].map((name, i) => ({ id: String(100 + i), name }));

test('モデルと過去の順位が割れたら、決めずに番号で選ばせる', () => {
    const agree = decideRooms(['gemini'], [{ name: 'gemini', score: 1.6 }, { name: 'google', score: 0.9 }], R);
    assert.deepEqual([agree.rooms.map(r => r.name), agree.sure], [['gemini', 'google'], true]);
    const close = decideRooms(['gemini'], [{ name: 'gemini', score: 1.1 }, { name: 'google', score: 1.0 }], R);
    assert.equal(close.sure, false);
    const split = decideRooms(['gemini'], [{ name: 'google', score: 2 }], R);
    assert.deepEqual([split.rooms.map(r => r.name), split.sure], [['gemini', 'google'], false]);
    assert.deepEqual(decideRooms(['実在しない部屋'], [], R), { rooms: [], sure: false });
});

test('操作盤は、出した内容をそのまま読み戻せる', () => {
    for (const sure of [true, false]) {
        const embed = draftPanel({ name: '🚨題', url: URL_, rooms: R, sure, watchId: '77', length: 1500 });
        const p = readPanel({ id: '5', author: { id: 'bot' }, embeds: [embed], timestamp: '2026-12-25T00:00:00Z', message_reference: { message_id: '4' } }, 'bot');
        assert.deepEqual([p.kind, p.watchId, p.bodyId, p.name], ['draft', '77', '4', '🚨題']);
        assert.equal(chosenRoom(p, new Set(['✅'])), sure ? '100' : null, '迷っているときの ✅ では投稿しない');
        assert.equal(chosenRoom(p, new Set(['2️⃣'])), '101');
        assert.equal(chosenRoom(p, new Set(['✅', '3️⃣'])), '102', '番号が ✅ より優先');
        assert.equal(chosenRoom(p, new Set(['2️⃣', '3️⃣'])), null, '番号が2つなら決めない');
        assert.equal(chosenRoom(p, new Set(), '999'), '999');
        assert.equal(readPanel({ author: { id: '他人' }, embeds: [embed] }, 'bot'), null, 'Bot 以外が真似た操作盤は無視');
    }
    assert.equal(roomInReply(' <#123> '), '123');
    assert.equal(roomInReply('<#123> がいい？'), null);
});

test('部屋の順位は、同じサイトの実績と似た題名から決まる', () => {
    const posts = [
        { title: 'Google「Gemini 5」発表', channel: 'gemini', source_url: 'https://blog.google/a' },
        { title: 'Google「Gemini 5 Flash」発表', channel: 'gemini', source_url: 'https://blog.google/b' },
        { title: 'Google、データセンターに投資', channel: 'google', source_url: 'https://blog.google/c' },
    ];
    const top = title => rankRooms({ url: 'https://blog.google/x', title }, posts, ['google', 'gemini', 'その他'])[0].name;
    assert.equal(top('Google「Gemini 6」発表'), 'gemini');
});

/* ── Claude Code の出力 ── */

const line = o => JSON.stringify(o);
const log = ({ url = URL_, isError = false, text = '本文の要約', result }) => [
    line({ type: 'system', subtype: 'init' }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'WebFetch', input: { url } }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: isError, content: text }] } }),
    line({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, ...result }),
].join('\n');
const answer = { status: 'ok', ...GOOD, rooms: ['gemini'] };

test('ページを読めていないのに書いた記事は採らない', () => {
    const structured_output = answer;
    assert.deepEqual(readRun(log({ result: { structured_output } }), URL_).answer, answer);
    assert.equal(readRun(log({ isError: true, result: { structured_output } }), URL_).reason, 'unreadable');
    assert.equal(readRun(log({ url: 'https://example.com/other', result: { structured_output } }), URL_).reason, 'unreadable');
    assert.equal(readRun(log({ text: 'REDIRECT DETECTED: ...', result: { structured_output } }), URL_).reason, 'unreadable');
    assert.equal(readRun(log({ result: { structured_output: { ...answer, status: 'unreadable' } } }), URL_).reason, 'unreadable');
});

test('枠切れ・サインインの失敗・途中で止まったことを見分ける', () => {
    const fail = result => readRun(line({ type: 'result', subtype: 'success', is_error: true, result }), URL_).reason;
    assert.equal(fail("You've hit your session limit"), 'limit');
    assert.equal(fail('Authentication error'), 'auth');
    assert.equal(fail('something else'), 'error');
    assert.equal(readRun('', URL_).reason, 'error');
});

test('保管庫へ移した部屋は、投稿先の候補から外れる', () => {
    const rooms = articleRooms([
        { id: '1', type: 4, name: '====== 📦 保管庫 ======' }, { id: '2', type: 4, name: 'Google' },
        { id: '10', type: 15, name: 'jules', parent_id: '1' }, { id: '11', type: 15, name: 'antigravity', parent_id: '2' },
    ]);
    assert.deepEqual(rooms.map(r => r.name), ['antigravity']);
});

test('部屋をしまったり改名したりしても、過去の記事の入れ先を覚えている', () => {
    const posts = [1, 2, 3].map(i => ({ title: `Cursor、新機能${i}を公開`, channel: 'cursor', source_url: `https://cursor.com/blog/${i}` }));
    const item = { url: 'https://cursor.com/blog/9', title: 'Cursor、エージェント画面を刷新' };
    const names = to => ['grok', 'その他', to];
    assert.equal(rankRooms(item, posts, names('cursor'))[0].name, 'cursor', '改名するまでは今までと同じ');
    assert.equal(rankRooms(item, posts, names('grok-build'))[0].name, 'grok-build');
    assert.equal(withRoomsNow(posts, names('cursor'))[0], posts[0]);
    assert.equal(posts[0].channel, 'cursor', '元の記事は書き換えない');
    // 行き先の無い部屋名（下の一覧に無いもの）を MOVED に書いていないか
    const kept = ['qwen', 'google-labs', 'antigravity', 'google-ai-studio', 'grok-build', 'その他'];
    for (const to of Object.values(MOVED)) assert.ok(kept.includes(to), to);
});
