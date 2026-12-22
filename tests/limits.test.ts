/**
 * 文件：tests/limits.test.ts —— 「限制注册表」的单元测试
 *
 * 跑法：npm test（内部是 node --test --experimental-strip-types tests/*.test.ts）
 * 这里只测纯逻辑：不启动服务、不读 .env.local、不碰 localStorage。
 *
 * 最重要的一组断言是「默认值对齐」：注册表里写的 fallback 必须和
 * 改造前散落在各文件的常量一模一样，否则「不改设置 = 行为不变」就不成立了。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMIT_KEYS, LIMIT_DEFS, limitDef, cleanLimits, limitOf, resolveLimits,
  limitGroups, envLines, serverLimitFromEnv,
  GROUP_SERVER, type LimitKey,
} from '../lib/limits.ts';

// 把改造前的常量全请出来，逐项比对，防止将来只改了一边导致行为悄悄漂移。
import { MAX_CONTEXT_CHARS, MAX_PINNED_MESSAGES, PINNED_CHAR_LIMIT } from '../lib/context.ts';
import { MAX_FALLBACK_TRIES } from '../lib/fallback.ts';
import {
  MIN_MODELS, MAX_MODELS, MAX_ROUNDS, MAX_QUESTION_CHARS,
  TURN_TEXT_LIMIT, MAX_PROMPT_CHARS,
} from '../lib/roundtable.ts';
import { MAX_CONVERGENCE_ITEMS, MAX_CLAIM_CHARS } from '../lib/convergence.ts';
import { MAX_DRAFT_CHARS, MAX_ANCHORS, MAX_EVENTS, MAX_IMPORT_MESSAGES, MAX_IMPORT_TEXT_CHARS, MAX_IMPORT_PARTS } from '../lib/session-io.ts';

// ── 登记表自身的完整性 ──────────────────────────────────────

test('代号数组与登记表一一对应，没有重复、没有漏登记', () => {
  assert.equal(new Set(LIMIT_KEYS).size, LIMIT_KEYS.length, '代号不能重复');
  assert.equal(LIMIT_DEFS.length, LIMIT_KEYS.length, '每个代号都要有一条定义');
  assert.equal(new Set(LIMIT_DEFS.map(d => d.key)).size, LIMIT_DEFS.length);
  for (const key of LIMIT_KEYS) assert.equal(limitDef(key).key, key);
});

test('每项的默认值都落在允许区间内，且区间比默认值宽（有调节空间）', () => {
  for (const d of LIMIT_DEFS) {
    assert.ok(d.min <= d.fallback && d.fallback <= d.max, `${d.key} 默认值不在区间内`);
    assert.ok(d.min < d.max, `${d.key} 区间不能是死点`);
    assert.ok(d.label && d.group && d.unit && d.note, `${d.key} 界面文案不能是空的`);
  }
});

test('server 级项都有环境变量名，其余项都没有（防止误生成 env 行）', () => {
  for (const d of LIMIT_DEFS) {
    if (d.scope === 'server') assert.ok(d.envName, `${d.key} 缺环境变量名`);
    else assert.equal(d.envName, '', `${d.key} 不该有环境变量名`);
  }
});

// ── 默认值与改造前常量逐项对齐 ──────────────────────────────

test('默认值与原常量一致：不改设置时行为一字不差', () => {
  const expected: Partial<Record<LimitKey, number>> = {
    contextBudget: MAX_CONTEXT_CHARS,          // 12000
    fallbackTries: MAX_FALLBACK_TRIES,         // 3
    pinnedMessages: MAX_PINNED_MESSAGES,       // 8
    pinnedChars: PINNED_CHAR_LIMIT,            // 6000
    roundtableMaxModels: MAX_MODELS,           // 3
    roundtableMaxRounds: MAX_ROUNDS,           // 2
    roundtableQuestionChars: MAX_QUESTION_CHARS,
    roundtableTurnChars: TURN_TEXT_LIMIT,
    roundtablePromptChars: MAX_PROMPT_CHARS,
    convergenceItems: MAX_CONVERGENCE_ITEMS,
    convergenceClaimChars: MAX_CLAIM_CHARS,
    maxDraftChars: MAX_DRAFT_CHARS,
    maxAnchors: MAX_ANCHORS,
    maxEvents: MAX_EVENTS,
    maxImportMessages: MAX_IMPORT_MESSAGES,
    maxImportTextChars: MAX_IMPORT_TEXT_CHARS,
    maxImportParts: MAX_IMPORT_PARTS,
  };
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(limitDef(key as LimitKey).fallback, value, `${key} 默认值漂移了`);
  }
  // 下面这些原本是各文件里写死的局部常量，没有 export，只能直接写数字核对。
  assert.equal(limitDef('chatTimeoutMs').fallback, 25_000);
  assert.equal(limitDef('researchTimeoutMs').fallback, 55_000);
  assert.equal(limitDef('roundtableOutputTokens').fallback, 1_000); // 用户点名的那个
  assert.equal(limitDef('roundtableTimeoutMs').fallback, 90_000);
  assert.equal(limitDef('roundtableHistoryTurns').fallback, 12);
  assert.equal(limitDef('searchTimeoutMs').fallback, 10_000);
  assert.equal(limitDef('searchContentChars').fallback, 500);
  assert.equal(limitDef('fetchTimeoutMs').fallback, 12_000);
  assert.equal(limitDef('fetchContentChars').fallback, 6_000);
  assert.equal(limitDef('fetchMaxUrls').fallback, 5);
  assert.equal(limitDef('maxInputChars').fallback, 8_000);
  assert.equal(limitDef('rateWindowMs').fallback, 60_000);
  assert.equal(limitDef('rateMaxRequests').fallback, 10);
  assert.equal(limitDef('fetchCacheEntries').fallback, 20);
  assert.equal(limitDef('fetchCacheContentChars').fallback, 50_000);
  assert.equal(limitDef('chatOutputTokens').fallback, 0, '0 = 不覆盖，保持老链路');
  assert.equal(limitDef('chatToolCallBudget').fallback, 6);
  assert.equal(limitDef('researchToolCallBudget').fallback, 12);
  assert.equal(limitDef('chatMaxSteps').fallback, 5);
  assert.equal(limitDef('researchMaxSteps').fallback, 8);
  assert.equal(limitDef('searchMaxResults').fallback, 10);
  assert.equal(limitDef('maxImportTitleChars').fallback, 40);
  assert.equal(limitDef('anchorLabelChars').fallback, 24);
  assert.equal(limitDef('fetchCacheTtlMs').fallback, 600_000);
  assert.equal(limitDef('roundtableMaxModels').min, MIN_MODELS, '至少 2 家才叫讨论');
});

// ── 白名单清洗 ──────────────────────────────────────────────

test('坏数据一律洗成空对象，不抛异常、不白屏', () => {
  assert.deepEqual(cleanLimits(null), {});
  assert.deepEqual(cleanLimits(undefined), {});
  assert.deepEqual(cleanLimits([]), {});
  assert.deepEqual(cleanLimits('abc'), {});
  assert.deepEqual(cleanLimits({ 没登记的名字: 999 }), {});
  assert.deepEqual(cleanLimits({ contextBudget: '一万二' }), {});
  assert.deepEqual(cleanLimits({ contextBudget: NaN }), {});
  assert.deepEqual(cleanLimits({ contextBudget: Infinity }), {});
});

test('越界值夹到 min/max，非整数取整', () => {
  const out = cleanLimits({
    contextBudget: 9_999_999,        // 上限 200000
    roundtableOutputTokens: -5,      // 下限 100
    roundtableMaxRounds: 3.7,        // 取整成 3
  });
  assert.equal(out.contextBudget, 200_000);
  assert.equal(out.roundtableOutputTokens, 100);
  assert.equal(out.roundtableMaxRounds, 3);
});

test('等于默认值的项不存，导出的设置文件只含真正改过的几项', () => {
  assert.deepEqual(cleanLimits({ contextBudget: 12_000, maxEvents: 20 }), {});
  assert.deepEqual(cleanLimits({ contextBudget: 20_000 }), { contextBudget: 20_000 });
});

test('server 级项同样走白名单与夹范围，不会混进非法数值', () => {
  assert.deepEqual(cleanLimits({ rateMaxRequests: 99999 }), { rateMaxRequests: 600 });
  assert.deepEqual(cleanLimits({ rateMaxRequests: 10 }), {});
});

// ── 取值 ────────────────────────────────────────────────────

test('limitOf 没带覆盖时回退默认值，带了就用覆盖值', () => {
  assert.equal(limitOf(undefined, 'roundtableOutputTokens'), 1_000);
  assert.equal(limitOf({}, 'roundtableOutputTokens'), 1_000);
  assert.equal(limitOf(cleanLimits({ roundtableOutputTokens: 2_000 }), 'roundtableOutputTokens'), 2_000);
});

test('limitOf 即使拿到没洗过的对象也自己夹范围（服务端各模块可以放心直接调）', () => {
  assert.equal(limitOf({ contextBudget: 1e12 }, 'contextBudget'), 200_000);
  assert.equal(limitOf({ contextBudget: -1 }, 'contextBudget'), 2_000);
  assert.equal(limitOf({ contextBudget: 'x' } as never, 'contextBudget'), 12_000);
});

test('resolveLimits 返回全量表，项数与登记表一致', () => {
  const all = resolveLimits({ maxEvents: 50 });
  assert.equal(Object.keys(all).length, LIMIT_KEYS.length);
  assert.equal(all.maxEvents, 50);
  assert.equal(all.contextBudget, 12_000);
  assert.equal(all.rateMaxRequests, 10);
});

// ── 分组与环境变量文本 ──────────────────────────────────────

test('limitGroups 覆盖全部登记项，且分组名不重复', () => {
  const groups = limitGroups();
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), LIMIT_DEFS.length);
  assert.equal(new Set(groups.map(g => g.group)).size, groups.length);
  assert.ok(groups.some(g => g.group === GROUP_SERVER));
});

test('envLines 只给 server 级项生成行，值来自覆盖值', () => {
  const lines = envLines(cleanLimits({ rateMaxRequests: 30, contextBudget: 30_000 }));
  assert.equal(lines.length, 5);
  assert.ok(lines.includes('RATE_LIMIT_MAX_REQUESTS=30'));
  assert.ok(lines.includes('RATE_LIMIT_WINDOW_MS=60000'));
  assert.ok(lines.every(l => !l.includes('contextBudget')));
});

test('serverLimitFromEnv：没配 / 写错 / 越界都回退默认值', () => {
  assert.equal(serverLimitFromEnv('rateMaxRequests', {}), 10);
  assert.equal(serverLimitFromEnv('rateMaxRequests', { RATE_LIMIT_MAX_REQUESTS: 'abc' }), 10);
  assert.equal(serverLimitFromEnv('rateMaxRequests', { RATE_LIMIT_MAX_REQUESTS: '999999' }), 600);
  assert.equal(serverLimitFromEnv('rateMaxRequests', { RATE_LIMIT_MAX_REQUESTS: '25' }), 25);
  assert.throws(() => serverLimitFromEnv('contextBudget', {}), /不是服务端环境变量项/);
});
