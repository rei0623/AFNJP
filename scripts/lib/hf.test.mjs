import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { groupModels, modelsOf } from './hf.mjs';

const m = (id, over = {}) => ({ id, private: false, tags: [], pipeline_tag: 'text-generation', ...over });
const names = (list, source) => modelsOf(list, source).map(x => x.title);

test('新しいモデルだけを拾い、軽量版・関連部品・ほかの会社のものは拾わない', () => {
    // 2026年12月までに実際に公開されたもの
    const glm = ['GLM-5.4', 'GLM-5.4-BF16', 'GLM-5.4-FP8', 'GLM-5.3-Flash', 'GLM-5.3-Flash-BF16', 'SCAIL-2'].map(n => m(`zai-org/${n}`));
    assert.deepEqual(names([...glm, m('evil/GLM-6')], { author: 'zai-org', include: '^GLM-' }), ['GLM-5.4', 'GLM-5.3-Flash']);

    const hy = ['Hy4.1-flash', 'Hy4.1-flash-INT4', 'DeepSeek-V4.1-Flash-1214-DSpine2-b8', 'Hy-Embodied-Apexio-1.0', 'WeMM-Embedding-9B-GGUF'].map(n => m(`tencent/${n}`));
    assert.deepEqual(names(hy, { author: 'tencent', include: '^(Hy|HY|Hunyuan)(?!-Embodied)' }), ['Hy4.1-flash']);

    const ds = ['DeepSeek-V4.1-Flash-1214', 'DeepSeek-V4-Pro-DSpark', 'dflash_qwen3_8b_block7'].map(n => m(`deepseek-ai/${n}`));
    assert.deepEqual(names(ds, { author: 'deepseek-ai', include: '^DeepSeek-' }), ['DeepSeek-V4.1-Flash-1214']);

    const qwen = [m('Qwen/Qwen4-35B-A3B'), m('Qwen/Qwen4-35B-A3B-FP8'), m('Qwen/Qwen-Image-2.1-PE-I2I'), m('Qwen/Qwen4-X', { tags: ['base_model:quantized:Qwen/Qwen4'] }), m('Qwen/Qwen5', { private: true })];
    assert.deepEqual(names(qwen, { author: 'Qwen', include: '^Qwen' }), ['Qwen4-35B-A3B']);
});

test('応答の形が変わったら、0件ではなく失敗として扱う', () => {
    assert.throws(() => modelsOf({ error: 'x' }, { author: 'Qwen' }));
});

test('同じ回に出たサイズちがいは1件にまとめ、まとめたURLも覚えておける', () => {
    const list = modelsOf(['GLM-5.3-Flash', 'GLM-5.3', 'GLM-5.3-Air'].map(n => m(`zai-org/${n}`)), { author: 'zai-org' });
    const [one, more] = groupModels(list);
    assert.equal(more, undefined);
    assert.deepEqual([one.title, one.url], ['GLM-5.3 ほか2件', 'https://huggingface.co/zai-org/GLM-5.3']);
    assert.deepEqual(one.also.sort(), ['https://huggingface.co/zai-org/GLM-5.3-Air', 'https://huggingface.co/zai-org/GLM-5.3-Flash']);
    assert.deepEqual(groupModels(list.slice(0, 1)), list.slice(0, 1));
});

test('監視先の定義に、重なりや書き間違いが無い', async () => {
    const { sources } = JSON.parse(await readFile(new URL('../../watch-sources.json', import.meta.url), 'utf8'));
    assert.equal(new Set(sources.map(s => s.id)).size, sources.length);
    for (const s of sources) {
        assert.ok(s.type === 'hf' ? s.author : /^https:\/\//.test(s.url), s.id);
        if (s.include) new RegExp(s.include);
    }
});
