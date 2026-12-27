/**
 * 一度きりの片づけ。#記事下書き に残っている、投稿ずみの記事の本文の写しを消す（main には入れない）。
 * 消すのは「投稿しました」の操作盤が指す Bot 自身の本文だけ。投稿が残っていることを1件ずつ確かめ、
 * 見込みの件数より多ければ何も消さない。
 */
import { readPanel } from './article.mjs';
import { history } from './flow.mjs';

export async function clearCopies(d, g, { expect, log = console.log }) {
    const room = g.draftRoom.id, all = await history(d, room, 50), hits = [];
    for (const m of all) {
        const p = readPanel(m, g.botId);
        if (p?.kind !== 'posted' || !p.bodyId || !p.threadId) continue;
        const body = all.find(x => x.id === p.bodyId);
        if (!body || body.author?.id !== g.botId || body.embeds?.some(e => e.footer) || !/\n## 参考文献\n/.test(body.content)) continue;
        const post = await d.get(`/channels/${p.threadId}/messages/${p.threadId}`).catch(() => null);
        if (!post?.content?.includes('## 参考文献')) { log(`  … 投稿が見つからないので残します: ${p.url}`); continue; }
        hits.push({ id: body.id, url: p.url });
    }
    log(`対象: ${hits.length} 件（見込み ${expect} 件）`);
    if (hits.length > expect) throw new Error('見込みより多いので、何も消しません');
    let n = 0;
    for (const h of hits) { await d.send('DELETE', `/channels/${room}/messages/${h.id}`); n++; log(`  ✓ 消した本文: ${h.url}`); }
    log(`✓ 片づけ: ${n} 件`);
    return n;
}
