/**
 * ============================================================
 * 文件：lib/convergence.ts —— ②「辩论收敛 / 分歧矩阵」的纯逻辑层
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 圆桌讨论本来就有一次「汇总」发言，要求模型写出共识 / 分歧 / 待确认。
 * 但那是一段自然语言，散在一张卡片里：你能读到「两家在 X 上有分歧」，
 * 却看不出「哪几家站甲方、哪几家站乙方」，也没法追踪第 2 轮有没有收敛。
 *
 * 本文件把汇总发言里的一段「结构化收敛清单」解析成真正的**分歧矩阵**：
 *   行 = 有争议的议题，列 = 参与的模型，格子 = 甲方 / 乙方 / 未表态。
 * 再补上共识清单、待确认清单，以及「第 2 轮出现了哪些收敛信号」。
 *
 * 【为什么立场不让前端自己判断】
 * 从中文发言里猜「谁支持谁反对」非常不可靠，猜错了界面就是一份假矩阵。
 * 所以判定权交给**汇总人**：它读过全部发言（buildPrompt 会把它们拼进输入），
 * 由它按约定格式写明每个议题的两方阵营；本文件只做解析、白名单校验和排版。
 * 换句话说：立场是模型给出的「证词」，纯逻辑负责验它是不是伪造的、格式对不对。
 *
 * 【和汇总指令的协议】
 * lib/roundtable.ts 的 SUMMARY_INSTRUCTIONS 要求汇总人另起一段输出：
 *   【结构化收敛清单】
 *   共识 | 大家一致认同的一条结论
 *   分歧 | 有争议的那个议题 | 甲方模型名,模型名 | 乙方模型名,模型名
 *   待确认 | 仍需查证的一条事项
 * 一处约定、两处实现：指令是「写」的那一半，本文件是「读」的那一半，
 * tests/convergence.test.ts 拿假文本两头验，改协议时不会只改一边。
 *
 * 【为什么写成纯函数】
 * 不读环境变量、不碰 API key、不发请求、不依赖服务端模块。
 * 服务端一行都不用改（清单只是汇总发言的正文），界面组件、导出文档、
 * 单元测试全部 import 同一份，看到的矩阵永远是同一个。
 *
 * 【老消息怎么办】
 * 升级前存下的圆桌消息、汇总失败的消息、以及分工指派（没有汇总块）的消息，
 * 都解析不出清单。这时返回 null，界面明确说「不适用 / 旧格式」，
 * 不拿自然语言硬凑一份假矩阵 —— 和证据卡、预算预演对圆桌的处理一致。
 */

// import type 只借「形状」，编译后整行被擦掉，不会把别的文件打包进来。
import type { RoundtableTurn } from '@/lib/roundtable';

// ── 协议常量：写指令和读解析共用的那几个词 ──────────────────

/** 清单段的起始标记。汇总人必须原样输出它，解析时靠它定位 */
export const CONVERGENCE_MARKER = '【结构化收敛清单】';
/** 三类条目的固定前缀 */
export const CONSENSUS_TAG = '共识';
export const DIVERGENCE_TAG = '分歧';
export const PENDING_TAG = '待确认';
/**
 * 成本 / 版面防线：清单最多 12 条、单条文本最多 160 字符。
 * 汇总人已被指令限制在「各 4 条 / 每条 60 字」，这里是客户端侧的第二道，
 * 防止伪造的 localStorage 数据把界面撑爆（请求体与本地存储都不可信）。
 */
export const MAX_CONVERGENCE_ITEMS = 12;
export const MAX_CLAIM_CHARS = 160;

/**
 * 第 2 轮回应里出现的「显式收敛信号」词表。
 * 【为什么只叫信号、不叫结论】
 * 光凭几个词不能断言「分歧已解决」，所以界面只会说「检测到 N 个收敛信号」，
 * 并把命中的词列出来让人自己核对，不会写「已收敛」这种过头话。
 * 启发式但诚实：它是对原文事实的计数，不是对语义的猜测。
 */
const CONVERGENCE_SIGNALS = [
  '已被说服', '被说服', '我同意', '同意', '认同',
  '接受修正', '修正我的', '我改变', '撤回', '收敛',
] as const;

// ── 类型：只是给编辑器看的「形状说明」 ──────────────────────

/** 清单里的一条。用 kind 区分三类，TS 会帮忙检查「只有分歧才有 camps」 */
export type ConvergenceItem =
  | { kind: 'consensus'; claim: string }
  | { kind: 'divergence'; topic: string; camps: [string[], string[]] }
  | { kind: 'pending'; claim: string };

/** 矩阵一个格子的立场。'未表态' 表示汇总人没把这家列进任一阵营 */
export type Stance = '甲' | '乙' | '未表态';

/** 矩阵一行：议题 + 与 participants 下标一一对应的立场数组 */
export type MatrixRow = { topic: string; cells: Stance[] };

/**
 * 一份完整的收敛报告。
 * items 是原始清单，matrix 是由其中的分歧条目推导出的二维表，
 * 两者同源：界面显示「共识 2 · 分歧 1 · 待确认 1」时，数字就是 items 的长度。
 */
export type ConvergenceReport = {
  /** 参与模型显示名，顺序 = 发言顺序，也是矩阵的列顺序 */
  participants: string[];
  items: ConvergenceItem[];
  matrix: MatrixRow[];
  counts: { consensus: number; divergence: number; pending: number };
  /** 讨论了几轮（不含汇总块），从发言块自己推出来，不信 metadata */
  rounds: number;
  /** 第 2 轮及以后成功完成的发言块数；为 0 说明没做交叉回应 */
  laterTurns: number;
  /** 第 2 轮发言里命中的显式收敛信号（去重后按词表顺序） */
  signals: string[];
};

// ── 小工具 ──────────────────────────────────────────────────

/**
 * cleanLine(line)：洗掉模型偶尔仍会加上的 Markdown 项目符号 / 加粗。
 * 指令已要求「不要加编号、项目符号」，但解析层再兜一层更稳，
 * 这也是「协议要能被容错地读」的常规做法：写严格、读宽松。
 */
function cleanLine(line: string): string {
  return line
    .trim()
    .replace(/^[-*+•]\s*/, '')
    .replace(/^\d+[.、)]\s*/, '')
    .replace(/\*\*/g, '')
    .trim();
}

/** 把「A,B」「A、B」「A，B」都切成干净的名字数组 */
function splitNames(raw: string): string[] {
  return raw
    .split(/[,，、;；]/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * stripConvergenceBlock(text)：把清单段从「给人看的正文」里去掉。
 *
 * 为什么需要：汇总卡片用 Markdown 渲染整段 text，如果原样显示，
 * 用户会在自然语言结论下面又看到一堆 `分歧 | ... | ...` 的机器协议文本。
 * 界面会用本函数剥掉它，再由 ConvergenceView 单独渲染成矩阵。
 * 导出文档同理：正文剥掉、末尾追加结构化的收敛段（convergenceMarkdown）。
 * 没找到标记时原样返回，所以普通发言块调用它完全无害。
 */
export function stripConvergenceBlock(text: string): string {
  const at = text.indexOf(CONVERGENCE_MARKER);
  return at < 0 ? text : text.slice(0, at).trimEnd();
}

/** 只取清单段（含标记之后的所有行），找不到返回空字符串 */
function checklistOf(text: string): string {
  const at = text.indexOf(CONVERGENCE_MARKER);
  return at < 0 ? '' : text.slice(at + CONVERGENCE_MARKER.length);
}

/**
 * clampClaim(text)：单条文本上限 + 去掉可能混进来的竖线残留。
 * 截断而不是整条丢弃：宁可显示半句，也别因为一条超长就把整份矩阵弄没。
 */
function clampClaim(text: string, maxChars = MAX_CLAIM_CHARS): string {
  return text.replace(/\|/g, ' ').trim().slice(0, maxChars);
}

// ── 核心解析 ────────────────────────────────────────────────

/**
 * parseConvergence(summaryText, participants)：把清单文本变成结构化条目。
 *
 * 【participants 是白名单】
 * 阵营里写的名字必须确实出现在参与模型里（用显示名比对）。
 * 汇总人可能随口编一个模型名，或写错字，这些名字一律丢掉；
 * 两阵营都清空、或两边有交集（同一家不可能同时站两方）时该行作废。
 * 这样界面上的每个格子都对应一个真实存在的参与者，不会出现幽灵列。
 *
 * 【坏行怎么处理】
 * 逐行独立解析，坏行跳过而不是整段失败 —— 模型漏写一个竖线，
 * 不该让另外 5 条正确结论一起消失。全部行都坏 / 没有标记 → 返回 null，
 * 让界面明确显示「旧格式」，而不是渲染一张空矩阵。
 */
export function parseConvergence(
  summaryText: string,
  participants: string[],
  maxItems = MAX_CONVERGENCE_ITEMS,
  claimChars = MAX_CLAIM_CHARS,
): ConvergenceReport | null {
  if (typeof summaryText !== 'string' || !summaryText.includes(CONVERGENCE_MARKER)) return null;
  const known = new Set(participants);
  const items: ConvergenceItem[] = [];
  // 去重键：同类型 + 同主文本只留一条，防止模型把同一结论写两遍
  const seen = new Set<string>();

  for (const rawLine of checklistOf(summaryText).split(/\r?\n/)) {
    if (items.length >= maxItems) break;
    const line = cleanLine(rawLine);
    if (!line) continue;
    // 用半角竖线切分；全角竖线也顺手兼容（模型常把标点写成全角）
    const parts = line.split(/[|｜]/).map(s => s.trim());
    const tag = parts[0];

    if (tag === CONSENSUS_TAG || tag === PENDING_TAG) {
      const claim = clampClaim(parts[1] ?? '', claimChars);
      if (!claim || parts.length < 2) continue;
      const key = `${tag}:${claim}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ kind: tag === CONSENSUS_TAG ? 'consensus' : 'pending', claim });
      continue;
    }

    if (tag === DIVERGENCE_TAG) {
      const topic = clampClaim(parts[1] ?? '', claimChars);
      if (!topic || parts.length < 4) continue;
      // 甲方先收，乙方再剔除与甲方重复的，保证一家只有一个立场
      const a = splitNames(parts[2] ?? '').filter(n => known.has(n));
      const b = splitNames(parts[3] ?? '').filter(n => known.has(n) && !a.includes(n));
      if (a.length === 0 || b.length === 0) continue;
      const key = `${tag}:${topic}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ kind: 'divergence', topic, camps: [a, b] });
    }
    // 其它前缀（自然语言、小标题）直接忽略：清单段里也可能混着说明文字
  }

  if (items.length === 0) return null;
  return assemble(items, participants);
}

/**
 * assemble(items, participants, extra?)：把条目组装成完整报告。
 * 解析与「从发言块推导轨迹」两条入口最后都汇总到这里，
 * 所以 matrix / counts 的计算只有一份，不会出现界面与导出口径不一致。
 */
function assemble(
  items: ConvergenceItem[],
  participants: string[],
  extra: { rounds?: number; laterTurns?: number; signals?: string[] } = {},
): ConvergenceReport {
  const divergences = items.filter(
    (i): i is Extract<ConvergenceItem, { kind: 'divergence' }> => i.kind === 'divergence',
  );
  // 每一行按 participants 的顺序填格子，列顺序因此永远等于发言顺序
  const matrix: MatrixRow[] = divergences.map(d => ({
    topic: d.topic,
    cells: participants.map(p =>
      d.camps[0].includes(p) ? '甲' : d.camps[1].includes(p) ? '乙' : '未表态',
    ),
  }));
  return {
    participants,
    items,
    matrix,
    counts: {
      consensus: items.filter(i => i.kind === 'consensus').length,
      divergence: divergences.length,
      pending: items.filter(i => i.kind === 'pending').length,
    },
    rounds: extra.rounds ?? 0,
    laterTurns: extra.laterTurns ?? 0,
    signals: extra.signals ?? [],
  };
}

// ── 从一条圆桌消息的所有发言块出发 ─────────────────────────

/**
 * convergenceFromTurns(turns, participants?)：界面 / 导出的一站式入口。
 *
 * 【participants 怎么来】
 * 不传时按 index 顺序收集「非汇总块」的 modelLabel 并去重 —— 这正是发言顺序，
 * 和 planTurns 生成的时间线一致。之所以不信 metadata.models：那是英文代号，
 * 而清单协议用的是显示名，两边对不上会让白名单把所有阵营都判成伪造。
 *
 * 【收敛轨迹怎么算（诚实版）】
 * rounds     = 非汇总块里最大的 round（1 或 2）
 * laterTurns = round >= 2 且 status==='done' 的发言块数
 * signals    = 第 2 轮完成的发言里命中的显式信号词（去重）
 * 只有 1 轮时界面会写「未做交叉回应，无从验证收敛」，
 * 2 轮时也不会断言「已收敛」，只列出信号与剩余分歧条数让人自己判断。
 *
 * 【为什么只认 done 的汇总块】
 * 汇总还在流式生成时清单是半截的，解析出来会是一张残缺矩阵，
 * 等它写完（status === 'done'）再显示，用户看到的一次就是完整的。
 */
export function convergenceFromTurns(
  turns: RoundtableTurn[],
  participants?: string[],
  maxItems = MAX_CONVERGENCE_ITEMS,
  claimChars = MAX_CLAIM_CHARS,
): ConvergenceReport | null {
  const discuss = turns.filter(t => t.stage !== 'summary');
  const names = participants?.length
    ? participants
    : [...new Set(discuss.map(t => t.modelLabel).filter(Boolean))];
  const summary = turns.find(t => t.stage === 'summary' && t.status === 'done' && t.text.trim());
  if (!summary) return null;

  const parsed = parseConvergence(summary.text, names, maxItems, claimChars);
  if (!parsed) return null;

  const rounds = discuss.length ? Math.max(...discuss.map(t => t.round)) : 0;
  const later = discuss.filter(t => t.round >= 2 && t.status === 'done');
  const laterText = later.map(t => t.text).join('\n');
  const signals = CONVERGENCE_SIGNALS.filter(s => laterText.includes(s));

  // 用 assemble 重算一遍，把轨迹字段并进同一份报告结构
  return assemble(parsed.items, names, { rounds, laterTurns: later.length, signals });
}

// ── 导出成 Markdown ────────────────────────────────────────

/**
 * convergenceMarkdown(report)：把矩阵写进导出的 .md 文档。
 * 界面用表格渲染，文档用 Markdown 表格，数据源都是同一个 report.matrix，
 * 所以「屏幕上看到的」和「文件里带走的」不会出现内容分歧。
 * 自带 ### 小标题，调用方直接 push 一段即可。
 */
export function convergenceMarkdown(report: ConvergenceReport): string {
  const { counts, participants, matrix, items, rounds, laterTurns, signals } = report;
  const lines: string[] = [
    '### 辩论收敛 / 分歧矩阵',
    '',
    `> 共识 ${counts.consensus} · 分歧 ${counts.divergence} · 待确认 ${counts.pending} · 讨论 ${rounds} 轮 · 第 2 轮完成 ${laterTurns} 块`,
    '',
  ];

  if (matrix.length > 0) {
    lines.push('| 议题 | ' + participants.join(' | ') + ' |');
    lines.push('|' + Array(participants.length + 1).fill('---').join('|') + '|');
    for (const row of matrix) {
      lines.push('| ' + row.topic.replace(/\|/g, ' ') + ' | ' + row.cells.join(' | ') + ' |');
    }
    lines.push('');
    lines.push('> 甲 / 乙 为汇总人判定的两方阵营，未表态表示这家没被列入该议题的任一阵营。', '');
  } else {
    lines.push('本场没有列出分歧议题。', '');
  }

  const consensus = items.filter(
    (i): i is Extract<ConvergenceItem, { kind: 'consensus' }> => i.kind === 'consensus',
  );
  if (consensus.length) {
    lines.push('**共识**', '');
    consensus.forEach(i => lines.push(`- ${i.claim}`));
    lines.push('');
  }
  const pending = items.filter(
    (i): i is Extract<ConvergenceItem, { kind: 'pending' }> => i.kind === 'pending',
  );
  if (pending.length) {
    lines.push('**待确认**', '');
    pending.forEach(i => lines.push(`- ${i.claim}`));
    lines.push('');
  }

  // 收敛轨迹：只陈述可数的事实，不替用户下「已收敛」的结论
  lines.push('**收敛轨迹**', '');
  lines.push(
    rounds < 2
      ? '- 仅 1 轮独立发言，没有交叉回应，无从验证分歧是否收敛。'
      : `- 第 2 轮完成 ${laterTurns} 块交叉回应；当前仍列出 ${counts.divergence} 条分歧、${counts.pending} 条待确认。`,
  );
  lines.push(
    signals.length
      ? `- 显式收敛信号 ${signals.length} 个：${signals.join(' / ')}（只是原文命中词，需自行核对语境）。`
      : '- 未检测到显式收敛信号词。',
  );
  return lines.join('\n').trimEnd();
}
