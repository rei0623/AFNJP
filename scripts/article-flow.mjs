#!/usr/bin/env node
/**
 * AFNJP ─ 一次情報ウォッチの新着を、記事にして投稿するまで
 *
 *   #一次情報ウォッチ の新着 → 記事を書く（write-article.mjs）→ 部屋のフォーラムへ投稿 → #記事下書き に投稿先を知らせる
 *     → 直すところがあれば、#記事下書き の記録に返信する
 *
 * どの新着を ✅ なしで記事にするか、投稿の前に確認を待つかは article-config.json で決める。
 * 流れと歯止めの説明は scripts/lib/flow.mjs の冒頭にある。
 *
 * 使い方:
 *   node scripts/article-flow.mjs --intake       投稿の承認を処理し、✅ が付いた新着を受け付ける
 *   node scripts/article-flow.mjs --draft        書けた記事を投稿し、#記事下書き に知らせる
 *   node scripts/article-flow.mjs --check        設定が足りているかを見る（読むだけ）
 *   node scripts/article-flow.mjs --intake --dry-run   何をするはずかを表示する（読むだけ）
 *   node scripts/article-flow.mjs --judge-rooms [N]    部屋の順位付けを過去の記事で測る（通信しない）
 *
 * 必要な環境変数:
 *   DISCORD_BOT_TOKEN   … Bot トークン。無ければ何もせず正常終了する
 *   HAS_WRITER          … 'true' のときだけ新着を受け付ける（書く側の鍵が登録ずみかの合図。鍵そのものは渡さない）
 *   WATCH_CHANNEL_ID    … 省略時は #一次情報ウォッチ
 *   ARTICLE_APPROVERS   … 任意。所有者のほかに承認できる人の Discord ユーザーID（カンマ区切り）
 *   ITEMS / RESULTS     … --draft のとき。前の工程の出力（ITEMS は JSON、RESULTS は封をしたもの）
 *   GITHUB_RUN_ID       … 封の鍵を作る材料。Actions が自動で入れる
 */

import { appendFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { createDiscord } from './lib/discord.mjs';
import { openGuild, draftRoomProblem, collect, postDrafts, publish, inspect, recentTitles } from './lib/flow.mjs';
import { applyFixes } from './lib/fix.mjs';
import { parseConfig } from './lib/auto.mjs';
import { KIND_LABEL } from './lib/kinds.mjs';
import { rankRooms } from './lib/rooms.mjs';
import { sealingKey, unseal } from './lib/seal.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const has = flag => process.argv.includes(flag);
const env = process.env;

/**
 * 1回の実行で書く記事の数。1日の本数に上限は無く、残りは次の実行（およそ5分後）に続ける。
 * 1本に数分かかるので、投稿の承認を待たせすぎないように区切っている。
 */
const PER_RUN = 2;

const posts = await readFile(resolve(ROOT, 'posts-archive.json'), 'utf8')
    .then(t => JSON.parse(t).posts || []).catch(() => []);

if (has('--judge-rooms')) {
    const n = Number(process.argv[process.argv.indexOf('--judge-rooms') + 1]) || 200;
    const sorted = [...posts].sort((a, b) => new Date(a.date) - new Date(b.date));
    const names = [...new Set(sorted.map(p => p.channel))];
    const from = Math.max(1, sorted.length - n);
    let first = 0, three = 0;
    for (let i = from; i < sorted.length; i++) {
        const got = rankRooms({ url: sorted[i].source_url, title: sorted[i].title }, sorted.slice(0, i), names).map(r => r.name);
        if (got[0] === sorted[i].channel) first++;
        if (got.slice(0, 3).includes(sorted[i].channel)) three++;
    }
    const total = sorted.length - from;
    const pct = x => `${x} / ${total}（${Math.round(x / total * 100)}%）`;
    console.log(`新しい ${total} 件を、それぞれ「その記事より前」の記事だけから当てました。`);
    console.log(`  第1候補が正解: ${pct(first)}\n  候補3つに正解: ${pct(three)}`);
    console.log('モデルの判断は入っていません。過去の記事だけから出した順位の当たりです。');
    process.exit(0);
}

if (!env.DISCORD_BOT_TOKEN) {
    console.log('… DISCORD_BOT_TOKEN が未設定のため、何もしません。');
    process.exit(0);
}

const d = createDiscord({ token: env.DISCORD_BOT_TOKEN, dryRun: has('--dry-run') || has('--check') });
const g = await openGuild(d, {
    guildId: env.DISCORD_GUILD_ID || '1415350002255007784',
    watchChannelId: env.WATCH_CHANNEL_ID || '1543192400237699112',
    approvers: (env.ARTICLE_APPROVERS || '').split(',').map(s => s.trim()).filter(s => /^\d+$/.test(s)),
});

// 自動で書くか、✅ を待つか。読めなければ「✅ を待つ」になる
const config = parseConfig(await readFile(resolve(ROOT, 'article-config.json'), 'utf8').catch(() => ''));

if (has('--check')) {
    const list = await inspect(d, g, { hasWriter: env.HAS_WRITER === 'true' });
    const text = list.length
        ? `足りない設定が ${list.length} 件あります。\n\n${list.map(x => `- ${x}`).join('\n')}`
        : '準備完了です。#一次情報ウォッチ の新着に ✅ を付けると動きます。';
    console.log(text);
    console.log(config.since === null ? 'いまの形: ✅ を付けた新着だけを記事にします。'
        : `いまの形: ${config.kinds.map(k => KIND_LABEL[k]).join('・')} を自動で記事にします（${new Date(config.since).toISOString()} より後の新着）。`);
    console.log(config.confirm ? '投稿の前に、#記事下書き で ✅ を待ちます。' : '投稿の前の確認はありません。');
    console.log(config.links === null ? '#記事下書き に貼られたリンクは記事にしません。' : `#記事下書き に貼られたリンクを記事にします（${new Date(config.links).toISOString()} より後のメッセージ）。`);
    if (config.review) console.log('投稿の前に、別の回で出典と照らします。');
    if (g.draftRoom) {
        // 片づけの下調べ。数えるだけで、中身は出さない
        const { history } = await import('./lib/flow.mjs');
        const { readPanel } = await import('./lib/article.mjs');
        const all = await history(d, g.draftRoom.id, 50);
        const kinds = {}, ids = new Set();
        for (const m of all) { const p = readPanel(m, g.botId); if (p?.bodyId && ['draft', 'posted', 'dropped'].includes(p.kind)) { const b = all.find(x => x.id === p.bodyId); const k = `${p.kind}/${b ? (b.author?.id === g.botId ? 'Botの本文あり' : 'Bot以外') : '本文なし'}`; kinds[k] = (kinds[k] || 0) + 1; if (b) ids.add(b.id); } }
        const loose = all.filter(m => m.author?.id === g.botId && /\n## 参考文献\n/.test(m.content) && !ids.has(m.id)).length;
        console.log(`下調べ: 部屋のメッセージ ${all.length} 件 / ${JSON.stringify(kinds)} / 操作盤の無い本文 ${loose} 件`);
    }
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `## 記事の自動化の設定\n\n${text}\n`);
    process.exit(0);
}

// 導入の途中（部屋がまだ無いなど）は、5分ごとに失敗の通知を出さず静かに終わる
const problem = draftRoomProblem(g);
if (problem) {
    console.log(`… ${problem}。何もしません。`);
    process.exit(0);
}

if (has('--clear-copies')) {
    const { clearCopies } = await import('./lib/clear-copies.mjs');
    await clearCopies(d, g, { expect: 5 });
    process.exit(0);
}

if (has('--draft')) {
    let results = [];
    try {
        results = JSON.parse(unseal(env.RESULTS, env.DISCORD_BOT_TOKEN, env.GITHUB_RUN_ID));
    } catch {
        // 書く側が落ちたか、封を開けられなかった。どちらも「書けなかった」として出し、🔁 でやり直せるようにする
        console.log('… 書く側の結果を受け取れませんでした。');
    }
    await postDrafts(d, g, { items: JSON.parse(env.ITEMS || '[]'), results, posts, config });
}

if (has('--intake')) {
    await publish(d, g, {});
    await applyFixes(d, g).catch(e => console.log(`::warning::投稿を直す処理が止まりました: ${e.message}`));
    let items = [];
    if (env.HAS_WRITER === 'true') {
        try {
            items = await collect(d, g, { perRun: PER_RUN, config, posts });
        } catch (e) {
            // リアクションを付けられないときなど。書き始めずに終える
            console.log(`::warning::新着を受け付けられませんでした: ${e.message}`);
        }
    } else {
        console.log('… CLAUDE_CODE_OAUTH_TOKEN が未登録のため、記事は書きません。');
    }
    if (env.GITHUB_OUTPUT && !d.dryRun) {
        // 書く側に渡すのは、URLと見出しと部屋の名前だけ
        const rooms = g.rooms.map(r => ({ name: r.name, category: r.category }));
        // 重複の判定に使う見出し。公開の部屋に出ている投稿の名前なので、そのまま渡してよい
        const recent = items.some(i => i.auto || i.link) ? await recentTitles(d, g) : [];
        await appendFile(env.GITHUB_OUTPUT,
            `count=${items.length}\nitems=${JSON.stringify(items)}\nrooms=${JSON.stringify(rooms)}\nrecent=${JSON.stringify(recent)}\n`
            + `seal_key=${sealingKey(env.DISCORD_BOT_TOKEN, env.GITHUB_RUN_ID)}\n`);
    }
}

if (d.dryRun) {
    console.log(`\n（--dry-run なので Discord には何も書いていません。するはずだったこと ${d.planned.length} 件）`);
    for (const p of d.planned) console.log(`  ${p.method} ${decodeURIComponent(p.path)}`);
}
