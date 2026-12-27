/**
 * AFNJP ─ Discord REST API への薄いラッパ（article-flow.mjs 用）
 *
 * 読むときは get()、書くときは send() と、入口を分けてある。
 * dryRun のときは send() が何もせず記録だけ残すので、
 * 「何をするはずだったか」を本番に触れずに確かめられる。
 */

const API = 'https://discord.com/api/v10';

/** Discord は Bot に "DiscordBot (URL, version)" の形式を求めている（違うと 403 / 40333） */
const DISCORD_UA = 'DiscordBot (https://github.com/rei0623/AFNJP, 1.0)';

/** 429 で待ち直す回数の上限。際限なく粘らない */
const MAX_RETRY = 4;

/** 権限のビット。https://docs.discord.com/developers/topics/permissions */
export const PERM = {
    ADMINISTRATOR: 1n << 3n,
    ADD_REACTIONS: 1n << 6n,
    VIEW_CHANNEL: 1n << 10n,
    SEND_MESSAGES: 1n << 11n,
    EMBED_LINKS: 1n << 14n,
    READ_MESSAGE_HISTORY: 1n << 16n,
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function createDiscord({ token, dryRun = false, fetchImpl = fetch, pause = 400 }) {
    const planned = [];   // dryRun で「するはずだったこと」

    async function call(method, path, body, attempt = 0) {
        const res = await fetchImpl(API + path, {
            method,
            headers: {
                Authorization: `Bot ${token}`,
                'User-Agent': DISCORD_UA,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (res.status === 429 && attempt < MAX_RETRY) {
            const retry = Number(res.headers.get('retry-after') || 2);
            await sleep(retry * 1000 + 250);
            return call(method, path, body, attempt + 1);
        }
        if (!res.ok) {
            const err = new Error(`Discord ${res.status} — ${(await res.text()).slice(0, 300)}`);
            err.status = res.status;
            throw err;
        }
        return res.status === 204 ? null : res.json();
    }

    const get = path => call('GET', path);

    async function send(method, path, body) {
        if (dryRun) {
            planned.push({ method, path, body });
            return { id: `dry-run-${planned.length}` };
        }
        const out = await call(method, path, body);
        await sleep(pause); // 連投を避ける
        return out;
    }

    const reactionPath = (channelId, messageId, emoji) =>
        `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`;

    return {
        get,
        send,
        planned,
        dryRun,
        /** 失敗のあとに間を置く。pause が 0 のとき（テスト）は待たない */
        wait: ms => sleep(pause ? ms : 0),
        react: (channelId, messageId, emoji) =>
            send('PUT', `${reactionPath(channelId, messageId, emoji)}/@me`),
        unreact: (channelId, messageId, emoji) =>
            send('DELETE', `${reactionPath(channelId, messageId, emoji)}/@me`),
        whoReacted: (channelId, messageId, emoji) =>
            get(`${reactionPath(channelId, messageId, emoji)}?limit=100`),
    };
}

/**
 * あるチャンネルで Bot が実際に持つ権限を計算する。
 * サーバー全体のロール → @everyone の上書き → ロールの上書き → 本人への上書き、の順。
 */
export function permissionsIn(channel, { guildId, member, roles, userId }) {
    const mine = new Set(member.roles || []);
    let base = 0n;
    for (const r of roles) if (r.id === guildId || mine.has(r.id)) base |= BigInt(r.permissions);
    if (base & PERM.ADMINISTRATOR) return ~0n;

    const over = channel.permission_overwrites || [];
    const apply = o => { if (o) base = (base & ~BigInt(o.deny)) | BigInt(o.allow); };

    apply(over.find(o => o.id === guildId));
    let allow = 0n, deny = 0n;
    for (const o of over) if (mine.has(o.id)) { allow |= BigInt(o.allow); deny |= BigInt(o.deny); }
    base = (base & ~deny) | allow;
    apply(over.find(o => o.id === userId));
    return base;
}
