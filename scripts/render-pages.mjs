#!/usr/bin/env node
/**
 * AFNJP ─ 記事を書く前に、開いたあとに中身が出るページをブラウザで読んでおく
 *
 * 書く工程（write-article.mjs）の直前に、秘密を何も渡さない工程として動かす。Claude は使わない。
 * 読めたものを PAGES のファイルに書き、write-article.mjs がそれを材料として渡す。
 * ここが失敗しても、今までどおり WebFetch だけで書く。
 *
 * 必要な環境変数:
 *   ITEMS … 前の工程の出力（JSON）
 *   PAGES … 書き出す先のファイル
 *
 * 実行記録には、サイトの名前と文字の数だけを出す。
 */

import { writeFile } from 'node:fs/promises';
import { hostOf } from './lib/article.mjs';
import { openBrowser, readPage } from './lib/browser.mjs';
import { isBlocked, robotsAllow, sameSite, tidyText, visibleLength, giveFirst, PAGE_MIN } from './lib/page-text.mjs';

const UA = 'Mozilla/5.0 (compatible; AFNJP-article/1.0; +https://rei0623.github.io/AFNJP/)';
const get = url => fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,*/*;q=0.5' }, signal: AbortSignal.timeout(15000) });

/** 開いてよいページか。断られているなら理由を返す */
async function check(url) {
    const robots = await get(new URL('/robots.txt', url).href).then(r => r.ok && !/html/.test(r.headers.get('content-type') || '') ? r.text() : '', () => null);
    if (robots === null) return { stop: 'つながらない' };
    if (!robotsAllow(robots, url)) return { stop: 'robots.txt が断っている' };
    const res = await get(url).catch(() => null);
    if (!res) return { stop: 'つながらない' };
    if (!res.ok) return { stop: `断られた（${res.status}）` };
    if (!sameSite(res.url, url)) return { stop: '別のサイトへ移された' };
    if (!/html/.test(res.headers.get('content-type') || 'html')) return { stop: 'ページではない' };
    return { plain: visibleLength(await res.text()) };
}

const items = JSON.parse(process.env.ITEMS || '[]');
const urls = [...new Set(items.flatMap(i => i.refs ?? [i.url]))].slice(0, 8);
const byHand = url => items.some(i => i.link && (i.refs ?? [i.url]).includes(url));
const pages = [];
// 工程の持ち時間（4分）を使い切ると、読めたぶんまで無くなる。その前に自分でやめる
const until = Date.now() + 190e3;
let browser = null;
try {
    for (const url of urls) {
        if (Date.now() > until) { console.log(`  … ${hostOf(url)}: 時間が足りないので、ブラウザでは開きません`); continue; }
        const { stop, plain } = await check(url);
        if (stop) { console.log(`  … ${hostOf(url)}: ブラウザでは開きません（${stop}）`); continue; }
        try {
            browser ??= await openBrowser();
            let p = await readPage(browser, url), text = tidyText(p.text);
            // 同じページでも、中身が出るときと出ないときがある（hy.tencent.com で 8,660字と 13字）。少なすぎたら2回まで開き直す
            for (let n = 0; n < 2 && text.length < PAGE_MIN && p.status < 400 && !isBlocked(p.status, p.title, text) && Date.now() < until - 30e3; n++) {
                console.log(`  … ${hostOf(url)}: ${text.length}字しか出ないので、開き直します`);
                p = await readPage(browser, url); text = tidyText(p.text);
            }
            const no = isBlocked(p.status, p.title, text) ? `断られた（${p.status}）` : !sameSite(p.url, url) ? '別のサイトへ移された' : null;
            const first = !no && giveFirst(text.length, plain, byHand(url));
            if (!no && text.length >= PAGE_MIN) pages.push({ url, text, first });
            console.log(`  … ${hostOf(url)}: HTML ${plain}字 / ブラウザ ${text.length}字${no ? ` → 使わない（${no}）` : first ? ' → ブラウザの本文を渡す' : ' → WebFetch で読めなければ渡す'}`);
        } catch (e) { console.log(`  … ${hostOf(url)}: ブラウザで開けませんでした（${e.message.slice(0, 100)}）`); }
    }
} catch (e) {
    console.log(`::warning::ブラウザでの読み取りをやめました: ${e.message}`);
} finally { await browser?.close(); }
await writeFile(process.env.PAGES, JSON.stringify(pages));
console.log(`✓ ブラウザで読んだページ: ${pages.length} / ${urls.length} 件`);
process.exit(0);
