/**
 * AFNJP ─ 新着を取れなくなった監視先に気づく
 *
 * 監視先の作りが変わると、エラーにならずに黙って0件になる。引っ越したブログの RSS は、
 * 古い記事だけを返し続ける。どちらも「新着なし」と見分けがつかず、2026年12月まで気づかなかった
 * （Qwen は1年以上、Perplexity も長く取れていなかった）。
 *
 * 見つけたら #記事下書き に1度だけ知らせる。直ったら忘れ、また止まれば知らせる。
 */

const HOUR = 3600 * 1000, DAY = 24 * HOUR;
/** これだけ続けて0件か失敗なら知らせる。サイトの一時的な不調では知らせない */
export const QUIET_MS = 3 * DAY;
/** いちばん新しい記事がこれより古ければ、更新が止まったとみなす */
export const STALE_MS = 150 * DAY;

/** その回に見るか。大きい一覧は、毎回ではなく決めた間隔で見る（回は5分ごと） */
export const isDue = (source, now = Date.now()) => !source.everyMinutes || Math.floor(now / 60000) % source.everyMinutes < 5;

/** 1ソースぶんの具合。問題が無ければ null。日付が公開日と分かるものだけ、古さも見る */
export function troubleOf(items, error, now = Date.now()) {
    if (error) return 'error';
    if (!items.length) return 'zero';
    const newest = Math.max(...items.filter(i => i.dateKind === 'published' && i.date).map(i => new Date(i.date).getTime()).filter(t => !Number.isNaN(t)));
    return Number.isFinite(newest) && now - newest > STALE_MS ? 'stale' : null;
}

/**
 * 記録（state._health）を進めて、知らせるべきものを返す。
 * @returns {{ changed: boolean, tell: { source, trouble, since }[] }}
 */
export function track(health, source, trouble, now = Date.now()) {
    const was = health[source.id];
    if (!trouble) {
        if (was) delete health[source.id];
        return { changed: Boolean(was), tell: false };
    }
    if (!was) health[source.id] = { since: new Date(now).toISOString() };
    const h = health[source.id];
    // 更新の止まった一覧は、見つけた時点で十分に古い
    const tell = !h.told && (trouble === 'stale' || now - new Date(h.since).getTime() >= QUIET_MS);
    return { changed: !was, tell };
}

const WHY = {
    zero: '3日のあいだ、記事を1件も取れていません。サイトの作りが変わったか、読み取りを断るようになった可能性があります',
    error: '3日のあいだ、つながらないか断られています',
    stale: 'いちばん新しい記事が5か月以上前です。ブログが引っ越した可能性があります',
};
export const noticeOf = list => ['⚠ **新着を取れていない監視先があります**', ...list.map(x => `- ${x.source.label}: ${WHY[x.trouble]}`),
    '-# この会社の発表は、公式ページのリンクをここに貼れば記事にできます。監視先は watch-sources.json で直せます'].join('\n');
