/**
 * 文件：tests/fallback.test.ts —— 自动厂商降级规则的单元测试
 *
 * 【怎么跑】npm test
 * 【为什么用字符串当「模型对象」】pickModel 是泛型纯逻辑，
 *   不关心真正创建出来的模型长什么样；传字符串就能把「谁被尝试了」
 *   验得清清楚楚，也不用装 AI SDK 或读环境变量。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackChain, pickModel, MAX_FALLBACK_TRIES } from '../lib/fallback.ts';

const usable = [
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'compat', label: '兼容端点' },
  { id: 'tencent', label: '腾讯云' },
  { id: 'openai', label: 'OpenAI' },
];

test('选中的那家排第一，其余保持注册表原顺序', () => {
  assert.deepEqual(
    fallbackChain('compat', usable).map(u => u.id),
    ['compat', 'deepseek', 'tencent'],
  );
});

test('选了未配置 / 瞎传的 id → 从头开始试，不报错', () => {
  assert.deepEqual(fallbackChain('__fake__', usable).map(u => u.id), ['deepseek', 'compat', 'tencent']);
  assert.deepEqual(fallbackChain('', usable).map(u => u.id), ['deepseek', 'compat', 'tencent']);
});

test('usable 有重复项时按 id 去重，且最多返回 3 家', () => {
  const dup = [...usable, { id: 'deepseek', label: '重复' }];
  const chain = fallbackChain('deepseek', dup);
  assert.equal(new Set(chain.map(u => u.id)).size, chain.length);
  assert.equal(chain.length, MAX_FALLBACK_TRIES);
});

test('usable 为空 → 空链，不抛异常', () => {
  assert.deepEqual(fallbackChain('deepseek', []), []);
});

test('第一家就成功 → 不标 fallbackFrom，只尝试 1 次', () => {
  const tried: string[] = [];
  const r = pickModel('deepseek', usable, id => {
    tried.push(id);
    return { ok: true, value: `model:${id}` };
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.value, 'model:deepseek');
    assert.equal(r.id, 'deepseek');
    assert.equal(r.fallbackFrom, undefined);
    assert.equal(r.attempts, 1);
  }
  assert.deepEqual(tried, ['deepseek']);
});

test('第一家失败 → 自动切到下一家，记下从谁降级过来', () => {
  const tried: string[] = [];
  const r = pickModel('deepseek', usable, id => {
    tried.push(id);
    return id === 'deepseek' ? { ok: false, error: 'DeepSeek 未配置 API key' } : { ok: true, value: id };
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.id, 'compat');
    assert.equal(r.fallbackFrom, 'deepseek');
    assert.equal(r.attempts, 2);
  }
  assert.deepEqual(tried, ['deepseek', 'compat']);
});

test('全挂 → 返回第一家的错误（用户选的那家最相关），且不超过 3 次尝试', () => {
  let n = 0;
  const r = pickModel('deepseek', usable, id => {
    n += 1;
    return { ok: false, error: `${id} 挂了` };
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, 'deepseek 挂了');
  assert.equal(n, MAX_FALLBACK_TRIES);
  assert.equal(r.attempts, MAX_FALLBACK_TRIES);
});

test('没有任何可用厂商 → 中文兜底，0 次尝试', () => {
  const r = pickModel('deepseek', [], () => ({ ok: true, value: 'x' }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /没有任何已配置/);
  assert.equal(r.attempts, 0);
});
