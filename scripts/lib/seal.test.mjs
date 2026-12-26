import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { seal, sealingKey, unseal } from './seal.mjs';

const SECRET = 'テスト用の合言葉', RUN = '12345';
const TEXT = JSON.stringify([{ title: 'まだ公開していない見出し', body: '下書きの本文\n2行目 🚨' }]);

test('封をしたものは、同じ実行の鍵でだけ開く', () => {
    const sealed = seal(TEXT, sealingKey(SECRET, RUN));
    assert.equal(unseal(sealed, SECRET, RUN), TEXT);
    assert.throws(() => unseal(sealed, SECRET, '12346'), '別の実行の鍵では開かない');
    assert.throws(() => unseal(sealed, 'ほかの合言葉', RUN));
    assert.notEqual(seal(TEXT, sealingKey(SECRET, RUN)), sealed, '同じ文でも毎回違う封になる');
});

test('封の外から、本文も合言葉も読めない', () => {
    const key = sealingKey(SECRET, RUN);
    const sealed = seal(TEXT, key);
    const seen = [key, sealed].flatMap(s => s.split('.')).map(s => Buffer.from(s, 'base64').toString('utf8')).join() + key + sealed;
    for (const word of ['見出し', '本文', SECRET]) assert.ok(!seen.includes(word), word);
    assert.match(sealed, /^[A-Za-z0-9+/=.]+$/, '1行で渡せる文字だけ');
});

test('書き換えられた封は開かない', () => {
    const [a, b, c] = seal(TEXT, sealingKey(SECRET, RUN)).split('.');
    const broken = Buffer.from(c, 'base64');
    broken[0] ^= 1;
    assert.throws(() => unseal([a, b, broken.toString('base64')].join('.'), SECRET, RUN));
    for (const bad of ['', 'x', TEXT]) assert.throws(() => unseal(bad, SECRET, RUN));
});

test('封をする鍵が無ければ、そのまま出さずに止まる', () => {
    for (const bad of [undefined, '', 'こわれた鍵']) assert.throws(() => seal(TEXT, bad));
    assert.throws(() => sealingKey('', RUN));
    assert.throws(() => sealingKey(SECRET, ''));
});

test('ワークフローが、封をした値だけを工程のあいだで渡している', async () => {
    const yml = await readFile(new URL('../../.github/workflows/articles.yml', import.meta.url), 'utf8');
    const write = yml.slice(yml.indexOf('\n  write:'), yml.indexOf('\n  draft:'));
    assert.match(write, /SEAL_KEY: \$\{\{ needs\.intake\.outputs\.seal_key \}\}/);
    assert.ok(!write.includes('DISCORD_BOT_TOKEN: '), 'write に Discord のトークンを渡さない');
    assert.ok(!/upload-artifact|actions\/cache|GITHUB_STEP_SUMMARY/.test(yml), '本文が残る別の置き場所を使わない');
});
