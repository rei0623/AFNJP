// 試すためだけのもの（main には入れない）。Discord には触らない
const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const get = (u, a = '*/*') => fetch(u, { headers: { 'User-Agent': UA, Accept: a }, signal: AbortSignal.timeout(20000) });
const u0 = 'https://qwen.ai/api/v2/article/retrieval?type=qwen_ai&language=en-US';
for (const q of ['', '&page=1&page_size=5', '&pageNum=1&pageSize=5', '&limit=5', '&page=1&size=5']) {
    const t0 = Date.now(), r = await get(u0 + q), t = await r.text();
    let j = {}; try { j = JSON.parse(t); } catch { }
    const l = j.data?.articles;
    console.log('LIST', q || '(なし)', r.status, t.length, Array.isArray(l) ? l.length : 'なし', 'enc', r.headers.get('content-encoding'), Date.now() - t0, 'ms', Object.keys(j.data ?? j).join(','));
    if (!q && Array.isArray(l)) {
        console.log('    KEYS', JSON.stringify(Object.fromEntries(Object.entries(l[0]).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 80) : typeof v === 'object' ? JSON.stringify(v).slice(0, 400) : v]))).slice(0, 2500));
        for (const x of l) console.log('   ', JSON.stringify({ path: x.path, slug: x.slug, date: x.published_at ?? x.publish_time ?? x.date ?? x.created_at ?? x.create_time, title: x.title?.slice(0, 80) }));
    } else if (!Array.isArray(l)) console.log('   ', t.slice(0, 200));
}
const x = await get('https://docs.perplexity.ai/docs/resources/changelog/rss.xml').then(r => r.text());
for (const m of [...x.matchAll(/<item>[\s\S]*?<\/item>/g)].slice(0, 6)) console.log('RSS', JSON.stringify(m[0].slice(0, 900)));
console.log('RSS items', [...x.matchAll(/<item>/g)].length);
process.exit(0);
