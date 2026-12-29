/**
 * AFNJP ─ 投稿先の部屋を、過去の記事から推し量る
 *
 * 材料は posts-archive.json だけ（題名・見出し・出典・入った部屋）。
 *   1. 同じ出典サイトの発表が、これまでどの部屋に入ったか
 *   2. 題名の言葉が似ている記事が、どの部屋に入ったか
 *   3. 題名に部屋の名前（codex、gemini など）が入っているか
 *
 * ここで出すのは「候補の順位」まで。決めるのは人で、
 * 記事を書くモデルにもこの順位を材料として渡す。
 *
 * どれくらい当たるかは node scripts/article-flow.mjs --judge-rooms で測れる。
 */

import { hostOf } from './article.mjs';

/** 似ている記事を何件見るか */
const NEIGHBORS = 12;

/**
 * 部屋をしまったり改名したりしたあとの行き先。
 * 過去の記事は元の部屋の名前のまま残るので、そのままでは「この話題はどこへ入れるか」を覚えていられない。
 * 元の部屋が一覧にあるあいだは効かない（＝Discord 側を変えるまで、選び方は今までと同じ）。
 */
export const MOVED = {
    alibaba: 'qwen', 'qwen-code': 'qwen',
    stitch: 'google-labs', jules: 'antigravity', geminicli: 'antigravity', firebase: 'google-ai-studio',
    cursor: 'grok-build', 'grok-code': 'grok-build',
    kiro: 'その他', manus: 'その他', 'open-claw': 'その他',
};

/** その名前の部屋に入れる記事が、いま入る部屋 */
function roomNow(name, names) {
    return !names.has(name) && Object.hasOwn(MOVED, name) && names.has(MOVED[name]) ? MOVED[name] : name;
}

/** 過去の記事を、いまの部屋に入っていたものとして読み替える */
export function withRoomsNow(posts, roomNames) {
    const names = new Set(roomNames);
    return posts.map(p => {
        const channel = roomNow(p.channel, names);
        return channel === p.channel ? p : { ...p, channel };
    });
}

/**
 * 部屋の名前から、いま入っているカテゴリ（会社）を引く関数を作る。groups は channels.json の groups。
 * 会社の分け方は Discord のカテゴリだけで決まり、コードには持たない。
 * しまったり消えたりした部屋は行き先の部屋で引き、それも無ければ fallback（前からの値）のままにする。
 */
export function categoryLookup(groups) {
    const byRoom = new Map(groups.flatMap(g => g.channels.map(name => [name, g.category])));
    return (room, fallback) =>
        byRoom.get(room) ?? (Object.hasOwn(MOVED, room) ? byRoom.get(MOVED[room]) : undefined) ?? fallback;
}

/** 比較用に語へ割る。英数字は語単位、かな漢字は2文字ずつ */
export function tokens(s = '') {
    const t = String(s).toLowerCase();
    const words = t.match(/[a-z][a-z0-9.+-]*[a-z0-9]|[a-z]/g) || [];
    const kana = (t.match(/[ァ-ヶー]{2,}|[一-龠]{2,}/g) || [])
        .flatMap(w => Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)));
    return new Set([...words, ...kana]);
}

/** 部屋の名前を題名の中から探すための形。「claude-code」→「claudecode」 */
const squash = s => String(s).toLowerCase().replace(/[\s\-_]/g, '');

/**
 * 部屋を確からしい順に並べて返す。
 * posts は新しい順でなくてよいが、答え合わせに使うときは「その記事より前」だけを渡すこと。
 */
export function rankRooms({ url, title }, posts, roomNames) {
    const names = new Set(roomNames);
    const known = withRoomsNow(posts, names).filter(p => names.has(p.channel));
    const score = new Map(roomNames.map(n => [n, 0]));
    const add = (n, v) => score.set(n, (score.get(n) || 0) + v);

    // 1. 同じ出典サイトの実績
    const host = hostOf(url);
    const same = host ? known.filter(p => hostOf(p.source_url) === host) : [];
    for (const p of same) add(p.channel, 1 / same.length);

    // 2. 題名の似た記事。珍しい語が重なるほど強く見る
    const df = new Map();
    const bags = known.map(p => { const b = tokens(p.title); for (const w of b) df.set(w, (df.get(w) || 0) + 1); return b; });
    const want = tokens(title);
    const near = known
        .map((p, i) => {
            let s = 0;
            for (const w of want) if (bags[i].has(w)) s += Math.log(1 + known.length / df.get(w));
            return { p, s: s / Math.sqrt(1 + bags[i].size) };
        })
        .filter(x => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, NEIGHBORS);
    const total = near.reduce((n, x) => n + x.s, 0) || 1;
    for (const x of near) add(x.p.channel, 1.5 * x.s / total);

    // 3. 部屋の名前が題名にある。長い名前ほど具体的なので強い（gemini より gemini-notebook）
    const flat = squash(title);
    for (const n of roomNames) if (squash(n).length >= 3 && flat.includes(squash(n))) add(n, 0.25 + squash(n).length * 0.03);
    //    しまった部屋・改名前の部屋の名前なら、行き先の部屋に足す（「その他」は受け皿なので足さない）
    for (const old of Object.keys(MOVED)) {
        const to = roomNow(old, names);
        if (to !== old && to !== 'その他' && flat.includes(squash(old))) add(to, 0.25 + squash(old).length * 0.03);
    }

    return [...score].filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1])
        .map(([name, s]) => ({ name, score: Number(s.toFixed(3)) }));
}

/** 同じ出典サイトの発表が、これまでどの部屋に入ったか。多い順 */
export function roomHistory(url, posts) {
    const host = hostOf(url);
    const count = new Map();
    for (const p of posts) {
        if (host && hostOf(p.source_url) === host) count.set(p.channel, (count.get(p.channel) || 0) + 1);
    }
    return [...count].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
}

/** 題名の似た過去記事。モデルに「この話題はここに入った」の例として見せる */
export function similarPosts({ title }, posts, n = 8) {
    const want = tokens(title);
    return posts
        .map(p => { let s = 0; const b = tokens(p.title); for (const w of want) if (b.has(w)) s++; return { p, s: s / Math.sqrt(1 + b.size) }; })
        .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, n)
        .map(x => ({ title: x.p.title, room: x.p.channel }));
}
