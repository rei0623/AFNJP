// 一時的な確認用。公開データが GitHub Actions から取れるかだけを見る。秘密も Discord も使わない。
const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const get = async (url) => {
    const t = Date.now();
    try {
        const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
        const body = await r.text();
        console.log(`\n## ${r.status} ${body.length}B ${Date.now() - t}ms ${url}`);
        return r.ok ? body : (console.log(body.slice(0, 200)), null);
    } catch (e) { console.log(`\n## ERR ${url} ${e.message}`); return null; }
};
const DS = 'https://datasets-server.huggingface.co/filter?dataset=lmarena-ai%2Fleaderboard-dataset&split=latest&offset=0&length=12';
for (const c of ['text', 'text_style_control', 'webdev', 'agent', 'vision', 'search', 'document', 'text_to_image', 'image_edit', 'text_to_video', 'image_to_video', 'video_edit']) {
    const b = await get(`${DS}&config=${c}&where=${encodeURIComponent(`"category"='overall'`)}&orderby=${encodeURIComponent('"rank"')}`);
    if (!b) continue;
    const j = JSON.parse(b);
    console.log('total', j.num_rows_total, 'partial', j.partial, 'cols', (j.features || []).map(f => f.name).join(','));
    for (const r of j.rows.slice(0, 12)) console.log(JSON.stringify(r.row).slice(0, 330));
}
const info = await get('https://huggingface.co/api/datasets/lmarena-ai/leaderboard-dataset');
if (info) { const j = JSON.parse(info); console.log(j.lastModified, j.cardData?.license, j.gated, j.tags?.slice(0, 5)); }
const commits = await get('https://huggingface.co/api/datasets/lmarena-ai/leaderboard-dataset/commits/main?limit=100');
if (commits) for (const c of JSON.parse(commits).slice(0, 100)) console.log(c.date, c.title);
const rss = await get('https://www.testingcatalog.com/rss/');
if (rss) {
    const items = [...rss.matchAll(/<item>[\s\S]*?<\/item>/g)].map(m => m[0]);
    console.log('items', items.length); console.log(items[0]?.slice(0, 1500));
    for (const i of items) console.log((i.match(/<pubDate>(.*?)<\/pubDate>/) || [])[1], '|', (i.match(/<title>([\s\S]*?)<\/title>/) || [])[1], '|', [...i.matchAll(/<category>([\s\S]*?)<\/category>/g)].map(m => m[1]).join(','));
}
const or = await get('https://openrouter.ai/api/v1/models');
if (or) {
    const m = JSON.parse(or).data; console.log('models', m.length, Object.keys(m[0]).join(','));
    for (const x of m.filter(x => /stealth|alpha|cloak/i.test(x.id + x.name) || /^openrouter\//.test(x.id))) console.log(new Date(x.created * 1000).toISOString(), x.id, '|', x.name, '|', (x.description || '').slice(0, 300).replace(/\n/g, ' '));
    console.log('newest'); for (const x of m.sort((a, b) => b.created - a.created).slice(0, 10)) console.log(new Date(x.created * 1000).toISOString(), x.id);
}
for (const o of ['deepseek-ai', 'moonshotai', 'zai-org', 'tencent', 'MiniMaxAI', 'Qwen']) {
    const b = await get(`https://huggingface.co/api/models?author=${o}&sort=createdAt&direction=-1&limit=60&full=true`);
    if (!b) continue;
    const l = JSON.parse(b); console.log(o, l.length, Object.keys(l[0]).join(','));
    for (const x of l.slice(0, 45)) console.log(x.createdAt?.slice(0, 16), x.id, x.pipeline_tag, x.likes, (x.tags || []).filter(t => /base_model|gguf|license|fp8|awq|gptq|mlx/.test(t)).join(' ').slice(0, 160));
}
