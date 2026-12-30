// 試すためだけのもの（main には入れない）。Discord には触らない
import { openBrowser, readPage } from './lib/browser.mjs';
import { robotsAllow } from './lib/page-text.mjs';
const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const get = (u, a = '*/*') => fetch(u, { headers: { 'User-Agent': UA, Accept: a }, signal: AbortSignal.timeout(20000) });
for (const h of ['https://qwen.ai', 'https://www.qwencloud.com', 'https://hy.tencent.com', 'https://www.perplexity.ai']) {
    const r = await get(h + '/robots.txt').then(async r => [r.status, r.headers.get('content-type'), (await r.text()).slice(0, 500)], e => [e.message]);
    console.log('ROBOTS', h, JSON.stringify(r));
}
const b = await openBrowser();
for (const url of ['https://qwen.ai/research', 'https://qwen.ai/blog?id=qwen-image-3.5']) {
    const seen = [];
    const p = await readPage(b, url, { onRequest: (t, r) => { if (['XHR', 'Fetch'].includes(t)) seen.push(`${r.status} ${r.mimeType} ${r.url.slice(0, 220)}`); } }).catch(e => ({ error: e.message }));
    console.log('PAGE', url, p.status, p.url, p.title, (p.text || '').length, p.error || '');
    console.log(JSON.stringify((p.text || '').slice(0, 700)));
    for (const x of new Set(seen)) console.log('  XHR', x);
}
const x = await get('https://www.perplexity.ai/marketing/sitemap/sanity.xml').then(r => r.text());
const locs = [...x.matchAll(/<url>\s*<loc>(.*?)<\/loc>(?:[\s\S]*?<lastmod>(.*?)<\/lastmod>)?/g)].map(m => [m[1], m[2]]);
const hit = locs.filter(([u]) => /^\/(?:changelog|hub\/blog)\/[^/]+$/.test(new URL(u).pathname)).sort((a, b) => (b[1] || '').localeCompare(a[1] || ''));
console.log('PPLX', x.length, locs.length, hit.length); for (const h of hit.slice(0, 14)) console.log('  ', h.join(' '));
await b.close(); process.exit(0);
