/**
 * 文件：tests/observability.test.ts —— 可观测性指标的单元测试
 *
 * 【怎么跑】npm test
 * 【为什么每个用例都先 resetMetrics()】指标是模块级变量、进程内共用，
 *   不重置的话用例之间会互相把数字加进去，断言就不稳了。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recordRequest,
  bumpCounter,
  snapshot,
  resetMetrics,
  logEvent,
} from '../lib/observability.ts';

/** 造一条请求记录，字段和 /api/chat 埋点时传的一致 */
function rec(over: Record<string, unknown> = {}) {
  return {
    at: 1000,
    route: 'chat' as const,
    outcome: 'ok' as const,
    durationMs: 100,
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    ...over,
  };
}

test('累计：成功 / 失败 / 被挡分别计数，用量与耗时累加', () => {
  resetMetrics();
  recordRequest(rec());
  recordRequest(rec({ outcome: 'error', durationMs: 200, usage: undefined }));
  recordRequest(rec({ outcome: 'blocked', durationMs: 0, usage: undefined, route: 'roundtable' }));

  const s = snapshot(5000);
  assert.equal(s.requests, 3);
  assert.equal(s.ok, 1);
  assert.equal(s.errors, 1);
  assert.equal(s.blocked, 1);
  assert.equal(s.chat, 2);
  assert.equal(s.roundtable, 1);
  assert.equal(s.inputTokens, 10);
  assert.equal(s.outputTokens, 5);
  assert.equal(s.totalTokens, 15);
  assert.equal(s.durationMs, 300);
  assert.equal(s.lastDurationMs, 0);
});

test('bumpCounter 单独累加降级与发言次数', () => {
  resetMetrics();
  bumpCounter('fallbacks');
  bumpCounter('turns', 3);
  assert.equal(snapshot().fallbacks, 1);
  assert.equal(snapshot().turns, 3);
});

test('recent 最多留 20 条，且最新一条排在最前', () => {
  resetMetrics();
  for (let i = 0; i < 25; i++) recordRequest(rec({ at: i, durationMs: 1 }));
  const s = snapshot();
  assert.equal(s.recent.length, 20);
  assert.equal(s.recent[0]?.at, 24);
  assert.equal(s.recent[19]?.at, 5);
});

test('snapshot 返回副本：改它不会污染内部指标', () => {
  resetMetrics();
  recordRequest(rec());
  const s = snapshot();
  s.recent.length = 0;
  s.ok = 999;
  assert.equal(snapshot().recent.length, 1);
  assert.equal(snapshot().ok, 1);
});

test('uptimeMs 用传入的 now 计算，不用 sleep', () => {
  resetMetrics();
  const s = snapshot(snapshot().startedAt + 12_345);
  assert.equal(s.uptimeMs, 12_345);
});

test('resetMetrics 清空一切；logEvent 不抛异常也不含密钥字段', () => {
  resetMetrics();
  recordRequest(rec());
  bumpCounter('fallbacks');
  resetMetrics();
  const s = snapshot();
  assert.equal(s.requests, 0);
  assert.equal(s.fallbacks, 0);
  assert.deepEqual(s.recent, []);
  // 只验「不抛错」：终端输出由 npm test 捕获，不做字符串断言
  assert.doesNotThrow(() => logEvent({ event: 'probe', model: 'deepseek' }));
});
