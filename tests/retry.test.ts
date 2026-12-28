/**
 * ============================================================
 * 文件：tests/retry.test.ts —— 流中失败自动重试的纯逻辑测试
 * ============================================================
 *
 * 【怎么跑】npm test 会自动带上它；也可以单跑：
 *   node --experimental-strip-types --test tests/retry.test.ts
 *
 * 【为什么这些测试不需要起服务】
 * lib/retry.ts 与 lib/limits.ts 都是零依赖纯函数，不碰浏览器 API、
 * 不 import Next / AI SDK，所以 node 直接加载 .ts 就能跑。
 * 这里验的是「决策规则」；页面里 useEffect 怎么接线由真实 HTTP 验收覆盖。
 *
 * 【覆盖什么】
 *   ① 瞬时错误白名单（429 / 超时 / 网络断开 / 上游 5xx）
 *   ② 配置类错误黑名单，且黑名单优先于白名单
 *   ③ 次数上限、0 = 关闭、非法输入不崩
 *   ④ 指数退避与封顶
 *   ⑤ 界面文案
 *   ⑥ 限制注册表里三项的默认值 / 分组 / 作用位置，和 DEFAULT_RETRY_POLICY 对齐
 *   ⑦ 用纯函数模拟一整轮重试，证明不会无限重发
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RETRY_POLICY, isRetryableError, canAutoRetry,
  retryDelayMs, retryHint, retryExhaustedHint, type RetryPolicy,
} from '../lib/retry.ts';
import {
  LIMIT_DEFS, LIMIT_KEYS, GROUP_CHAT, limitDef, limitOf, cleanLimits,
} from '../lib/limits.ts';

/** 造一份策略：没传的字段用默认值，避免每个用例都写三个数 */
function policy(over: Partial<RetryPolicy> = {}): RetryPolicy {
  return { ...DEFAULT_RETRY_POLICY, ...over };
}

test('瞬时错误才值得自动重试', () => {
  const yes = [
    '请求超时（25 秒内没有返回完整回答），请重试，或在左侧换一家模型。',
    '429 Too Many Requests',
    'rate limit exceeded',
    '请求太频繁，请约 30 秒后再试。',
    '连不上模型服务，请检查网络 / 代理后重试。',
    'TypeError: failed to fetch',
    'NetworkError when attempting to fetch resource.',
    'socket hang up',
    '上游服务暂时不可用（503）',
  ];
  for (const s of yes) assert.equal(isRetryableError(s), true, `应该重试：${s}`);
});

test('配置类 / 参数类错误一律不自动重试', () => {
  const no = [
    'OpenAI 未配置 API key',
    '请求体不是合法的 JSON。',
    '没有可发送的用户消息',
    '未知厂商：foo',
    '请求失败，请稍后重试。',
    '',
    '   ',
    null,
    undefined,
    429,
  ];
  for (const s of no) assert.equal(isRetryableError(s), false, `不该重试：${String(s)}`);
});

test('黑名单优先：文案里同时出现 key 与 timeout 也不重试', () => {
  assert.equal(isRetryableError('API key 校验超时，请检查 key'), false);
  assert.equal(isRetryableError('密钥无效：请求超时'), false);
  // 反过来，纯超时文案仍然放行
  assert.equal(isRetryableError('请求超时，请重试'), true);
});

test('canAutoRetry：0 关闭、次数用尽即停、非法输入不崩', () => {
  assert.equal(canAutoRetry(0, policy({ max: 0 })), false, '0 = 关闭自动重试');
  assert.equal(canAutoRetry(0, policy({ max: 1 })), true);
  assert.equal(canAutoRetry(1, policy({ max: 1 })), false, '默认只允许 1 次');
  assert.equal(canAutoRetry(2, policy({ max: 3 })), true);
  assert.equal(canAutoRetry(3, policy({ max: 3 })), false);
  assert.equal(canAutoRetry(-1, policy()), false);
  assert.equal(canAutoRetry(Number.NaN, policy()), false);
  assert.equal(canAutoRetry(0, { max: Number.NaN, delayMs: 0, maxDelayMs: 0 }), false);
});

test('retryDelayMs：按 2 倍退避，但不超过封顶', () => {
  const p = policy({ delayMs: 1_200, maxDelayMs: 6_000 });
  assert.equal(retryDelayMs(0, p), 1_200);
  assert.equal(retryDelayMs(1, p), 2_400);
  assert.equal(retryDelayMs(2, p), 4_800);
  assert.equal(retryDelayMs(3, p), 6_000, '被封顶而不是 9600');
  assert.equal(retryDelayMs(20, p), 6_000, '极端次数也不越界');
  assert.equal(retryDelayMs(0, policy({ delayMs: 0 })), 0, '不等待立刻重发');
  assert.equal(retryDelayMs(0, policy({ maxDelayMs: 0 })), 0, '封顶为 0 时不等待');
  assert.equal(retryDelayMs(0, policy({ delayMs: 10_000, maxDelayMs: 6_000 })), 6_000);
});

test('界面文案：正在重试 / 次数用尽都要说清是第几次、不再自动重发', () => {
  assert.match(retryHint(1, policy()), /第 1\/1 次/);
  assert.match(retryHint(1, policy()), /1\.2 秒/);
  assert.match(retryHint(2, policy({ max: 3 })), /第 2\/3 次/);
  assert.match(retryExhaustedHint(policy({ max: 1 })), /已自动重试 1 次仍失败/);
  assert.match(retryExhaustedHint(policy({ max: 1 })), /不再自动重发/);
});

test('限制注册表：三项都在、默认值与纯函数一致、属于聊天组且只在本机生效', () => {
  const keys = ['autoRetryMax', 'autoRetryDelayMs', 'autoRetryMaxDelayMs'] as const;
  for (const key of keys) {
    assert.ok(LIMIT_KEYS.includes(key), `${key} 必须登记在 LIMIT_KEYS`);
    assert.ok(LIMIT_DEFS.some(d => d.key === key), `${key} 必须有完整定义`);
    assert.equal(limitDef(key).group, GROUP_CHAT);
    assert.equal(limitDef(key).scope, 'client', '它是前端行为，不由服务端读取');
  }
  assert.equal(limitOf({}, 'autoRetryMax'), DEFAULT_RETRY_POLICY.max);
  assert.equal(limitOf({}, 'autoRetryDelayMs'), DEFAULT_RETRY_POLICY.delayMs);
  assert.equal(limitOf({}, 'autoRetryMaxDelayMs'), DEFAULT_RETRY_POLICY.maxDelayMs);
  assert.equal(limitDef('autoRetryMax').min, 0, '必须允许 0 关闭');
  assert.equal(limitOf({ autoRetryMax: 999 }, 'autoRetryMax'), limitDef('autoRetryMax').max, '越界夹回');
  assert.deepEqual(cleanLimits({ autoRetryMax: -5, autoRetryDelayMs: 'x', whatever: 1 }),
    { autoRetryMax: 0 }, '坏字段被丢掉、负数被夹到 0');
});

test('模拟一整轮：429 最多自动重发 max 次，然后停', () => {
  const p = policy({ max: 2 });
  const message = '429 Too Many Requests';
  let attempt = 0;
  const delays: number[] = [];
  while (isRetryableError(message) && canAutoRetry(attempt, p)) {
    delays.push(retryDelayMs(attempt, p));
    attempt += 1;
  }
  assert.equal(attempt, 2, '不会无限重发');
  assert.deepEqual(delays, [1_200, 2_400]);
  // 配置错误一次都不会重发
  let n = 0;
  while (isRetryableError('OpenAI 未配置 API key') && canAutoRetry(n, p)) n += 1;
  assert.equal(n, 0);
});
