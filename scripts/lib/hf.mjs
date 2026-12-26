/**
 * AFNJP ─ Hugging Face で公開された新しいモデルを、一次情報ウォッチの新着の形にする
 *
 * ブログのフィードを持たない会社（中国勢に多い）の発表を拾うためのもの。
 * 見るのは、各社の公式アカウントが公開したモデルのページだけ。鍵は要らない。
 *
 * 同じモデルの軽量版（FP8、GGUF など）は、元のモデルと同じ発表なので拾わない。
 */

/** 軽量化や形式ちがいを表す、名前の末尾 */
const VARIANT = /[-_](?:(?:mx|nv)?fp\d+|bf16|int\d+|w\d+a\d+|gguf|gptq|awq|mlx|onnx|[248]bit|dspark|dspine\S*|eagle\d*|dflash\S*|pe(?:-\w+)?)(?=$|[-_])/i;

export const apiUrlOf = author =>
    `https://huggingface.co/api/models?author=${encodeURIComponent(author)}&sort=createdAt&direction=-1&limit=100`;

/** API の応答 → 新着。include は名前（会社名の後ろ）に当てる正規表現 */
export function modelsOf(list, { author, include }) {
    if (!Array.isArray(list)) throw new Error('形が変わった可能性');
    const want = include ? new RegExp(include) : null;
    return list.filter(m => {
        const [owner, name] = String(m?.id ?? '').split('/');
        return owner === author && /^[\w.-]+$/.test(name ?? '') && !m.private
            && (!want || want.test(name)) && !VARIANT.test(name)
            && !(m.tags || []).some(t => /^base_model:(?:quantized|adapter):/.test(t));
    }).map(m => ({
        title: m.id.split('/')[1],
        url: `https://huggingface.co/${m.id}`,
        // createdAt はページを用意した日で、公開した日より何日も前のことがある。公開日として見せない
        date: null,
        summary: `${author} が Hugging Face で公開したAIモデル${m.pipeline_tag ? `（${m.pipeline_tag}）` : ''}`,
    }));
}

/**
 * 同じ回に見つかった同じ会社のモデルは、サイズちがいをまとめて出した1つの発表とみて1件にする。
 * 名前の短いもの（＝本体）を代表にし、残りは「まとめたもの」として返す。
 */
export function groupModels(fresh) {
    if (fresh.length < 2) return fresh;
    const [first, ...rest] = [...fresh].sort((a, b) => a.title.length - b.title.length);
    return [{ ...first, title: `${first.title} ほか${rest.length}件`, also: rest.map(r => r.url),
        summary: `${first.summary}。同時に公開: ${rest.map(r => r.title).join('、')}`.slice(0, 320) }];
}
