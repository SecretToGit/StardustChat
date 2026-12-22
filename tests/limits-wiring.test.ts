/**
 * 文件：tests/limits-wiring.test.ts —— 「限制可调」的接线测试
 *
 * lib/limits.ts 只负责登记与清洗；真正让设置生效的是各纯逻辑模块新增的
 * 可选参数。这里逐处喂一个非默认值，断言行为确实跟着变，
 * 防止「签名改了、里面还是用常量」这种半截接线。
 * 同时验证不传参数时仍等于原默认值（老链路零改动）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseRoundtable, buildPrompt, type RoundtableTurn } from '../lib/roundtable.ts';
import { fallbackChain, pickModel } from '../lib/fallback.ts';
import { checkRateLimit, resetRateLimit } from '../lib/rate-limit.ts';
import { truncate, previewContext, textOf, isPinned } from '../lib/context.ts';
import { parseConvergence, convergenceFromTurns, CONVERGENCE_MARKER } from '../lib/convergence.ts';
import {
  cleanSettings, byokForRequest, contextBudgetFor, exportSettings, parseSettingsImport,
} from '../lib/byok.ts';
import {
  cleanDraft, buildAnchors, cleanTimeline, appendEvent, parseSessionImport, cleanMessages,
} from '../lib/session-io.ts';
import { limitOf, cleanLimits } from '../lib/limits.ts';

/** 造一条最小 UIMessage，只用来测裁剪与钉住 */
function msg(id: string, role: 'user' | 'assistant', text: string, pinned = false) {
  return {
    id, role,
    parts: [{ type: 'text', text }],
    metadata: pinned ? { pinned: true } : undefined,
  } as never;
}

// ── 圆桌：家数 / 轮数 / 三段截断 ────────────────────────────

const usable = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id }));

test('parseRoundtable 默认最多 3 家 2 轮，传了上限就按新上限放行', () => {
  assert.equal(parseRoundtable({ models: ['a', 'b', 'c', 'd'] }, usable).ok, false);
  assert.equal(parseRoundtable({ models: ['a', 'b', 'c', 'd'] }, usable, 4, 2).ok, true);
  assert.equal(parseRoundtable({ rounds: 3 }, usable).ok, false);
  assert.equal(parseRoundtable({ models: ['a', 'b'], rounds: 3 }, usable, 3, 3).ok, true);
  // 错误文案也要跟着新上限走，否则用户看到的数字和实际限制对不上
  const bad = parseRoundtable({ models: ['a', 'b', 'c', 'd', 'e'] }, usable, 4, 2);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /最多支持 4 个模型/);
});

test('buildPrompt 的三段截断都能被覆盖值改变', () => {
  const turns: RoundtableTurn[] = [{
    id: 't0', modelId: 'a', modelLabel: '甲', round: 1, stage: 'discuss', index: 0,
    text: 'X'.repeat(500), status: 'done',
  }];
  const q = 'Q'.repeat(100);
  const base = buildPrompt(q, turns);
  assert.ok(base.includes('Q'.repeat(100)), '默认问题上限 4000，100 字的问题不该被截');
  // 三个参数分开测，避免「整段截断」把「单条截断」的结果也切掉、看不出是谁生效
  const qTight = buildPrompt(q, turns, 20, 1000, 5000);
  assert.ok(qTight.startsWith('【本轮问题】\n' + 'Q'.repeat(20)));
  assert.ok(!qTight.includes('Q'.repeat(21)));
  const turnTight = buildPrompt('Q', turns, 100, 30, 5000);
  assert.ok(turnTight.includes('X'.repeat(30)));
  assert.ok(!turnTight.includes('X'.repeat(31)));
  const promptTight = buildPrompt(q, turns, 100, 1000, 60);
  assert.ok(promptTight.length <= 60);
  // 放宽后长发言能完整进来
  const loose = buildPrompt(q, turns, 100, 1000, 5000);
  assert.ok(loose.includes('X'.repeat(500)));
});

// ── 降级链 ──────────────────────────────────────────────────

test('fallbackChain / pickModel 的尝试家数可调', () => {
  assert.equal(fallbackChain('a', usable).length, 3);
  assert.equal(fallbackChain('a', usable, 5).length, 5);
  let calls = 0;
  const r = pickModel('a', usable, () => {
    calls += 1;
    return { ok: false, error: '挂了' };
  }, 5);
  assert.equal(r.ok, false);
  assert.equal(calls, 5, 'maxTries 要一路传到 pickModel 的循环');
});

// ── 限流窗口与次数 ──────────────────────────────────────────

test('checkRateLimit 的窗口与次数可调，默认仍是 60 秒 10 次', () => {
  resetRateLimit();
  for (let i = 0; i < 3; i++) checkRateLimit('k', 1000, 60_000, 3);
  assert.equal(checkRateLimit('k', 2000, 60_000, 3).allowed, false);
  assert.equal(checkRateLimit('k', 61_000, 60_000, 3).allowed, true, '旧时间戳出窗后放行');
  resetRateLimit();
  assert.equal(checkRateLimit('k', 100, 1000, 2).remaining, 1);
  assert.equal(checkRateLimit('k', 100, 1000, 2).remaining, 0);
  assert.equal(checkRateLimit('k', 100, 1000, 2).allowed, false);
  resetRateLimit();
});

// ── 上下文裁剪与钉住 ────────────────────────────────────────

test('truncate / previewContext 的钉住两条上限可调', () => {
  // 故意把预算压到 10：非钉住消息会在循环里 break，只有 mustKeep 的能穿过去，
  // 于是「钉住上限」的差别能被清楚地测出来。最旧一条是 assistant，
  // 保证最后那条「开头必须是 user」的兜底不会把要观察的消息剔掉。
  const messages = [
    msg('a0', 'assistant', 'A'.repeat(100)),
    msg('u0', 'user', 'P'.repeat(100), true),
    msg('u1', 'user', 'Q'.repeat(100), true),
    msg('u2', 'user', '最新问题'),
  ];
  const pinnedCount = (list: ReturnType<typeof truncate>) => list.filter(isPinned).length;
  assert.equal(pinnedCount(truncate(messages, 10)), 2, '默认 8 条 / 6000 字符，两条都生效');
  assert.equal(pinnedCount(truncate(messages, 10, 1, 6_000)), 1, '收紧到 1 条只剩较新那条');
  assert.equal(pinnedCount(truncate(messages, 10, 8, 50)), 0, '字符上限收紧后 100 字的收不进来');
  // 预演与裁剪必须共用同一组参数
  assert.equal(previewContext(messages, 10, 1, 6_000).pinnedKept, 1);
  assert.ok(textOf(messages[3]).length > 0);
});

// ── 收敛清单 ────────────────────────────────────────────────

test('parseConvergence / convergenceFromTurns 的条数与字数上限可调', () => {
  const text = `${CONVERGENCE_MARKER}\n` + Array.from({ length: 5 }, (_, i) => `共识 | 观点${i} ${'长'.repeat(200)}`).join('\n');
  const p = (maxItems?: number, claimChars?: number) => parseConvergence(text, [], maxItems, claimChars);
  assert.equal(p()?.items.length, 5, '默认上限 12 条，这里只有 5 条');
  assert.equal(p(5)?.items.length, 5);
  assert.equal(p(1)?.items.length, 1);
  assert.equal(p(5, 20)?.items[0].kind, 'consensus');
  assert.ok((p(5, 20)?.items[0] as { claim: string }).claim.length <= 20);

  const turns: RoundtableTurn[] = [{
    id: 's', modelId: 'a', modelLabel: '甲', round: 3, stage: 'summary', index: 5,
    text, status: 'done',
  }];
  assert.equal(convergenceFromTurns(turns, ['甲'], 2)?.items.length, 2);
  assert.equal(convergenceFromTurns(turns, ['甲'])?.items.length, 5, '不传时仍是默认值 12 条（这里只有 5 条）');
});

// ── BYOK 里带着 limits 走 ───────────────────────────────────

test('limits 随设置存、随请求发、随导出导入往返，且不含密钥', () => {
  const s = cleanSettings({ limits: { contextBudget: 30_000, rateMaxRequests: 99_999 } });
  assert.equal(s.limits.contextBudget, 30_000);
  assert.equal(s.limits.rateMaxRequests, 600, '越界在清洗时就被夹住');
  const req = byokForRequest(s, ['deepseek']);
  assert.equal(req.limits.contextBudget, 30_000);
  assert.equal(contextBudgetFor(req, 'deepseek'), 30_000, '全局预算覆盖要真的生效');
  assert.equal(contextBudgetFor(cleanSettings(null), 'deepseek'), 12_000, '没设就回退默认值');
  const back = parseSettingsImport(exportSettings(s, false));
  assert.equal(back?.limits.contextBudget, 30_000);
  assert.equal(back?.tavilyApiKey, '');
  assert.equal(limitOf(cleanLimits({ contextBudget: 1e9 }), 'contextBudget'), 200_000);
});

// ── 本机界面：草稿 / 锚点 / 时间线 / 导入 ──────────────────

test('cleanDraft / buildAnchors / cleanTimeline / appendEvent 的上限可调', () => {
  assert.equal(cleanDraft('字'.repeat(100), 30).length, 30);
  assert.equal(cleanDraft('字'.repeat(100)).length, 100, '默认 20000 内不截断');

  const many = Array.from({ length: 10 }, (_, i) => msg(`u${i}`, 'user', '这是一个很长的问题标题' + i));
  assert.equal(buildAnchors(many, 3).length, 3);
  assert.equal(buildAnchors(many, 10, 4)[0].label.length, 5, '目录文字缩到 4 字 + 省略号');

  const events = Array.from({ length: 8 }, (_, i) => ({
    at: i, status: 200, kept: -1, dropped: -1, pinned: -1, ragHits: -1,
    rateRemaining: -1, evidenceId: '', fallbackFrom: '', api: '/api/chat',
  }));
  assert.equal(cleanTimeline(events, 2).length, 2);
  assert.equal(appendEvent(events.slice(0, 3), events[3], 2).length, 2);

  const importText = JSON.stringify({
    app: 'StardustChat', kind: 'session',
    messages: Array.from({ length: 6 }, (_, i) => ({
      id: `m${i}`, role: 'user', parts: [{ type: 'text', text: 'T'.repeat(200) }],
    })),
  });
  assert.equal(parseSessionImport(importText)?.messages.length, 6);
  assert.equal(parseSessionImport(importText, { messages: 2 })?.messages.length, 2);
  assert.equal(cleanMessages(JSON.parse(importText).messages, 6, 10)[0].parts.length, 1);
});
