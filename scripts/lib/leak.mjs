/**
 * AFNJP ─ リーク情報の候補を拾い、#リークウォッチ に出す
 *
 * #一次情報ウォッチ は公開済みの公式発表だけを扱う。そこには混ぜず、部屋ごと分けてある。
 * 候補は、いつもの流れ（article-flow.mjs）で記事になり、リーク情報の部屋に出る。
 * 自動で書くか、✅ を待つかは article-config.json（lib/auto.mjs）で決まる。
 *
 * 部屋は公開でも非公開でもよい。公開なら、候補の見出しとリンクは確認の前から参加者にも見えるので、
 * 1件ごとに「未確認」と書く。✅ を数えるのは、どちらでも承認できる人のものだけ（flow.mjs）。
 *
 * 拾うのは TestingCatalog の RSS だけ。未公開ページやアプリの中身を、自分では探しに行かない。
 * 同じサイトは正式発表のニュースも多いので、見出しの言い回しでリークだけに絞る。
 *
 * 状態の置き場所:
 *   リポジトリにも KV にも書かない。部屋に出した候補そのものが「もう見た」の記録になる。
 *   最初の実行は「始めました」の1通だけを出し、それより後の記事から拾う。
 */

import { clean } from './article.mjs';

const SOURCE = { name: 'TestingCatalog', feed: 'https://www.testingcatalog.com/rss/', host: 'testingcatalog.com' };
const UA = 'Mozilla/5.0 (compatible; AFNJP-web-watch/1.0; +https://rei0623.github.io/AFNJP/)';
const DAY = 24 * 3600 * 1000;
/** これより古い記事は拾わない。長く止まっていたあとに、まとめて流れるのを防ぐ */
const WINDOW = 3 * DAY;
/** 出したものを確かめるために遡るページ数の上限（1ページ100通） */
const MAX_PAGES = 20;
/** 1回の実行で出す上限。溢れたぶんは次の回に出る */
const MAX_PER_RUN = 5;

/** リーク情報の記事を入れる部屋の名前 */
export const LEAK_ROOM = 'リーク情報';

/** そのURLがリークの情報源か。書く側も下書きを出す側も、これだけで見分ける */
export function isLeakUrl(url) {
    try { return new URL(url).hostname.replace(/^www\./, '') === SOURCE.host; } catch { return false; }
}

/* ═══════════ 見出しから、リークかどうかを見る ═══════════ */

/**
 * 正式発表の前だと分かる言い回し。
 * 2026-12-26 のフィード100件（人が見てリーク系は42件）で測った結果は、拾いこぼし0・余計1。
 * 見出しの癖が変わったら node scripts/leak-watch.mjs --dry-run で測り直すこと。
 */
const EARLY = /\b(?:prepar(?:e|es|ing)|preps?|readies|readying|test(?:s|ing|ers)|develop(?:s|ing)|works? on|working on|is adding|to get|plans?|planning|may|might|could|hints?|teas(?:e|es|er|ers|ing)|spotted|unreleased|upcoming|leak(?:s|ed)?|rumou?r(?:s|ed)?|early outputs?|rout(?:es|ing)|codenamed?|mystery)\b/i;
/** 「Mistral launches … plan」のように、発表ずみだと言い切っている見出し */
const DONE = /\b(?:launch(?:es|ed)|releas(?:es|ed)|announc(?:es|ed)|introduc(?:es|ed)|unveils?|rolls out)\b/i;

export function looksLikeLeak(title = '') {
    const early = title.search(EARLY), done = title.search(DONE);
    // 両方あるときは、先に出てくるほうが主な動詞
    return early >= 0 && (done < 0 || early < done);
}

const unxml = s => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

export function parseFeed(xml) {
    const tag = (b, n) => unxml(b.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`, 'i'))?.[1] ?? '');
    return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)]
        .map(([b]) => ({ title: tag(b, 'title'), url: tag(b, 'link'), at: Date.parse(tag(b, 'pubDate')) }))
        .filter(x => x.title && isLeakUrl(x.url) && !Number.isNaN(x.at));
}

export async function fetchFeed(fetchImpl = fetch) {
    const res = await fetchImpl(SOURCE.feed, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`${SOURCE.name}: HTTP ${res.status}`);
    const items = parseFeed(await res.text());
    if (!items.length) throw new Error(`${SOURCE.name}: 0件（形式が変わった可能性）`);
    return items;
}

/* ═══════════ 確度 ═══════════ */

/** 書くモデルが選び、人が下書きで確かめる。選び方は prompts/leak.md */
export const CONFIDENCE = {
    high: '**確度 高**｜公式の記載を確認・正式発表前',
    mid: '**確度 中**｜未公開の画面で確認・正式発表前',
    low: '**確度 低**｜利用者の報告・推測・正式発表前',
};
const HEADER = /^\*\*確度 [高中低]\*\*｜[^\n]*\n+/;

/**
 * 本文の先頭に確度の行を付ける。必ずコード側で付け、書き忘れを起こさない。
 * 選べていなければ、いちばん低いものとして扱う。
 */
export const withConfidence = (body, level) =>
    `${Object.hasOwn(CONFIDENCE, level ?? '') ? CONFIDENCE[level] : CONFIDENCE.low}\n\n${body.replace(HEADER, '')}`;
export const hasConfidence = body => HEADER.test(body);
export const confidenceOf = body => body.match(HEADER)?.[0].trim() ?? null;

/* ═══════════ 部屋 ═══════════ */

/** #リークウォッチ を名前で探す。使えないときは理由を返す */
export function leakWatchRoom(channels) {
    const found = channels.filter(c => c.type === 0 && /リーク.?ウォッチ/.test(clean(c.name)));
    if (!found.length) return { room: null, problem: '「リークウォッチ」という名前のテキストチャンネルがありません' };
    if (found.length > 1) return { room: null, problem: '名前に「リークウォッチ」を含むチャンネルが2つ以上あります。1つにしてください' };
    return { room: found[0], problem: null };
}

const plain = s => s.replace(/([\\*_`~|\[\]<>])/g, '\\$1');

/** 部屋の最初の1通。記事がどう作られるかを参加者に伝えるので、やり方を変えたら文面も変わるようにしてある */
const START_TITLE = 'リークウォッチを始めました';
const startText = auto => `${SOURCE.name} の新しい記事のうち、正式発表の前とみられるものをここに出します。\n`
    + (auto ? '**まだ確認の取れていない情報です。** 新しいモデルと新機能の話は、確度を付けて自動で記事にします。'
        : '**まだ確認の取れていない情報です。** 運営が選んだものだけを、内容を確かめてから記事にします。');

export async function run(d, { guildId, posts, auto = false, feed = fetchFeed, now = Date.now(), log = console.log }) {
    const { room, problem } = leakWatchRoom(await d.get(`/guilds/${guildId}/channels`));
    if (!room) { log(`… リーク: ${problem}。何もしません。`); return 0; }

    const me = await d.get('/users/@me');
    // 公開の部屋では参加者の会話も混ざるので、通数ではなく日付で区切る。
    // Bot の投稿が1通も無いまま読み切れなかったら、始めたかどうかが分からないので何もしない
    const all = [];
    let mine = [], whole = false;
    for (let i = 0; i < MAX_PAGES; i++) {
        const before = all.length ? `&before=${all.at(-1).id}` : '';
        const page = await d.get(`/channels/${room.id}/messages?limit=100${before}`);
        all.push(...page);
        mine = all.filter(m => m.author?.id === me.id);
        whole = page.length < 100;
        if (whole || (mine.length && Date.parse(mine.at(-1).timestamp) < now - WINDOW)) break;
    }
    if (!mine.length && !whole) { log('… リーク: 会話が多く、前に出した候補まで遡れません。何もしません。'); return 0; }
    if (!mine.length) {
        await d.send('POST', `/channels/${room.id}/messages`, {
            embeds: [{
                title: START_TITLE,
                description: startText(auto),
                color: 0x9b59b6,
            }],
        });
        log('✓ リーク: 始めました。これより後の記事から拾います');
        return 0;
    }

    const start = mine.find(m => m.embeds?.[0]?.title === START_TITLE);
    if (start && start.embeds[0].description !== startText(auto)) {
        await d.send('PATCH', `/channels/${room.id}/messages/${start.id}`, { embeds: [{ title: START_TITLE, description: startText(auto), color: 0x9b59b6 }] });
        log('✓ リーク: 最初の案内を、いまのやり方に合わせました');
    }

    const started = Math.min(...mine.map(m => Date.parse(m.timestamp)));
    const seen = new Set(mine.map(m => m.embeds?.[0]?.url).filter(Boolean));
    for (const p of posts) for (const u of [p.source_url, ...(p.source_urls || [])]) if (u) seen.add(u);
    const fresh = (await feed())
        .filter(x => x.at > Math.max(started, now - WINDOW) && !seen.has(x.url) && looksLikeLeak(x.title))
        .sort((a, b) => a.at - b.at);

    for (const x of fresh.slice(0, MAX_PER_RUN)) {
        await d.send('POST', `/channels/${room.id}/messages`, {
            embeds: [{
                author: { name: SOURCE.name },
                title: plain(x.title).slice(0, 250),
                url: x.url,
                description: '🗣 **未確認**｜正式発表前の情報とみられます',
                color: 0x9b59b6,
                timestamp: new Date(x.at).toISOString(),
            }],
            allowed_mentions: { parse: [] },
        });
        log(`  ✓ 候補: ${x.url}`);
    }
    log(`✓ リーク: ${Math.min(fresh.length, MAX_PER_RUN)} 件を投稿（候補 ${fresh.length}）`);
    return Math.min(fresh.length, MAX_PER_RUN);
}
