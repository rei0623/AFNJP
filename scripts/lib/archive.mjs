/**
 * AFNJP ─ 投稿したあとに直した記事・消した記事を、サイトの記録に反映する
 *
 * 自動で投稿した記事は、出したあとに人が見て直す。サイトの記録（posts-archive.json）は
 * 一度取り込んだ記事を読み直さず、消えた投稿も残す作りなので、そのままでは直しが届かない。
 *
 * 対象は Bot が立てた投稿（bot: true）で、出してから日の浅いものだけ。
 * 人が投稿した記事は今までどおり、読み直しも削除もしない。
 */

const DAY = 24 * 3600 * 1000;
/** この日数のあいだは、毎時読み直して直しを拾う */
export const REFRESH_DAYS = 7;
/** この日数のあいだに消された投稿は、サイトからも消す */
export const REMOVE_DAYS = 14;
/** 1回の実行で消す上限。取得の異常で記事がまとめて消えるのを防ぐ */
export const MAX_REMOVE = 5;

const age = (p, now) => now - new Date(p.date).getTime();

/** 直されているかもしれないので、本文を取り直すか */
export const mayBeEdited = (thread, created, botId, now = Date.now()) =>
    thread.owner_id === botId && now - created < REFRESH_DAYS * DAY;

/** いまの一覧に出てこない Bot の投稿。消されたのか、古くなって閉じただけかは、1件ずつ確かめる */
export const missingPosts = (posts, activeIds, now = Date.now()) =>
    posts.filter(p => p.bot && !activeIds.has(p.id) && age(p, now) < REMOVE_DAYS * DAY);

/** 新しい記事か。直しや削除で先頭が入れ替わっただけのときに、通知を出さないため */
export const isNewer = (id, lastId) => { try { return BigInt(id) > BigInt(lastId); } catch { return id !== lastId; } };
