/**
 * AFNJP ─ 記事の下書きを、工程のあいだで封をして渡す
 *
 * 公開リポジトリでは、GitHub Actions の実行記録（ログ）を誰でも読める。
 * 工程に渡した値はログの env: 欄にそのまま出るので、下書きの本文をそのまま渡すと、
 * 投稿する前の文章や、見送った文章まで公開されてしまう。
 *
 *   intake … 鍵の組を作り、封をする鍵（公開鍵）だけを出力に載せる
 *   write  … その鍵で封をする。自分では開けられない
 *   draft  … 開ける鍵を作り直して開ける
 *
 * 開ける鍵は DISCORD_BOT_TOKEN と実行番号から毎回作る。だから、
 *   - 新しい Secret の登録は要らない
 *   - 外部のページを読む write に、Discord のトークンを渡さないまま済む
 *   - 出力に載る公開鍵からは、トークンも開ける鍵も分からない
 *
 * X25519 で鍵を合わせ、HKDF で1回きりの鍵にし、AES-256-GCM で包む（node:crypto のみ）。
 */

import {
    createCipheriv, createDecipheriv, createPrivateKey, createPublicKey,
    diffieHellman, generateKeyPairSync, hkdfSync, randomBytes,
} from 'node:crypto';

/** 生の32バイトを X25519 の秘密鍵として読ませるための、PKCS#8 の決まった前置き */
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const TAG = 16, NONCE = 12;

function openingKey(secret, runId) {
    if (!secret || !runId) throw new Error('封の鍵を作る材料がありません');
    const seed = Buffer.from(hkdfSync('sha256', secret, String(runId), 'afnjp-article-seal', 32));
    return createPrivateKey({ key: Buffer.concat([PKCS8_X25519, seed]), format: 'der', type: 'pkcs8' });
}

const publicDer = key => createPublicKey(key).export({ format: 'der', type: 'spki' });
const readPublic = der => createPublicKey({ key: der, format: 'der', type: 'spki' });

/** 2つの公開鍵も混ぜて、この1通だけに使う鍵にする */
const messageKey = (shared, from, to) =>
    Buffer.from(hkdfSync('sha256', shared, Buffer.concat([from, to]), 'afnjp-article-message', 32));

/** 封をする鍵。公開してよい */
export const sealingKey = (secret, runId) => publicDer(openingKey(secret, runId)).toString('base64');

/** 封をする。鍵が読めなければ例外にして、本文をそのまま出すことはしない */
export function seal(text, key) {
    const to = Buffer.from(key || '', 'base64');
    const recipient = readPublic(to);
    const { privateKey } = generateKeyPairSync('x25519');
    const from = publicDer(privateKey);
    const nonce = randomBytes(NONCE);
    const c = createCipheriv('aes-256-gcm', messageKey(diffieHellman({ privateKey, publicKey: recipient }), from, to), nonce);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return [from, nonce, Buffer.concat([body, c.getAuthTag()])].map(b => b.toString('base64')).join('.');
}

/** 封を開ける。別の鍵で封をしたものや、書き換えられたものは例外になる */
export function unseal(sealed, secret, runId) {
    const privateKey = openingKey(secret, runId);
    const [from, nonce, data] = String(sealed).split('.').map(s => Buffer.from(s, 'base64'));
    const shared = diffieHellman({ privateKey, publicKey: readPublic(from) });
    const d = createDecipheriv('aes-256-gcm', messageKey(shared, from, publicDer(privateKey)), nonce, { authTagLength: TAG });
    d.setAuthTag(data.subarray(-TAG));
    return Buffer.concat([d.update(data.subarray(0, -TAG)), d.final()]).toString('utf8');
}
