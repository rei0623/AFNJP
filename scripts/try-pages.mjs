// 試すためだけのもの（main には入れない）。Discord には触らない
const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const get = (u, a = '*/*') => fetch(u, { headers: { 'User-Agent': UA, Accept: a }, signal: AbortSignal.timeout(20000) });
for (const u of ['https://www.perplexity.ai/sitemap.xml', 'https://www.perplexity.ai/marketing/sitemap/sanity.xml', 'https://www.perplexity.ai/hub/blog', 'https://www.perplexity.ai/changelog', 'https://docs.perplexity.ai/sitemap.xml', 'https://docs.perplexity.ai/changelog/rss.xml', 'https://docs.perplexity.ai/docs/resources/changelog/rss.xml', 'https://research.perplexity.ai/sitemap.xml', 'https://qwen.ai/api/v2/article/retrieval?type=qwen_ai&language=en-US', 'https://qwen.ai/api/page_config?code=research.research-list&language=en']) {
    try {
        const r = await get(u), t = await r.text();
        console.log('GET', r.status, r.headers.get('content-type'), r.headers.get('cf-mitigated'), r.url, t.length);
        console.log('   ', JSON.stringify(t.slice(0, u.includes('qwen.ai') ? 1800 : 500)));
        if (u.includes('qwen.ai')) { const j = JSON.parse(t); const l = j.data?.articles ?? j.data?.list ?? j.data ?? j; console.log('    KEYS', Object.keys(j), Array.isArray(l) ? l.length : Object.keys(l)); }
    } catch (e) { console.log('GET', u, e.message); }
}
process.exit(0);
