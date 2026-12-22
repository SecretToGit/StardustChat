/**
 * 文件：tests/model-env.test.ts —— 「模型名环境变量化」的单元测试
 *
 * 【怎么跑】npm test（tests/*.test.ts 会把本文件一起跑）
 * 【为什么传假 env】resolveModelName 不读 process.env，环境变量由参数传入，
 *   测试里造普通对象即可，完全不碰 .env.local 里的真实密钥。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveModelName } from '../lib/model-env.ts';

test('没有 modelEnv（官方厂商）→ 直接用 MODELS 表里的保底名', () => {
  assert.equal(resolveModelName(undefined, 'deepseek-chat', { TOKENHUB_MODEL: 'glm-5.4' }), 'deepseek-chat');
});

test('配了 modelEnv 且有值 → 优先用环境变量里的模型名', () => {
  const env = { TOKENHUB_MODEL: 'glm-5.4' };
  assert.equal(resolveModelName('TOKENHUB_MODEL', 'hy4-flash', env), 'glm-5.4');
});

test('环境变量为空 / 全是空格 → 回退到保底名，不能把空字符串发给上游', () => {
  assert.equal(resolveModelName('TOKENHUB_MODEL', 'hy4-flash', {}), 'hy4-flash');
  assert.equal(resolveModelName('TOKENHUB_MODEL', 'hy4-flash', { TOKENHUB_MODEL: '   ' }), 'hy4-flash');
  assert.equal(resolveModelName('TOKENHUB_MODEL', 'hy4-flash', { TOKENHUB_MODEL: '' }), 'hy4-flash');
});

test('值前后带空格会 trim，避免手填 .env.local 时莫名 400', () => {
  assert.equal(resolveModelName('COMPAT_MODEL', 'Qwen/Qwen3.8-27B', { COMPAT_MODEL: '  zai-org/GLM-5.3-Flash  ' }), 'zai-org/GLM-5.3-Flash');
});

test('两家各自读自己的变量，互不串台', () => {
  const env = { COMPAT_MODEL: 'Qwen/Qwen3.8-27B', TOKENHUB_MODEL: 'hy4-flash' };
  assert.equal(resolveModelName('COMPAT_MODEL', 'qwen-plus', env), 'Qwen/Qwen3.8-27B');
  assert.equal(resolveModelName('TOKENHUB_MODEL', 'hy4-flash', env), 'hy4-flash');
});
