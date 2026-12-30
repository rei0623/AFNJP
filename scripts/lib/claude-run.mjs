/**
 * AFNJP ─ Claude Code の出力（stream-json）を読む
 *
 * モデルの自己申告だけでは「読まずに書いた」を見抜けないので、
 * 指定されたURLを WebFetch が実際に読めたかを、記録のほうから確かめる。
 */

const same = (a, b) => {
    try {
        const n = u => { const x = new URL(u); return x.hostname.replace(/^www\./, '').toLowerCase() + x.pathname.replace(/\/$/, ''); };
        return n(a) === n(b);
    } catch { return false; }
};

const textOf = c => typeof c === 'string' ? c : (c || []).map(x => x.text || '').join('');

/** @returns {{ answer?: object, reason?: string, read?: boolean, why?: string, turns?: number, usage?: object }} reason が無ければ成功 */
export function readRun(stdout, url, { alreadyRead = false } = {}) {
    const events = stdout.split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
    const fetches = new Map(); // tool_use の id → 指定されたURLへの読み込み
    let read = alreadyRead, apiError = null, result = null;

    for (const e of events) {
        if (e.type === 'system' && e.subtype === 'api_retry') apiError = e.error;
        if (e.type === 'result') result = e;
        const content = Array.isArray(e.message?.content) ? e.message.content : [];
        for (const c of content) {
            if (e.type === 'assistant' && c.type === 'tool_use' && c.name === 'WebFetch') {
                if ([url].flat().some(u => same(c.input?.url, u))) fetches.set(c.id, true);
            }
            if (e.type === 'user' && c.type === 'tool_result' && fetches.has(c.tool_use_id)) {
                const t = textOf(c.content);
                // 別サイトへの転送は、本文なしで行き先だけが返ってくる
                if (!c.is_error && t.trim() && !/^REDIRECT DETECTED/i.test(t.trim())) read = true;
            }
        }
    }

    const turns = result?.num_turns;
    if (!result) return { reason: 'error', turns };
    if (result.is_error || !result.structured_output) {
        const t = `${apiError || ''} ${result.is_error ? textOf(result.result) : ''}`;
        if (/authentication|oauth|sign(ed)? ?in|log ?in|401|403/i.test(t)) return { reason: 'auth', turns };
        if (/rate_limit|billing|usage limit|hit your|limit reached|429/i.test(t)) return { reason: 'limit', turns };
        return { reason: 'error', turns };
    }
    const answer = result.structured_output;
    // 自動で選ばれた新着だけが返しうる答え。記事にしないと決めたので、読めたかどうかは問わない
    // reject は見直しの回の答えで、記事が出典と合っていないとき
    if (['other_kind', 'duplicate', 'reject'].includes(answer.status)) return { reason: answer.status, turns, usage: result.usage };
    // read は「本文を手にしていたか」。読めなかったのか、読んだうえで足りないと答えたのかを、あとで見分けるため
    if (answer.status !== 'ok' || !read) return { reason: 'unreadable', read, turns, usage: result.usage };
    return { answer, turns, usage: result.usage };
}
