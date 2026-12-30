// 試すためだけのもの（main には入れない）。偽の書き手で write-article.mjs を動かし、本文が渡っているかを数字だけで見る。
// Claude も Discord も使わず、秘密も受け取らない
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { sealingKey } from './lib/seal.mjs';
const dir = process.env.RUNNER_TEMP, bin = `${dir}/fake-claude`, seen = `${dir}/seen.jsonl`;
writeFileSync(seen, '');
writeFileSync(bin, `#!${process.execPath}
const fs = require('fs'), q = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify(q) + '\\n');
const a = '仮の本文です。'.repeat(60);
console.log(JSON.stringify({ type: 'result', is_error: false, num_turns: 1, structured_output: { status: 'ok', title: '仮の題', body: '仮の要約。\\n\\n## 詳細\\n\\n' + a + '\\n\\n## 今後の展望\\n\\n' + a, rooms: ['qwen'] } }));
`);
chmodSync(bin, 0o755);
const r = spawnSync(process.execPath, ['scripts/write-article.mjs'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, CLAUDE_BIN: bin, ITEMS: process.env.ITEMS, PAGES: process.env.PAGES, ROOMS: '[{"name":"qwen","category":"Alibaba"}]', RECENT: '[]', SEAL_KEY: sealingKey(String(Math.random()), '1') } });
console.log(r.stdout, r.stderr);
const pages = JSON.parse(readFileSync(process.env.PAGES, 'utf8'));
readFileSync(seen, 'utf8').trim().split('\n').map(l => JSON.parse(l)).forEach((q, i) => {
    const url = q.match(/URL: (.*)/)[1], p = pages.find(x => x.url === url);
    console.log(`TRY ${i + 1} ${new URL(url).hostname}: 指示 ${q.length}字 / 取り出した本文 ${p?.text.length ?? 0}字 / 全文が渡っている ${Boolean(p) && q.includes(p.text)}`);
});
