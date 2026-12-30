// 試すためだけのもの（main には入れない）。Discord には触らない
const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const get = (u, a = '*/*') => fetch(u, { headers: { 'User-Agent': UA, Accept: a }, signal: AbortSignal.timeout(20000) });
const base = 'https://qwen.ai/api/';
for (const q of ['page_config?code=research.research-list&language=en', 'page_config?code=research.research-list&language=en-US', 'v2/article/retrieval?type=qwen_ai&language=en-US']) {
    const r = await get(base + q), t = await r.text(), j = JSON.parse(t), l = Array.isArray(j) ? j : j.data.articles;
    const rows = l.map(x => ({ id: x.id, path: x.path, date: x.date ?? x.published_at ?? x.publish_time ?? x.created_at ?? x.gmt_create, title: x.title, tags: x.tags }));
    console.log('LIST', q, t.length, l.length, 'etag', r.headers.get('etag'), r.headers.get('last-modified'), r.headers.get('cache-control'));
    console.log('    KEYS', JSON.stringify(Object.fromEntries(Object.entries(l.at(-1)).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 60) : v]))).slice(0, 1500));
    for (const x of rows.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 12)) console.log('   ', JSON.stringify(x));
}
const x = await get('https://docs.perplexity.ai/docs/resources/changelog/rss.xml').then(r => r.text());
for (const m of [...x.matchAll(/<item>[\s\S]*?<\/item>/g)].slice(0, 6)) console.log('RSS', JSON.stringify(m[0].slice(0, 900)));
console.log('RSS items', [...x.matchAll(/<item>/g)].length);
process.exit(0);
