/**
 * AFNJP ─ 記事を確認なしで出してよいかの線引き
 *
 * 切り替えは article-config.json の1か所。
 *   autoKinds    … ✅ が無くても記事にする発表の種類（kinds.mjs の名前）
 *   autoSince    … この時刻より後に出た新着だけを自動の対象にする。null なら自動では書かない
 *                  （入れた日に、部屋に残っている古い新着が一斉に記事になるのを防ぐ）
 *   confirmDraft … true なら、投稿の前に #記事下書き での ✅ を待つ
 *   linksSince   … この時刻より後に #記事下書き へ貼られたリンクを記事にする（lib/links.mjs）。null なら受け付けない
 *   review       … true なら、投稿の前に別の回で出典と照らす（1本あたりの利用枠がおよそ倍になる）。
 *                  2026-12-27 に、持ち主が使わないと決めた
 *
 * ファイルが無い・読めない・値がおかしいときは、必ず「自動では何もしない」側に倒す。
 *
 * 種類は2回確かめる。
 *   1. Web watch が見出しと要約から付けたラベル（［モデル公開］など。確信が無ければ付かない）
 *   2. 記事を書くモデルが、本文を読んだうえで選び直したもの（prompts/auto.md）
 * 2026-12-15〜26 の新着で見ると、1 だけでは対象65件のうち8件が使い方の解説やまとめだった。
 */

import { KIND_LABEL } from './kinds.mjs';

export const MANUAL = { kinds: [], since: null, confirm: true, review: false, links: null };

export function parseConfig(text) {
    let c;
    try { c = JSON.parse(text); } catch { return MANUAL; }
    const since = typeof c?.autoSince === 'string' ? Date.parse(c.autoSince) : NaN;
    const links = typeof c?.linksSince === 'string' ? Date.parse(c.linksSince) : NaN;
    const kinds = (Array.isArray(c?.autoKinds) ? c.autoKinds : []).filter(k => Object.hasOwn(KIND_LABEL, k) && k !== 'other');
    return {
        kinds,
        since: Number.isNaN(since) || !kinds.length ? null : since,
        confirm: c?.confirmDraft !== false,
        review: c?.review === true,
        links: Number.isNaN(links) ? null : links,
    };
}

/** 新着の見出しの頭に Web watch が付けたラベルから、種類を読み戻す。付いていなければ null */
export function kindOnTitle(title = '') {
    const label = title.match(/^(?:🔥 |🔈 |🗣 )?［([^］]+)］/u)?.[1];
    return Object.keys(KIND_LABEL).find(k => KIND_LABEL[k] === label) ?? null;
}

/** ラベルと目印を落とした、発表そのものの見出し */
export const plainTitle = (title = '') => title.replace(/^(?:🔥 |🔈 |🗣 )?(?:［[^］]+］)?/u, '').trim();

/** 同じ発表が別のブログにも出たとき（Google と Google DeepMind など）に見分けるための形 */
export const sameKey = title => plainTitle(title).split(' | ')[0].toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');

/**
 * ✅ が無くても記事にしてよい新着か。迷うものは false にして、✅ を待つ側に残す。
 * リークの候補には種類のラベルが無いので、ここでは通し、書くモデルの判断（2）に任せる。
 */
export function isAuto(message, { kinds, since }, { leak = false } = {}) {
    if (since === null || Date.parse(message.timestamp) <= since) return false;
    if (leak) return true;
    const { title = '', description = '' } = message.embeds?.[0] || {};
    if (description.startsWith('🟡')) return false;  // 記事化ずみかもしれない
    if (title.startsWith('🗣')) return false;        // 噂の可能性がある
    return kinds.includes(kindOnTitle(title));
}
