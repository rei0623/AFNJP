#!/usr/bin/env node
/**
 * AFNJP ─ Arena のランキングの更新を arena-ai の部屋に載せる
 *
 * 仕組みと、お知らせを出す条件は scripts/lib/arena.mjs の冒頭にある。
 *
 * 使い方:
 *   node scripts/arena-watch.mjs                      本番。常設の投稿を更新し、変化があれば返信する
 *   node scripts/arena-watch.mjs --dry-run            データを取り、載せる内容を表示する（Discord に触らない）
 *   node scripts/arena-watch.mjs --dry-run 2026-12-01 その日までを載せた状態から動かしたら何を知らせるかも表示する
 *
 * 必要な環境変数:
 *   DISCORD_BOT_TOKEN … Bot トークン。無ければ何もせず正常終了する（--dry-run には要らない）
 *   DISCORD_GUILD_ID  … 省略時は AFNJP のギルドID
 */

import { createDiscord } from './lib/discord.mjs';
import { BOARDS, boardEmbed, changesOf, createSource, newsEmbed, run } from './lib/arena.mjs';

const at = process.argv.indexOf('--dry-run');
const source = createSource();

if (at >= 0) {
    const since = process.argv[at + 1];
    let failed = 0;
    for (const board of BOARDS) {
        try {
            const latest = await source.latest(board);
            const e = boardEmbed(board, latest);
            console.log(`\n■ ${e.title}（${e.footer.text}）\n${e.description}`);
            if (/^\d{4}-\d{2}-\d{2}$/.test(since || '')) {
                const news = newsEmbed(board, latest, changesOf(latest, await source.past(board, since)));
                console.log(news ? `\n  └ お知らせ: ${news.title}\n${news.description}` : `\n  └ ${since} からのお知らせはなし`);
            }
        } catch (e) {
            failed++;
            console.log(`\n✗ ${board.name}: ${e.message}`);
        }
    }
    console.log(`\n${BOARDS.length} ランキング中 ${BOARDS.length - failed} 件が取れました。`);
    process.exit(failed ? 1 : 0);
}

if (!process.env.DISCORD_BOT_TOKEN) {
    console.log('… DISCORD_BOT_TOKEN が未設定のため、何もしません。');
    process.exit(0);
}

const sum = await run(createDiscord({ token: process.env.DISCORD_BOT_TOKEN }), source, {
    guildId: process.env.DISCORD_GUILD_ID || '1415350002255007784',
});
console.log(`✓ Arena: 新規 ${sum.posted} / お知らせ ${sum.news} / 更新 ${sum.updated} / 失敗 ${sum.failed}`);
// 一部だけの失敗は次の実行で直るので知らせない。全部だめなときだけ失敗にして、GitHub から持ち主へメールが届くようにする
process.exit(sum.failed === BOARDS.length ? 1 : 0);
