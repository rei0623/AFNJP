// 一時的な確認用。公開データが GitHub Actions から取れるかだけを見る。秘密も Discord も使わない。
const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const get = async (url, quiet) => {
    try {
        const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(40000) });
        const body = await r.text();
        if (!quiet || !r.ok) console.log(`\n## ${r.status} ${body.length}B ${url.slice(0, 220)}`);
        return r.ok ? body : (console.log(body.slice(0, 200)), null);
    } catch (e) { console.log(`\n## ERR ${url} ${e.message}`); return null; }
};
const Q = (config, split, where, order, offset = 0) => 'https://datasets-server.huggingface.co/filter?dataset=lmarena-ai%2Fleaderboard-dataset'
    + `&config=${config}&split=${split}&where=${encodeURIComponent(where)}&orderby=${encodeURIComponent(order)}&offset=${offset}&length=100`;
await Promise.all(['text_style_control', 'webdev', 'agent', 'text_to_image', 'text_to_video'].map(async c => {
    const rows = [];
    for (let off = 0; off < 1500; off += 100) {
        const b = await get(Q(c, 'full', `"category"='overall' AND "rank"<=10 AND "leaderboard_publish_date">='2026-09-15'`, '"leaderboard_publish_date"', off), true);
        if (!b) break;
        const j = JSON.parse(b); rows.push(...j.rows.map(r => r.row));
        if (rows.length >= j.num_rows_total) break;
    }
    const by = {};
    for (const r of rows) (by[r.leaderboard_publish_date] ??= []).push([r.rank, r.model_name, Math.round((r.rating ?? r.score * 1000) * 10) / 10]);
    console.log(`BACK ${c} rows ${rows.length} dates ${Object.keys(by).length}`);
    for (const d of Object.keys(by).sort()) console.log(`BT|${c}|${d}|${JSON.stringify(by[d].sort((a, b) => a[0] - b[0]))}`);
}));
const or = await get('https://openrouter.ai/api/v1/models');
for (const w of ['tinsel', 'ox-alpha', 'stealth', 'alpha']) console.log(w, (or.match(new RegExp(w, 'gi')) || []).length);
for (const u of ['https://openrouter.ai/stealth', 'https://openrouter.ai/robots.txt', 'https://openrouter.ai/api/v1/models?use_rss=true', 'https://openrouter.ai/models/stealth/ox-alpha']) {
    const b = await get(u); if (!b) continue;
    console.log('tinsel', (b.match(/tinsel/gi) || []).length, 'ox-alpha', (b.match(/ox-alpha/gi) || []).length);
    if (/robots/.test(u)) console.log(b.slice(0, 1500));
    if (/stealth$/.test(u)) console.log([...new Set([...b.matchAll(/href="([^"]*stealth[^"]*|[^"]*alpha[^"]*)"/g)].map(m => m[1]))].slice(0, 30).join('\n'));
}
