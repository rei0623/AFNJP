// 試すためだけのもの（main には入れない）。公開ページの文字だけを見る。Discord にも Claude にも触らない
import { openBrowser, readPage } from './lib/browser.mjs';
import { tidyText } from './lib/page-text.mjs';
const url = 'https://www.qwencloud.com/models/qwen-image-3.5?region=ap-southeast-1';
const UA = 'Mozilla/5.0 (compatible; AFNJP-article/1.0; +https://rei0623.github.io/AFNJP/)';
const html = await fetch(url, { headers: { 'User-Agent': UA } }).then(r => r.text());
const plain = html.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, '\n').replace(/\n\s*\n+/g, '\n');
console.log('HTML全体', html.length); for (const l of plain.split('\n').map(x => x.trim()).filter(Boolean)) console.log('H|' + l.slice(0, 300));
const b = await openBrowser(), p = await readPage(b, url);
for (const l of tidyText(p.text).split('\n').filter(Boolean)) console.log('B|' + l.slice(0, 400));
await b.close(); process.exit(0);
