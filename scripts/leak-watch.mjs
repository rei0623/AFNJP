#!/usr/bin/env node
/**
 * AFNJP ─ リーク情報の候補を #リークウォッチ に出す
 *
 * 仕組みと線引きは scripts/lib/leak.mjs の冒頭にある。
 *
 * 使い方:
 *   node scripts/leak-watch.mjs             本番。Web watch のあとに動く
 *   node scripts/leak-watch.mjs --dry-run   フィードの各記事を拾うか見送るかを一覧する（Discord に触らない）
 *
 * 必要な環境変数: DISCORD_BOT_TOKEN（無ければ何もせず正常終了する）
 */

import { readFile } from 'node:fs/promises';
import { createDiscord } from './lib/discord.mjs';
import { fetchFeed, looksLikeLeak, run } from './lib/leak.mjs';
import { parseConfig } from './lib/auto.mjs';

if (process.argv.includes('--dry-run')) {
    const items = await fetchFeed();
    for (const x of items) console.log(`${looksLikeLeak(x.title) ? '🗣 拾う　' : '　 見送り'} ${new Date(x.at).toISOString().slice(0, 10)} ${x.title}`);
    console.log(`\n${items.length} 件のうち ${items.filter(x => looksLikeLeak(x.title)).length} 件を拾います。`);
    process.exit(0);
}
if (!process.env.DISCORD_BOT_TOKEN) {
    console.log('… DISCORD_BOT_TOKEN が未設定のため、何もしません。');
    process.exit(0);
}
const posts = JSON.parse(await readFile(new URL('../posts-archive.json', import.meta.url), 'utf8')).posts || [];
const config = parseConfig(await readFile(new URL('../article-config.json', import.meta.url), 'utf8').catch(() => ''));
await run(createDiscord({ token: process.env.DISCORD_BOT_TOKEN }), {
    guildId: process.env.DISCORD_GUILD_ID || '1415350002255007784', posts, auto: config.since !== null,
});
