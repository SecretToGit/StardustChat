/**
 * 文件：tests/pipeline.test.ts —— L4-B「分工指派」纯逻辑的单元测试
 *
 * 【怎么跑】npm test（和圆桌讨论的用例一起跑）
 * 【为什么能直接测】只 import lib/roundtable.ts 这个纯逻辑文件，
 *   不起 dev server、不读 .env.local、不花任何 token。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRoundtable,
  planPipelineTurns,
  buildPrompt,
  instructionsFor,
  PIPELINE_PHASES,
  type RoundtableTurn,
  type TurnPlan,
} from '../lib/roundtable.ts';

/** 假装「当前配好 key 的厂商清单」 */
const usable = [
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'compat', label: '兼容端点' },
  { id: 'tencent', label: '腾讯云' },
];
const labels = new Map(usable.map(u => [u.id, u.label]));

/** 造一个计划，少写重复字段 */
const plan = (over: Partial<TurnPlan> = {}): TurnPlan => ({
  id: 'turn-0', modelId: 'deepseek', modelLabel: 'DeepSeek',
  round: 1, stage: 'discuss', index: 0, ...over,
});

// ── parseRoundtable：模式校验 ────────────────────────────────

test('不传 mode 默认 discuss，传 pipeline 则原样保留', () => {
  const a = parseRoundtable({ models: ['deepseek', 'tencent'] }, usable);
  const b = parseRoundtable({ models: ['deepseek', 'tencent'], mode: 'pipeline' }, usable);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  if (a.ok) assert.equal(a.config.mode, 'discuss');
  if (b.ok) assert.equal(b.config.mode, 'pipeline');
});

test('mode 传了非法值要明确拒绝，不能静默兜底成 discuss', () => {
  for (const mode of ['magic', null, 1, [], {}]) {
    const r = parseRoundtable({ models: ['deepseek', 'tencent'], mode }, usable);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /编排模式/);
  }
});

// ── planPipelineTurns：三阶段计划 ────────────────────────────

test('固定三阶段：起草 → 审校 → 定稿，id/round/index 连续', () => {
  const plans = planPipelineTurns({ models: ['deepseek', 'tencent'], rounds: 1, preset: '', mode: 'pipeline' }, labels);
  assert.equal(plans.length, PIPELINE_PHASES.length);
  assert.deepEqual(plans.map(p => p.phase), ['起草', '审校', '定稿']);
  assert.deepEqual(plans.map(p => p.id), ['turn-0', 'turn-1', 'turn-2']);
  assert.deepEqual(plans.map(p => p.round), [1, 2, 3]);
  assert.deepEqual(plans.map(p => p.index), [0, 1, 2]);
  // 全都是 discuss：不能触发「共识 / 分歧 / 待确认」的汇总样式
  assert.deepEqual(plans.map(p => p.stage), ['discuss', 'discuss', 'discuss']);
});

test('3 家时各阶段分给不同厂商；2 家时第 3 阶段循环回第 1 家', () => {
  const three = planPipelineTurns({ models: ['deepseek', 'compat', 'tencent'], preset: '', rounds: 1 }, labels);
  assert.deepEqual(three.map(p => p.modelId), ['deepseek', 'compat', 'tencent']);
  const two = planPipelineTurns({ models: ['deepseek', 'tencent'], preset: '', rounds: 1 }, labels);
  assert.deepEqual(two.map(p => p.modelId), ['deepseek', 'tencent', 'deepseek']);
  assert.equal(two[1]?.modelLabel, '腾讯云');
});

// ── instructionsFor：三阶段指令确实不同 ──────────────────────

test('三个阶段的指令各不相同，且都点明自己负责哪道工序', () => {
  const a = instructionsFor(plan({ phase: '起草' }), '');
  const b = instructionsFor(plan({ phase: '审校' }), '');
  const c = instructionsFor(plan({ phase: '定稿' }), '');
  assert.ok(a.includes('起草'));
  assert.ok(b.includes('审校') && b.includes('不要重写全文'));
  assert.ok(c.includes('定稿') && c.includes('最终成品'));
  assert.equal(new Set([a, b, c]).size, 3);
});

test('没有 phase 的旧计划仍走圆桌指令，分工指令不会串进讨论', () => {
  const s = instructionsFor(plan({ round: 1 }), '请始终用英文回答');
  assert.ok(s.includes('第 1 轮独立发言'));
  assert.ok(!s.includes('工序'));
  assert.ok(s.includes('请始终用英文回答'));
});

test('分工模式也能叠加角色风格，身份里写明阶段', () => {
  const s = instructionsFor(plan({ phase: '审校', modelLabel: '腾讯云' }), '请简洁');
  assert.ok(s.startsWith('请简洁'));
  assert.ok(s.includes('腾讯云') && s.includes('「审校」'));
});

// ── buildPrompt：后一阶段看得到前一阶段产物 ──────────────────

test('前序阶段产出会拼进下一位的输入，且带上发言者标签', () => {
  const prior: RoundtableTurn[] = [{
    ...plan({ phase: '起草' }), text: '初稿：建议先学上下文工程。', status: 'done',
  }];
  const p = buildPrompt('AI 应用工程师先学什么？', prior);
  assert.ok(p.includes('【本轮问题】'));
  assert.ok(p.includes('【圆桌已有发言】')); // 沿用同一份纯函数，标签不改
  assert.ok(p.includes('初稿：建议先学上下文工程。'));
});
