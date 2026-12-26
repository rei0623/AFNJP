import { readFileSync } from 'node:fs'; import { apiUrlOf, modelsOf } from './lib/hf.mjs';
for (const s of JSON.parse(readFileSync('watch-sources.json')).sources.filter(s => s.type === 'hf')) {
    const l = await (await fetch(apiUrlOf(s.author))).json(); const ok = new Set(modelsOf(l, s).map(x => x.url));
    console.log(`\n## ${s.label} ${l.length} → ${ok.size}`);
    for (const x of l.filter(x => ok.has(`https://huggingface.co/${x.id}`) && x.createdAt > '2026-08-01')) console.log('  ', x.createdAt.slice(0, 10), x.id);
}
