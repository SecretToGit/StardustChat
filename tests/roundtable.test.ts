/**
 * 文件：tests/roundtable.test.ts —— L4 圆桌纯逻辑的单元测试
 *
 * 【怎么跑】npm test（tests/*.test.ts 会把本文件和其他测试一起跑）
 * 【为什么能直接测】lib/roundtable.ts 不读环境变量、不发请求、不 import 服务端模块，
 *   所以给它喂假数据就能把规则钉死，不需要起 dev server、也不会花任何 token。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRoundtable,
  planTurns,
  buildPrompt,
  instructionsFor,
  MAX_MODELS,
  MAX_ROUNDS,
  MAX_QUESTION_CHARS,
  MAX_PROMPT_CHARS,
  TURN_TEXT_LIMIT,
  type RoundtableTurn,
  type TurnPlan,
} from '../lib/roundtable.ts';

/** 假装「当前配好 key 的厂商清单」，避免测试依赖真实 .env.local */
const usable = [
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'compat', label: '兼容端点' },
  { id: 'tencent', label: '腾讯云' },
];
const labels = new Map(usable.map(u => [u.id, u.label]));

/** 造一条已完成的发言，少写重复字段 */
const turn = (over: Partial<RoundtableTurn> = {}): RoundtableTurn => ({
  id: 'turn-0',
  modelId: 'deepseek',
  modelLabel: 'DeepSeek',
  round: 1,
  stage: 'discuss',
  index: 0,
  text: '我认为应该先看依据。',
  status: 'done',
  ...over,
});

// ── parseRoundtable：请求体校验 ──────────────────────────────

test('正常请求：2 家 + 1 轮 + preset 原样保留', () => {
  const r = parseRoundtable({ models: ['deepseek', 'tencent'], rounds: 1, preset: 'translate' }, usable);
  assert.equal(r.ok, true);
  // mode 是新加的字段：不传时默认 discuss，老请求行为不变
  if (r.ok) assert.deepEqual(r.config, { models: ['deepseek', 'tencent'], rounds: 1, preset: 'translate', mode: 'discuss' });
});

test('不传 rounds 默认 1 轮，不传 preset 默认空字符串', () => {
  const r = parseRoundtable({ models: ['deepseek', 'compat'] }, usable);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.config.rounds, 1);
    assert.equal(r.config.preset, '');
  }
});

test('models 不是数组 / 少于 2 家 / 多于 3 家 都要挡下', () => {
  assert.equal(parseRoundtable({ models: 'deepseek' }, usable).ok, false);
  assert.equal(parseRoundtable({ models: ['deepseek'] }, usable).ok, false);
  assert.equal(parseRoundtable({ models: ['deepseek', 'compat', 'tencent', 'openai'] }, usable).ok, false);
  assert.equal(MAX_MODELS, 3);
});

test('重复选择同一家会去重，去重后不足 2 家仍拒绝', () => {
  const r = parseRoundtable({ models: ['deepseek', 'deepseek', 'compat'] }, usable);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.config.models, ['deepseek', 'compat']);
  assert.equal(parseRoundtable({ models: ['deepseek', 'deepseek'] }, usable).ok, false);
});

test('白名单：没配 key 或根本不存在的代号被拒绝', () => {
  assert.equal(parseRoundtable({ models: ['deepseek', 'openai'] }, usable).ok, false);
  assert.equal(parseRoundtable({ models: ['deepseek', '__fake__'] }, usable).ok, false);
  assert.equal(parseRoundtable({ models: ['deepseek', 42] }, usable).ok, false);
});

test('rounds 必须是 1~2 的整数，字符串 / 小数 / 0 / 3 都拒绝', () => {
  for (const rounds of [0, 3, 1.5, '2', null]) {
    assert.equal(parseRoundtable({ models: ['deepseek', 'compat'], rounds }, usable).ok, false);
  }
  assert.equal(MAX_ROUNDS, 2);
  assert.equal(parseRoundtable({ models: ['deepseek', 'compat'], rounds: 2 }, usable).ok, true);
});

// ── planTurns：展开成发言计划 ────────────────────────────────

test('1 轮 2 家 → 2 条讨论 + 1 条汇总，id 稳定且唯一', () => {
  const plans = planTurns({ models: ['deepseek', 'tencent'], rounds: 1, preset: '' }, labels);
  assert.equal(plans.length, 3);
  assert.deepEqual(plans.map(p => p.id), ['turn-0', 'turn-1', 'turn-2']);
  assert.deepEqual(plans.map(p => p.stage), ['discuss', 'discuss', 'summary']);
  assert.deepEqual(plans.map(p => p.round), [1, 1, 2]);
  assert.deepEqual(plans.map(p => p.index), [0, 1, 2]);
  assert.equal(plans[0]?.modelLabel, 'DeepSeek');
  assert.equal(plans[1]?.modelLabel, '腾讯云');
});

test('2 轮 3 家 → 7 条，汇总交给第一家且轮次是 3', () => {
  const plans = planTurns({ models: ['deepseek', 'compat', 'tencent'], rounds: 2, preset: '' }, labels);
  assert.equal(plans.length, 7);
  assert.deepEqual(plans.slice(0, 3).map(p => p.round), [1, 1, 1]);
  assert.deepEqual(plans.slice(3, 6).map(p => p.round), [2, 2, 2]);
  const last = plans[6];
  assert.equal(last?.stage, 'summary');
  assert.equal(last?.modelId, 'deepseek');
  assert.equal(last?.round, 3);
  assert.equal(new Set(plans.map(p => p.id)).size, plans.length);
});

// ── buildPrompt：构造下一位的输入 ───────────────────────────

test('没有先前发言时，prompt 只有本轮问题', () => {
  const p = buildPrompt('RAG 和微调的区别？', []);
  assert.equal(p, '【本轮问题】\nRAG 和微调的区别？');
});

test('只有 done 的发言才进上下文，且带上身份与轮次', () => {
  const p = buildPrompt('问题', [
    turn({ modelLabel: 'DeepSeek', round: 1, text: '先看依据' }),
    turn({ id: 'turn-1', status: 'streaming', text: '还没说完' }),
    turn({ id: 'turn-2', status: 'failed', text: '失败了' }),
    turn({ id: 'turn-3', status: 'done', text: '' }),
  ]);
  assert.ok(p.includes('【圆桌已有发言】'));
  assert.ok(p.includes('[DeepSeek · 第 1 轮]'));
  assert.ok(p.includes('先看依据'));
  assert.ok(!p.includes('还没说完'));
  assert.ok(!p.includes('失败了'));
});

test('汇总阶段的发言带「· 汇总」标记', () => {
  const p = buildPrompt('问题', [turn({ stage: 'summary', round: 2, text: '共识是没有共识' })]);
  assert.ok(p.includes('[DeepSeek · 第 2 轮 · 汇总]'));
});

test('问题与单条发言都会被截断，整段不超上限', () => {
  const longQ = '啊'.repeat(MAX_QUESTION_CHARS + 500);
  const p = buildPrompt(longQ, [turn({ text: '字'.repeat(TURN_TEXT_LIMIT + 500) })]);
  assert.ok(p.length <= MAX_PROMPT_CHARS);
  assert.ok(!p.includes('啊'.repeat(MAX_QUESTION_CHARS + 1)));
  assert.ok(!p.includes('字'.repeat(TURN_TEXT_LIMIT + 1)));
});

test('多条长发言叠加时，整段仍被 MAX_PROMPT_CHARS 兜住', () => {
  const many = Array.from({ length: 12 }, (_, i) => turn({
    id: `turn-${i}`,
    modelLabel: `模型${i}`,
    text: '内容'.repeat(500),
  }));
  const p = buildPrompt('问题', many);
  assert.ok(p.length <= MAX_PROMPT_CHARS);
});

// ── instructionsFor：阶段指令 ───────────────────────────────

const plan = (over: Partial<TurnPlan> = {}): TurnPlan => ({
  id: 'turn-0', modelId: 'deepseek', modelLabel: 'DeepSeek',
  round: 1, stage: 'discuss', index: 0, ...over,
});

test('第 1 轮 / 第 2 轮 / 汇总 拿到不同的过程指令', () => {
  assert.ok(instructionsFor(plan({ round: 1 }), '').includes('第 1 轮独立发言'));
  assert.ok(instructionsFor(plan({ round: 2 }), '').includes('第 2 轮回应'));
  assert.ok(instructionsFor(plan({ stage: 'summary', round: 3 }), '').includes('共识'));
  assert.ok(!instructionsFor(plan({ round: 1 }), '').includes('第 2 轮回应'));
});

test('角色风格与身份名会一起拼进指令', () => {
  const s = instructionsFor(plan({ modelLabel: '腾讯云' }), '请始终用英文回答');
  assert.ok(s.includes('请始终用英文回答'));
  assert.ok(s.includes('【你的身份】腾讯云'));
  assert.ok(s.indexOf('请始终用英文回答') < s.indexOf('第 1 轮独立发言'));
});
