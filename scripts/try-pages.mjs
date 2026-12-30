// 試すためだけのもの（main には入れない）。hypa が毎回読めるかを、新しいブラウザ5つで見る
import { openBrowser, readPage } from './lib/browser.mjs';
await Promise.all([1, 2, 3, 4, 5].map(async n => {
    const b = await openBrowser(), t = Date.now(), seen = [];
    const p = await readPage(b, 'https://hy.tencent.com/research/hypa', { onRequest: (type, r) => { if (['Script', 'XHR', 'Fetch'].includes(type)) seen.push(`${((Date.now() - t) / 1000).toFixed(1)}s ${r.status} ${new URL(r.url).host}${new URL(r.url).pathname}`.slice(0, 110)); } });
    console.log(`TRY ${n}: ${p.text.length}字 / ${((Date.now() - t) / 1000).toFixed(0)}秒 / ${p.text.length < 400 ? JSON.stringify(p.text) + ' ' + seen.slice(-12).join(' | ') : seen.at(-1)}`);
    await b.close();
}));
process.exit(0);
