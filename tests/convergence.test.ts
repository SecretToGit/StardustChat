/**
 * 文件：tests/convergence.test.ts —— ②「辩论收敛 / 分歧矩阵」纯逻辑的单元测试
 *
 * 【怎么跑】npm test（和其它用例一起跑）
 * 【为什么能直接测】只 import lib/convergence.ts 这个纯函数文件，
 *   不起 dev server、不读 .env.local、不花任何 token。
 * 【这里在验什么】一半验「读」的解析规则（写指令在 lib/roundtable.ts 的
 *   SUMMARY_INSTRUCTIONS），一半验从发言块推导收敛轨迹的口径是否诚实。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConvergence,
  convergenceFromTurns,
  convergenceMarkdown,
  stripConvergenceBlock,
  CONVERGENCE_MARKER,
  MAX_CONVERGENCE_ITEMS,
  MAX_CLAIM_CHARS,
  type ConvergenceReport,
} from '../lib/convergence.ts';
import { instructionsFor, type TurnPlan, type RoundtableTurn } from '../lib/roundtable.ts';

/** 假装三家模型参加（显示名，和 buildPrompt 里的 [模型名 · 第 N 轮] 一致） */
const names = ['DeepSeek', '腾讯云', '兼容端点'];

/** 造一段汇总正文：自然语言三部分 + 结构化清单 */
function summary(checklist: string): string {
  return [
    '## 共识',
    '大家都认为要先做缓存。',
    '## 分歧',
    '在过期策略上意见不一。',
    '## 待确认',
    '需要再查一下命中率。',
    '',
    CONVERGENCE_MARKER,
    checklist,
  ].join('\n');
}

/** 造一个发言块，少写重复字段 */
const turn = (over: Partial<RoundtableTurn> = {}): RoundtableTurn => ({
  id: 'turn-0', modelId: 'deepseek', modelLabel: 'DeepSeek',
  round: 1, stage: 'discuss', index: 0, text: '先给结论', status: 'done',
  ...over,
});

// ── 协议两头一致 ────────────────────────────────────────────

test('汇总指令要求输出的标记，正是解析器认的标记', () => {
  // 一处约定、两处实现：写指令在 lib/roundtable.ts，读解析在 lib/convergence.ts。
  // 这条用例保证以后有人改了其中一半，npm test 会立刻报错。
  const plan: TurnPlan = {
    id: 'turn-2', modelId: 'deepseek', modelLabel: 'DeepSeek',
    round: 2, stage: 'summary', index: 2,
  };
  const instructions = instructionsFor(plan, '');
  assert.ok(instructions.includes(CONVERGENCE_MARKER));
  assert.ok(instructions.includes('共识 |'));
  assert.ok(instructions.includes('分歧 |'));
  assert.ok(instructions.includes('待确认 |'));
});

// ── parseConvergence：协议解析 ───────────────────────────────

test('三类条目都能解析，counts 与 items 长度一致', () => {
  const r = parseConvergence(summary([
    '共识 | 先做缓存再谈优化',
    '分歧 | 过期策略用 TTL 还是 LRU | DeepSeek,腾讯云 | 兼容端点',
    '待确认 | 命中率数据来自哪里',
  ].join('\n')), names);
  assert.ok(r);
  assert.deepEqual(r.counts, { consensus: 1, divergence: 1, pending: 1 });
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.participants, names);
});

test('分歧矩阵按 participants 顺序填格子，未表态如实留白', () => {
  const r = parseConvergence(summary([
    '分歧 | 是否引入第三方服务 | DeepSeek | 腾讯云',
  ].join('\n')), names);
  assert.ok(r);
  assert.equal(r.matrix.length, 1);
  assert.equal(r.matrix[0].topic, '是否引入第三方服务');
  // 列顺序 = DeepSeek / 腾讯云 / 兼容端点
  assert.deepEqual(r.matrix[0].cells, ['甲', '乙', '未表态']);
});

test('多个分歧议题各成一行，阵营互不影响', () => {
  const r = parseConvergence(summary([
    '分歧 | 议题一 | DeepSeek | 腾讯云',
    '分歧 | 议题二 | 兼容端点 | DeepSeek,腾讯云',
  ].join('\n')), names);
  assert.ok(r);
  assert.equal(r.matrix.length, 2);
  assert.deepEqual(r.matrix[0].cells, ['甲', '乙', '未表态']);
  assert.deepEqual(r.matrix[1].cells, ['乙', '乙', '甲']);
});

test('白名单：编造的模型名与「无明确反方」占位词都被丢掉', () => {
  // 「无明确反方」来自一次真实请求的汇总输出：模型找不到反方时会写占位词，
  // 它不在 participants 里，必须被剔除，不能因此生成一张假的分歧矩阵。
  const r = parseConvergence(summary([
    '分歧 | 议题 | 不存在的模型 | 另一个幽灵',
    '分歧 | 默认顺序应否为先搜索 | DeepSeek,腾讯云 | 无明确反方',
    '共识 | 这条仍然保留',
  ].join('\n')), names);
  assert.ok(r);
  assert.equal(r.counts.divergence, 0);
  assert.equal(r.matrix.length, 0);
  assert.equal(r.counts.consensus, 1);
});

test('同一家不会同时站两方：乙方里与甲方重复的名字被剔除', () => {
  const r = parseConvergence(summary([
    '分歧 | 议题 | DeepSeek,腾讯云 | DeepSeek,兼容端点',
  ].join('\n')), names);
  assert.ok(r);
  const d = r.items.find(i => i.kind === 'divergence');
  assert.ok(d && d.kind === 'divergence');
  assert.deepEqual(d.camps, [['DeepSeek', '腾讯云'], ['兼容端点']]);
  assert.deepEqual(r.matrix[0].cells, ['甲', '甲', '乙']);
});

test('写严格、读宽松：全角竖线、项目符号、全角逗号都能容错', () => {
  const r = parseConvergence(summary([
    '- 共识 ｜ 大家都同意先缓存',
    '* 分歧 ｜ 议题 ｜ DeepSeek、腾讯云 ｜ 兼容端点',
  ].join('\n')), names);
  assert.ok(r);
  assert.equal(r.counts.consensus, 1);
  assert.equal(r.counts.divergence, 1);
  assert.deepEqual(r.matrix[0].cells, ['甲', '甲', '乙']);
});

test('坏行逐条跳过，不拖累其它正确结论', () => {
  const r = parseConvergence(summary([
    '共识 | 正常的一条',
    '分歧 | 少写了阵营',
    '分歧 | 议题 | 幽灵 | 兼容端点',
    '共识 |',
    '随便一句自然语言',
    '待确认 | 也正常',
  ].join('\n')), names);
  assert.ok(r);
  assert.deepEqual(r.counts, { consensus: 1, divergence: 0, pending: 1 });
});

test('同类型同文本去重，总条数不超过上限', () => {
  const lines = [
    '共识 | 重复结论',
    '共识 | 重复结论',
    ...Array.from({ length: 20 }, (_, i) => `待确认 | 第 ${i} 条`),
  ];
  const r = parseConvergence(summary(lines.join('\n')), names);
  assert.ok(r);
  assert.equal(r.counts.consensus, 1);
  assert.equal(r.items.length, MAX_CONVERGENCE_ITEMS);
});

test('单条文本超长时截断，不整条丢弃', () => {
  const r = parseConvergence(summary(`共识 | ${'长'.repeat(300)}`), names);
  assert.ok(r);
  const c = r.items.find(i => i.kind === 'consensus');
  assert.ok(c && c.kind === 'consensus');
  assert.equal(c.claim.length, MAX_CLAIM_CHARS);
});

test('旧格式 / 汇总失败（没有标记）返回 null，不造假矩阵', () => {
  assert.equal(parseConvergence('## 共识\n大家都同意。\n## 分歧\n某处不一致。', names), null);
  assert.equal(parseConvergence('', names), null);
  assert.equal(parseConvergence(CONVERGENCE_MARKER + '\n这里全是说明文字', names), null);
});

// ── stripConvergenceBlock：展示正文里剥掉机器协议 ───────────

test('stripConvergenceBlock 去掉清单段，没找到标记时原样返回', () => {
  const text = summary('共识 | 一条结论');
  const stripped = stripConvergenceBlock(text);
  assert.ok(!stripped.includes(CONVERGENCE_MARKER));
  assert.ok(!stripped.includes('分歧 |'));
  assert.ok(stripped.includes('## 共识'));
  assert.equal(stripConvergenceBlock('普通发言正文'), '普通发言正文');
});

// ── convergenceFromTurns：从发言块推导收敛轨迹 ──────────────

test('从 turns 自己推 participants，不依赖 metadata 的英文代号', () => {
  const turns = [
    turn({ index: 0, modelLabel: 'DeepSeek' }),
    turn({ index: 1, modelLabel: '腾讯云' }),
    turn({ index: 2, stage: 'summary', round: 2, modelLabel: 'DeepSeek',
      text: summary('分歧 | 议题 | DeepSeek | 腾讯云') }),
  ];
  const r = convergenceFromTurns(turns);
  assert.ok(r);
  assert.deepEqual(r.participants, ['DeepSeek', '腾讯云']);
  assert.equal(r.rounds, 1);
  assert.equal(r.laterTurns, 0);
  assert.deepEqual(r.matrix[0].cells, ['甲', '乙']);
});

test('第 2 轮的显式收敛信号被如实计数，但不宣称「已收敛」', () => {
  const turns = [
    turn({ index: 0, modelLabel: 'DeepSeek', round: 1 }),
    turn({ index: 1, modelLabel: '腾讯云', round: 1 }),
    turn({ index: 2, modelLabel: 'DeepSeek', round: 2, text: '我同意对方的判断，修正我的第一点。' }),
    turn({ index: 3, modelLabel: '腾讯云', round: 2, text: '已被说服，撤回原说法。' }),
    turn({ index: 4, stage: 'summary', round: 3, modelLabel: 'DeepSeek',
      text: summary([
        '共识 | 大家都同意先缓存',
        '分歧 | 过期策略 | DeepSeek | 腾讯云',
      ].join('\n')) }),
  ];
  const r = convergenceFromTurns(turns);
  assert.ok(r);
  assert.equal(r.rounds, 2);
  assert.equal(r.laterTurns, 2);
  assert.ok(r.signals.includes('同意'));
  assert.ok(r.signals.includes('已被说服'));
  assert.ok(r.signals.includes('撤回'));
  // 汇总块本身不参与信号统计（它不算「第 2 轮回应」）
  assert.equal(r.signals.includes('收敛'), false);
});

test('汇总还在流式生成 / 失败 / 分工指派时都返回 null', () => {
  const checklist = summary('共识 | 一条结论');
  assert.equal(convergenceFromTurns([turn({ stage: 'summary', status: 'streaming', text: checklist })]), null);
  assert.equal(convergenceFromTurns([turn({ stage: 'summary', status: 'failed', text: '' })]), null);
  // 分工指派：三块都带 phase、没有 summary 块
  assert.equal(convergenceFromTurns([
    turn({ index: 0, phase: '起草' }), turn({ index: 1, phase: '审校' }), turn({ index: 2, phase: '定稿' }),
  ]), null);
  // 有汇总块但正文是旧格式
  assert.equal(convergenceFromTurns([turn({ stage: 'summary', text: '## 共识\n大家都同意' })]), null);
});

test('显式传 participants 时以传入顺序为列顺序', () => {
  const r = convergenceFromTurns(
    [turn({ stage: 'summary', text: summary('分歧 | 议题 | 兼容端点 | 腾讯云') })],
    ['腾讯云', '兼容端点'],
  );
  assert.ok(r);
  assert.deepEqual(r.matrix[0].cells, ['乙', '甲']);
});

// ── convergenceMarkdown：导出与界面同源 ─────────────────────

test('导出文档含矩阵表、共识、待确认与收敛轨迹', () => {
  const r = parseConvergence(summary([
    '共识 | 大家都同意先缓存',
    '分歧 | 过期策略 | DeepSeek | 腾讯云',
    '待确认 | 命中率数据来源',
  ].join('\n')), names);
  assert.ok(r);
  const md = convergenceMarkdown(r);
  assert.ok(md.includes('### 辩论收敛 / 分歧矩阵'));
  assert.ok(md.includes('| 议题 | DeepSeek | 腾讯云 | 兼容端点 |'));
  assert.ok(md.includes('| 过期策略 | 甲 | 乙 | 未表态 |'));
  assert.ok(md.includes('- 大家都同意先缓存'));
  assert.ok(md.includes('- 命中率数据来源'));
  assert.ok(md.includes('仅 1 轮独立发言'));
});

test('2 轮时轨迹如实写「第 2 轮完成 N 块」并列出信号', () => {
  const r: ConvergenceReport = {
    ...(parseConvergence(summary('共识 | 一条结论'), names) as ConvergenceReport),
    rounds: 2, laterTurns: 2, signals: ['同意', '撤回'],
  };
  const md = convergenceMarkdown(r);
  assert.ok(md.includes('第 2 轮完成 2 块交叉回应'));
  assert.ok(md.includes('显式收敛信号 2 个：同意 / 撤回'));
  assert.ok(md.includes('本场没有列出分歧议题'));
  assert.ok(!md.includes('仅 1 轮独立发言'));
});

test('导出闭环：正文剥掉机器协议，结构化段用同一份清单补回矩阵', () => {
  // buildMarkdown() 的两步在这里用纯函数还原：先 strip 给人读的正文，
  // 再用 convergenceFromTurns + convergenceMarkdown 补回人能读的表格。
  // 锁住「协议原文不会漏进导出文档、但矩阵信息也不会丢」这个闭环。
  const text = summary([
    '共识 | 大家都同意先缓存',
    '分歧 | 过期策略 | DeepSeek | 腾讯云',
    '待确认 | 命中率数据来源',
  ].join('\n'));
  const body = stripConvergenceBlock(text).trim();
  assert.ok(body.includes('## 共识'));
  assert.ok(!body.includes(CONVERGENCE_MARKER));
  assert.ok(!body.includes('分歧 | 过期策略'));

  const turns = [
    turn({ id: 't0', index: 0 }),
    turn({ id: 't1', index: 1, modelId: 'tencent', modelLabel: '腾讯云' }),
    turn({ id: 't2', index: 2, round: 2, stage: 'summary', text }),
  ];
  const report = convergenceFromTurns(turns);
  assert.ok(report);
  assert.deepEqual(report.participants, ['DeepSeek', '腾讯云']);
  const md = convergenceMarkdown(report);
  assert.ok(md.includes('### 辩论收敛 / 分歧矩阵'));
  assert.ok(md.includes('| 过期策略 | 甲 | 乙 |'));
  assert.ok(!md.includes(CONVERGENCE_MARKER));
  assert.ok(!md.includes('分歧 | 过期策略'));
});
