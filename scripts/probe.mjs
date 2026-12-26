const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const get = async u => { try { const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) }); const b = await r.text(); console.log(`\n## ${r.status} ${b.length}B ${u}`); return r.ok ? b : null; } catch (e) { console.log(`\n## ERR ${u} ${e.message}`); return null; } };
for (const o of ['MiniMaxAI', 'Qwen', 'inclusionAI', 'stepfun-ai', 'XiaomiMiMo', 'ByteDance-Seed', 'baidu']) {
    const b = await get(`https://huggingface.co/api/models?author=${o}&sort=createdAt&direction=-1&limit=60`); if (!b) continue;
    const l = JSON.parse(b); console.log(o, l.length, Object.keys(l[0]).join(','));
    for (const x of l.filter(x => x.createdAt > '2026-09-15')) console.log('HF|' + [x.createdAt.slice(0, 10), x.id, x.pipeline_tag, x.likes, (x.tags || []).filter(t => /^base_model:(quantized|finetune|adapter)|gguf|mlx/.test(t)).join(' ')].join('|'));
}
for (const u of ['https://qwenlm.github.io/blog/index.xml', 'https://qwen.ai/sitemap.xml', 'https://www.kimi.ai/sitemap.xml', 'https://z.ai/sitemap.xml', 'https://api-docs.deepseek.com/sitemap.xml', 'https://www.minimax.io/sitemap.xml', 'https://sakana.ai/feed.xml', 'https://sakana.ai/sitemap.xml']) {
    const b = await get(u); if (b) console.log(b.replace(/\s+/g, ' ').slice(0, 700));
}
