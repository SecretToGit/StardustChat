/**
 * 文件：tests/rate-limit.test.ts —— 限流规则的单元测试
 *
 * 【怎么跑】npm test（tests/*.test.ts 会把本文件和 logic.test.ts 一起跑）
 * 【为什么传假时间】用 T0 当起点，加个数字就等于「过了几秒」，
 *   不用真等 60 秒，测试瞬间跑完且结果永远稳定。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRateLimit, resetRateLimit } from '../lib/rate-limit.ts';

const T0 = 1_000_000;   // 假的时间起点（毫秒）

test('窗口内前 10 次放行，第 11 次挡下', () => {
  resetRateLimit();
  for (let i = 0; i < 10; i++) {
    const r = checkRateLimit('ip-1', T0 + i * 100);
    assert.equal(r.allowed, true);
    assert.equal(r.remaining, 9 - i);   // 10 个名额用掉 i+1 个
  }
  const blocked = checkRateLimit('ip-1', T0 + 1000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfter >= 1 && blocked.retryAfter <= 60);
});

test('被挡下的那次不占用名额', () => {
  resetRateLimit();
  for (let i = 0; i < 10; i++) checkRateLimit('ip', T0);
  assert.equal(checkRateLimit('ip', T0).allowed, false);
  assert.equal(checkRateLimit('ip', T0).allowed, false);  // 连挡两次也正常
  const r = checkRateLimit('ip', T0 + 60_001);             // 跨过窗口
  assert.equal(r.allowed, true);
  assert.equal(r.remaining, 9);
});

test('超过 60 秒后名额恢复', () => {
  resetRateLimit();
  for (let i = 0; i < 10; i++) checkRateLimit('ip', T0);
  assert.equal(checkRateLimit('ip', T0 + 60_001).allowed, true);
});

test('不同 key 互不干扰', () => {
  resetRateLimit();
  for (let i = 0; i < 10; i++) checkRateLimit('a', T0);
  assert.equal(checkRateLimit('b', T0).allowed, true);
});

test('滑动窗口：只丢过期的时间戳', () => {
  resetRateLimit();
  for (let i = 0; i < 10; i++) checkRateLimit('ip', T0 + i * 1000);
  // now = T0+61000 时，差额 >= 60000 的前两条（T0、T0+1000）被丢掉，
  // 保留 8 条，再加本次共 9 条 → 还剩 1 个名额
  const r = checkRateLimit('ip', T0 + 61_000);
  assert.equal(r.allowed, true);
  assert.equal(r.remaining, 1);
});
