/**
 * AFNJP ─ Arena のランキングを読み、arena-ai の部屋に載せる
 *
 * 使うデータ:
 *   Arena（旧 LMArena）が Hugging Face で配っている公式のデータセットだけ（CC BY 4.0）。
 *   arena.ai のサイトそのものは規約で自動取得を禁じているので、読みに行かない。
 *
 * 載せ方:
 *   ランキングごとに常設の投稿を1本ずつ置き、その本文をいつも最新の10位までにする。
 *   お知らせは、その投稿への返信で足す。毎回新しい投稿を立てると、
 *   サイトの記事・プッシュ通知・X の下書きにまで流れてしまうため。
 *   （常設の投稿そのものは sync-discord.mjs が isRankingThread で取り除く）
 *
 * お知らせを出すのは2つだけ:
 *   - 1位のモデルが入れ替わった
 *   - 10位以内に、これまで入っていなかったモデルが入った
 *   点数の上下や、10位と11位の入れ替わりでは出さない。
 *
 * 文面は埋め込みではなく、ふつうの本文で出す。フォーラムの一覧に出るのは本文の書き出しだけで、
 * 埋め込みしか無いと「タップして添付ファイルを表示」になるため。1行目に1位を置くのも同じ理由。
 *
 * 状態の置き場所:
 *   リポジトリにも KV にも書かない。「どの公開日まで載せたか」は常設の投稿の最後の行に書いてあり、
 *   前回との比較は、データセットの full（過去の全公開ぶん）から取り直す。
 *
 * 文はすべてコードが型に沿って組み立てる。生成AIは使わない（数字の取り違えを起こさないため）。
 */

import { clean } from './article.mjs';

const API = 'https://datasets-server.huggingface.co/filter?dataset=lmarena-ai%2Fleaderboard-dataset';
const DATASET = 'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset';
const LICENSE = 'https://creativecommons.org/licenses/by/4.0/deed.ja';
const UA = 'Mozilla/5.0 (compatible; AFNJP-arena-watch/1.0; +https://rei0623.github.io/AFNJP/)';

/** 常設の投稿の目印。sync-discord.mjs もこれで見分けるので、変えるときは既存の投稿名も直すこと */
export const MARK = '📊 Arena ';
/** 何位までを載せるか */
export const TOP = 10;
/** 前回より前をどこまで遡って「これまで入っていなかった」と言うか */
const LOOKBACK_DAYS = 120;
/** 1回の更新でこれより多くの新顔が出たら、モデル名の書き方が変わったと見てお知らせを出さない */
const MAX_NEW = 4;

/**
 * 載せるランキング。上から順に立てる。
 *   text は _style_control を使う。arena.ai の画面に既定で出ているのがこちらのため。
 *   agent はデータの score が画面の指数と別物なので、順位だけを載せる（score: false）。
 */
export const BOARDS = [
    { config: 'text_style_control', name: '文章' },
    { config: 'webdev', name: 'コード' },
    { config: 'agent', name: 'エージェント', score: false },
    { config: 'text_to_image', name: '画像生成' },
    { config: 'text_to_video', name: '動画生成' },
];

export const threadNameOf = board => `${MARK}${board.name}ランキング`;
export const isRankingThread = (name = '') => name.startsWith(MARK);

/* ═══════════ データの取得 ═══════════ */

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * 1ページ読む。初めて読む分割は、索引の準備が終わるまで 503 が返る（実測）。
 * 少し待てば通るので、待ち時間を延ばしながら数回だけ試す。
 */
async function page(query, { fetchImpl, waits }) {
    for (let i = 0; ; i++) {
        let problem;
        try {
            const res = await fetchImpl(`${API}${query}`, {
                headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(40000),
            });
            if (res.ok) return await res.json();
            problem = `HTTP ${res.status}`;
            if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(problem), { fatal: true });
        } catch (e) {
            if (e.fatal) throw e;
            problem ??= e.message;
        }
        if (i >= waits.length) throw new Error(problem);
        await sleep(waits[i]);
    }
}

/** 必要な列だけにそろえる。形が変わっていたら、間違った数字を載せずに止まる */
function rowOf(raw) {
    const r = {
        name: String(raw.model_name ?? '').trim(),
        org: String(raw.organization ?? '').trim(),
        rank: Number(raw.rank),
        date: String(raw.leaderboard_publish_date ?? ''),
        rating: raw.rating == null ? null : Number(raw.rating),
        low: Number(raw.rating_lower ?? raw.score_ci_lower),
        high: Number(raw.rating_upper ?? raw.score_ci_upper),
        votes: raw.vote_count == null ? null : Number(raw.vote_count),
    };
    if (!r.name || !(r.rank >= 1) || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) {
        throw new Error('データの形が変わっています');
    }
    return r;
}

export function createSource({ fetchImpl = fetch, waits = [5000, 15000, 30000] } = {}) {
    const io = { fetchImpl, waits };
    const q = (config, split, where, order, offset) =>
        `&config=${config}&split=${split}&where=${encodeURIComponent(where)}`
        + `&orderby=${encodeURIComponent(order)}&offset=${offset}&length=100`;
    return {
        /** いちばん新しい公開ぶんの上位 */
        async latest(board) {
            const j = await page(q(board.config, 'latest', `"category"='overall' AND "rank"<=${TOP}`, '"rank"', 0), io);
            const rows = (j.rows || []).map(x => rowOf(x.row));
            if (rows.length < 3) throw new Error(`上位が ${rows.length} 件しか取れません`);
            if (new Set(rows.map(r => r.date)).size !== 1) throw new Error('公開日がそろっていません');
            return byRank(rows);
        },
        /** last 以前の、上位に入っていた記録（公開日ごと） */
        async past(board, last) {
            const from = new Date(Date.parse(last) - LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10);
            const where = `"category"='overall' AND "rank"<=${TOP}`
                + ` AND "leaderboard_publish_date">='${from}' AND "leaderboard_publish_date"<='${last}'`;
            const rows = [];
            for (let offset = 0; offset < 3000; offset += 100) {
                const j = await page(q(board.config, 'full', where, '"leaderboard_publish_date"', offset), io);
                rows.push(...(j.rows || []).map(x => rowOf(x.row)));
                if (!j.rows?.length || rows.length >= j.num_rows_total) break;
            }
            if (!rows.length) throw new Error(`${last} 以前の記録が取れません`);
            return rows;
        },
    };
}

const byRank = rows => [...rows].sort((a, b) => a.rank - b.rank || (b.rating ?? 0) - (a.rating ?? 0));

/* ═══════════ 何が変わったか ═══════════ */

/**
 * 同じモデルかを比べるための形。
 * 末尾の (Max) や (High) は同じモデルの設定違いなので落とす。
 * 2026年10月に「gemini-4-argon-high」から「Gemini 4 Argon (High)」へ書き方が変わったので、記号と大文字も無視する。
 */
export const modelKey = name => String(name).replace(/\s*\([^()]*\)\s*$/, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function changesOf(latest, past) {
    const lastDate = past.reduce((d, r) => (r.date > d ? r.date : d), '');
    const before = byRank(past.filter(r => r.date === lastDate))[0];
    const seen = new Set(past.map(r => modelKey(r.name)));
    const fresh = [];
    for (const r of latest) {
        const k = modelKey(r.name);
        if (seen.has(k)) continue;
        seen.add(k); // 同じモデルの設定違いが並んでいたら、上の1つだけを数える
        fresh.push(r);
    }
    if (fresh.length > MAX_NEW) return { renamed: true, top: null, fresh: [] };
    const top = modelKey(latest[0].name) === modelKey(before.name) ? null : { now: latest[0], before };
    return { renamed: false, top, fresh };
}

/* ═══════════ 文面 ═══════════ */

/** データの文字列が Discord の飾りやメンション、リンクにならないようにする */
const plain = s => String(s).replace(/[\u0000-\u001f]/g, ' ').slice(0, 60).replaceAll('://', ': //')
    .replace(/([\\*_`~|\[\]<>@#])/g, '\\$1');

const num = n => Math.round(n).toLocaleString('en-US');
const MEDAL = { 1: '🥇', 2: '🥈', 3: '🥉' };

/** スマホで1行に収まるよう、モデル名と点数だけにする */
function lineOf(r, board) {
    const name = r.rank === 1 ? `**${plain(r.name)}**` : plain(r.name);
    const score = board.score === false || r.rating === null ? '' : `　${num(r.rating)}点`;
    return `${MEDAL[r.rank] ?? `${r.rank}位`} ${name}${score}`;
}

// リンクは <> で囲む。囲まないと、本文の下に大きなプレビューが出る
const creditOf = date => `-# 公開日 ${date}｜出典: [Arena](<${DATASET}>)（[CC BY 4.0](<${LICENSE}>)）から上位を抜粋`;

/** 常設の投稿の本文 */
export const boardText = (board, latest) => [
    ...latest.map(r => lineOf(r, board)),
    '',
    '-# 利用者の投票や利用記録による順位です。1位の交代や新しいモデルの上位入りは、返信でお知らせします。',
    creditOf(latest[0].date),
].join('\n');

/** お知らせ。出すものが無ければ null */
export function newsText(board, latest, { top, fresh }) {
    if (!top && !fresh.length) return null;
    const lines = [];
    if (top) lines.push(`🥇 **${board.name}の1位が ${plain(top.now.name)} に変わりました**`, `前回の1位は ${plain(top.before.name)} です。`);
    for (const r of fresh) if (r !== top?.now) lines.push(`🆕 **${plain(r.name)}** が${board.name}の${r.rank}位に入りました`);
    const [a, b] = latest;
    // 点数の幅が重なっているうちは、順位が入れ替わりうる
    if (top && b && a.low <= b.high) lines.push('1位と2位の差は、まだ誤差の範囲です。');
    return [...lines, '', '**いまの上位3つ**', ...latest.slice(0, 3).map(r => lineOf(r, board)), '', creditOf(latest[0].date)].join('\n');
}

/** その投稿がどの公開日のものか。2026-12-27 までの投稿は埋め込みで、フッターに書いてある */
export const dateIn = message =>
    (message?.content || message?.embeds?.[0]?.footer?.text || '').match(/公開日 (\d{4}-\d{2}-\d{2})(?![\s\S]*公開日 )/)?.[1] ?? null;

/* ═══════════ Discord 側 ═══════════ */

const FORUM = 15;
const NO_PING = { allowed_mentions: { parse: [] } };

/** 載せる部屋。名前で探すので、IDを設定に書かなくてよい */
export function arenaRoomOf(channels) {
    const found = channels.filter(c => c.type === FORUM && /^arena/i.test(clean(c.name)));
    if (found.length !== 1) throw new Error(`「arena」で始まる名前のフォーラムが ${found.length} 個あります。1つにしてください`);
    return found[0];
}

/** すでに立っている常設の投稿を、しまわれた（アーカイブ済みの）ものも含めて探す */
async function openThreads(d, { guildId, room, botId }) {
    const active = (await d.get(`/guilds/${guildId}/threads/active`)).threads || [];
    const out = active.filter(t => t.parent_id === room.id);
    let before = '';
    for (let i = 0; i < 10; i++) {
        const got = await d.get(`/channels/${room.id}/threads/archived/public?limit=100${before}`);
        out.push(...(got.threads || []));
        if (!got.has_more || !got.threads?.length) break;
        before = `&before=${encodeURIComponent(got.threads.at(-1).thread_metadata.archive_timestamp)}`;
    }
    return out.filter(t => t.owner_id === botId && isRankingThread(t.name));
}

/**
 * 全ランキングを1周する。1つが取れなくても、ほかは続ける。
 * 返り値は { posted, news, updated, failed }。
 */
export async function run(d, source, { guildId, log = console.log }) {
    const me = await d.get('/users/@me');
    const room = arenaRoomOf(await d.get(`/guilds/${guildId}/channels`));
    const threads = await openThreads(d, { guildId, room, botId: me.id });
    const sum = { posted: 0, news: 0, updated: 0, failed: 0 };

    for (const board of BOARDS) {
        let latest, past = null, starter = null;
        const thread = threads.find(t => t.name === threadNameOf(board));
        try {
            latest = await source.latest(board);
            if (thread) {
                starter = await d.get(`/channels/${thread.id}/messages/${thread.id}`);
                const last = dateIn(starter);
                if (!last) throw new Error('常設の投稿から公開日を読み取れません');
                // 本文が空なら、埋め込みで出していたころの投稿。同じ公開日でも本文に書き換える
                if (last > latest[0].date || (last === latest[0].date && starter.content)) {
                    log(`  変化なし ${board.name}（${last}）`);
                    continue;
                }
                if (last < latest[0].date) past = await source.past(board, last);
            }
        } catch (e) {
            // 何も書かずに次へ。公開日を進めていないので、次の実行でやり直せる
            sum.failed++;
            log(`::warning::${board.name}: ${e.message}。次の実行でやり直します`);
            continue;
        }

        if (!thread) {
            // 初めての実行。いまの順位を置くだけで、過去の更新は1件も知らせない
            await d.send('POST', `/channels/${room.id}/threads`, {
                name: threadNameOf(board),
                message: { content: boardText(board, latest), ...NO_PING },
            });
            sum.posted++;
            log(`  ✓ 常設の投稿を作成 ${board.name}（${latest[0].date}）`);
            continue;
        }

        const change = past ? changesOf(latest, past) : { renamed: false, top: null, fresh: [] };
        if (change.renamed) log(`::warning::${board.name}: 新顔が多すぎるため、名前の書き方が変わったと見てお知らせは出しません`);
        const news = change.renamed ? null : newsText(board, latest, change);
        if (thread.thread_metadata?.archived) await d.send('PATCH', `/channels/${thread.id}`, { archived: false });
        if (news) {
            // 前回、返信のあとで止まっていたら同じ公開日の返信がある。二重に出さない
            const recent = await d.get(`/channels/${thread.id}/messages?limit=50`);
            if (recent.some(m => m.id !== thread.id && m.author?.id === me.id && dateIn(m) === latest[0].date)) {
                log(`  … ${board.name}: ${latest[0].date} のお知らせは投稿ずみです`);
            } else {
                await d.send('POST', `/channels/${thread.id}/messages`, { content: news, ...NO_PING });
                sum.news++;
                log(`  ✓ お知らせ ${board.name}: ${news.split('\n')[0]}`);
            }
        }
        // 公開日が進むのはここだけ。返信に失敗したら進まないので、取りこぼさない
        await d.send('PATCH', `/channels/${thread.id}/messages/${thread.id}`, {
            content: boardText(board, latest), embeds: [], ...NO_PING,
        });
        sum.updated++;
        log(`  ✓ 順位表を更新 ${board.name}（${latest[0].date}）`);
    }
    return sum;
}
