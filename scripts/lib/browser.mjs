/**
 * AFNJP ─ Chrome を画面なしで動かし、ページを1枚開いて文字を取り出す（render-pages.mjs 用）
 *
 * GitHub Actions の ubuntu には Chrome が最初から入っているので、足すものは無い。
 * 外部のページのスクリプトが動くので、秘密の入っていない工程で、環境変数も渡さずに動かすこと。
 * 名乗りは変えない。ふつうの人のブラウザのふりはせず、AFNJP の名前を付けて開く。
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NAME = 'AFNJP-article/1.0 (+https://rei0623.github.io/AFNJP/)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function openBrowser(bin = process.env.CHROME_BIN || 'google-chrome') {
    const dir = await mkdtemp(join(tmpdir(), 'chrome-'));
    const p = spawn(bin, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run',
        '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--mute-audio', '--disable-gpu', 'about:blank'],
    { env: { PATH: process.env.PATH, HOME: dir, LANG: 'ja_JP.UTF-8' }, stdio: ['ignore', 'ignore', 'pipe'] });
    const close = async () => { p.kill('SIGKILL'); await sleep(200); await rm(dir, { recursive: true, force: true }).catch(() => { }); };
    try {
        const at = await new Promise((ok, no) => {
            let err = '';
            const t = setTimeout(() => no(new Error('ブラウザが起動しませんでした')), 20000);
            p.on('error', no);
            p.on('exit', c => no(new Error(`ブラウザが終了しました（${c}）`)));
            p.stderr.on('data', d => { err += d; const m = err.match(/ws:\/\/\S+/); if (m) { clearTimeout(t); ok(m[0]); } });
        });
        const ws = new WebSocket(at);
        await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('ブラウザにつながりません')); });
        let id = 0;
        const waiting = new Map(), listeners = new Set();
        ws.onmessage = e => {
            const m = JSON.parse(e.data);
            if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w?.no(new Error(m.error.message)) : w?.ok(m.result); } else for (const f of listeners) f(m);
        };
        ws.onclose = () => { for (const w of waiting.values()) w.no(new Error('ブラウザが閉じました')); };
        const call = (method, params = {}, sessionId) => new Promise((ok, no) => {
            waiting.set(++id, { ok, no });
            ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
        return { call, listen: f => (listeners.add(f), () => listeners.delete(f)), close };
    } catch (e) { await close(); throw e; }
}

/** 1枚開き、文字が増えなくなるまで待って返す。画像や動画は読み込まない */
export async function readPage(b, url, { limit = 25000, onRequest = null } = {}) {
    const { targetId } = await b.call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await b.call('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => b.call(m, p, sessionId);
    let status = 0;
    const off = b.listen(m => {
        if (m.sessionId !== sessionId) return;
        if (m.method === 'Network.responseReceived') {
            if (m.params.type === 'Document' && m.params.frameId === targetId) status = m.params.response.status;
            onRequest?.(m.params.type, m.params.response);
        }
    });
    try {
        await b.call('Browser.setDownloadBehavior', { behavior: 'deny' });
        await s('Network.enable');
        await s('Page.enable');
        const { userAgent } = await b.call('Browser.getVersion');
        await s('Network.setUserAgentOverride', { userAgent: `${userAgent} ${NAME}`, acceptLanguage: 'ja,en' });
        await s('Network.setBlockedURLs', { urls: ['*.png', '*.jpg', '*.jpeg', '*.gif', '*.webp', '*.mp4', '*.webm', '*.woff2', '*.woff'] });
        const went = await s('Page.navigate', { url });
        if (went.errorText) throw new Error(went.errorText);
        const look = async () => {
            const { result } = await s('Runtime.evaluate', { returnByValue: true, expression: '({ url: location.href, title: document.title, text: document.body ? document.body.innerText : "" })' });
            return result.value;
        };
        const end = Date.now() + limit;
        let page = { url, title: '', text: '' }, still = 0;
        while (Date.now() < end) {
            await sleep(1000);
            const now = await look().catch(() => page);
            still = now.text.length === page.text.length ? still + 1 : 0;
            page = now;
            // 文字が出そろったと見なすまでの待ち。ほとんど出ていないうちは、あきらめずに最後まで待つ（まだ部品を読んでいる途中のことがある）
            if (still >= (page.text.length >= 1000 ? 3 : page.text.length >= 400 ? 10 : Infinity)) break;
        }
        return { ...page, status };
    } finally {
        off();
        await b.call('Target.closeTarget', { targetId }).catch(() => { });
    }
}
