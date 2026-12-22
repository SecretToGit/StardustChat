'use client';

/**
 * ============================================================
 * 文件：components/convergence.tsx —— ②「辩论收敛 / 分歧矩阵」展示卡
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 圆桌讨论的最后有一块「汇总」发言，除了自然语言结论，还按约定格式附了
 * 一段「结构化收敛清单」。本组件把它变成可折叠的**分歧矩阵**：
 *   行 = 有争议的议题，列 = 参与的模型，格子 = 甲方 / 乙方 / 未表态。
 * 另外列出共识、待确认，以及「第 2 轮出现了哪些收敛信号」。
 *
 * 【立场从哪来，为什么可信】
 * 不从中文发言里猜「谁支持谁」——那种启发式猜错了就是一份假矩阵。
 * 立场是**汇总人**写的（它读过全部发言），lib/convergence.ts 的
 * parseConvergence() 只做解析与白名单校验：阵营里的名字必须真是参与模型，
 * 编造名 / 「无明确反方」之类占位词一律丢弃。所以格子不会指向幽灵模型。
 *
 * 【为什么用 <details> 而不是 useState】
 * 和 evidence.tsx / context-preview.tsx 一个理由：原生折叠自带键盘与读屏语义，
 * 不需要再往页面里加状态。本组件只接收 parts，不读写 useChat 的 messages / status。
 *
 * 【不适用的情况要明说，不能留白让人以为功能漏了】
 *   - 分工指派（有 phase）：按工序出成品，没有汇总块 → 显示「不生成分歧矩阵」；
 *   - 升级前的老消息 / 汇总失败 / 还在流式生成 → 显示「未包含结构化清单」；
 *   - 普通聊天（没有 data-roundtable 片段）→ 整块返回 null，不占界面空间。
 * 这和「上下文预算预演」「证据账本」对圆桌的处理是同一套诚实做法。
 *
 * 【为什么需要 'use client'】
 * 它由客户端聊天页面渲染，且用了 useMemo 与本项目统一的 Tailwind 交互样式。
 */

import { useMemo } from 'react';
import type { UIMessage } from 'ai';
// 复用圆桌视图导出的清洗规则：界面分组、导出、本组件看到的是同一份发言块。
import { extractTurns } from '@/components/roundtable';
// 纯函数：不读环境变量、不碰 API key，浏览器打包进来是安全的。
import {
  convergenceFromTurns,
  type ConvergenceReport,
  type Stance,
} from '@/lib/convergence';

/** 一个格子的配色：甲方蓝、乙方琥珀、未表态灰。暗色模式各配一组 */
function stanceClass(s: Stance): string {
  if (s === '甲') return 'text-blue-600 dark:text-blue-400';
  if (s === '乙') return 'text-amber-600 dark:text-amber-400';
  return 'text-zinc-400';
}

/** 顶部一行摘要，也用于「点开看什么」之前的快速判断 */
function summaryLine(r: ConvergenceReport): string {
  return `辩论收敛 · 共识 ${r.counts.consensus} · 分歧 ${r.counts.divergence} · 待确认 ${r.counts.pending} · 讨论 ${r.rounds} 轮`;
}

/** 折叠区里的「分歧矩阵」表格；没有分歧议题时给一句明确说明 */
function Matrix({ report }: { report: ConvergenceReport }) {
  if (report.matrix.length === 0) {
    return <p className="opacity-70">本场没有列出分歧议题。</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="border-collapse text-left text-xs">
        <thead>
          <tr>
            <th className="border border-zinc-200 px-1.5 py-1 font-medium dark:border-zinc-700">议题</th>
            {report.participants.map(p => (
              <th key={p} className="border border-zinc-200 px-1.5 py-1 font-medium whitespace-nowrap dark:border-zinc-700">
                {p}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.matrix.map((row, i) => (
            <tr key={`${row.topic}-${i}`}>
              <td className="border border-zinc-200 px-1.5 py-1 align-top dark:border-zinc-700">{row.topic}</td>
              {row.cells.map((cell, j) => (
                <td key={j} className={`border border-zinc-200 px-1.5 py-1 text-center dark:border-zinc-700 ${stanceClass(cell)}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 把某一类条目列成清单；没有就整块不显示 */
function Claims({ title, claims }: { title: string; claims: string[] }) {
  if (claims.length === 0) return null;
  return (
    <div>
      <div className="mb-0.5 font-medium">{title}</div>
      <ul className="list-inside list-disc space-y-0.5">
        {claims.map((c, i) => <li key={i}>{c}</li>)}
      </ul>
    </div>
  );
}

/**
 * ConvergenceView({ parts })：对外唯一的组件。
 * parts 直接传一条助手消息的全部片段，组件内部自己判断该不该显示。
 */
export function ConvergenceView({ parts, maxItems, claimChars }: {
  parts: UIMessage['parts'];
  /** 可选：设置页可调的「收敛清单最多几条 / 每条观点字数」，默认沿用自己的常量 */
  maxItems?: number;
  claimChars?: number;
}) {
  // 流式输出时 parts 每流出几个字都会变，用 useMemo 避免反复解析同一份清单；
  // 计算量本来就只是几十行文本的遍历，这里主要是保持与 evidence.tsx 一致的写法。
  const turns = useMemo(() => extractTurns(parts), [parts]);
  const report = useMemo(
    () => convergenceFromTurns(turns, undefined, maxItems, claimChars),
    [turns, maxItems, claimChars],
  );

  // 普通聊天：没有圆桌片段，整块不显示
  if (turns.length === 0) return null;

  // 分工指派：三道工序出成品，没有汇总块，硬凑矩阵会是假数据
  if (turns.some(t => t.phase)) {
    return (
      <p className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-400 dark:border-zinc-700">
        分工指派按工序产出成品，不生成分歧矩阵。
      </p>
    );
  }

  // 有汇总块但解析不出清单：老格式、汇总失败、或还在流式生成
  if (!report) {
    return (
      <p className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-400 dark:border-zinc-700">
        本场汇总未包含结构化收敛清单（旧格式、汇总未完成或汇总失败），不生成分歧矩阵。
      </p>
    );
  }

  const consensus = report.items
    .filter((i): i is Extract<typeof i, { kind: 'consensus' }> => i.kind === 'consensus')
    .map(i => i.claim);
  const pending = report.items
    .filter((i): i is Extract<typeof i, { kind: 'pending' }> => i.kind === 'pending')
    .map(i => i.claim);

  return (
    <details className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-500 dark:border-zinc-700">
      <summary className="cursor-pointer">
        {summaryLine(report)}
        <span className="opacity-70"> · 点开看分歧矩阵与收敛轨迹</span>
      </summary>

      <div className="mt-2 space-y-2 leading-relaxed">
        <div className="font-medium">分歧矩阵</div>
        <Matrix report={report} />
        {report.matrix.length > 0 && (
          <p className="opacity-70">
            甲 / 乙 为汇总人判定的两方阵营；未表态表示这家没被列入该议题的任一阵营。
            阵营里的模型名经过白名单校验，编造名与占位词已被丢弃。
          </p>
        )}

        <Claims title="共识" claims={consensus} />
        <Claims title="待确认" claims={pending} />

        <div>
          <div className="mb-0.5 font-medium">收敛轨迹</div>
          <p>
            {report.rounds < 2
              ? '仅 1 轮独立发言，没有交叉回应，无从验证分歧是否收敛。'
              : `第 2 轮完成 ${report.laterTurns} 块交叉回应；当前仍列出 ${report.counts.divergence} 条分歧、${report.counts.pending} 条待确认。`}
          </p>
          <p className="opacity-70">
            {report.signals.length
              ? `显式收敛信号 ${report.signals.length} 个：${report.signals.join(' / ')}（只是原文命中词，需自行核对语境，不等于已收敛）。`
              : '未检测到显式收敛信号词。'}
          </p>
        </div>

        <p className="opacity-70">
          汇总发言里的结构化清单已从正文剥去，这里由 lib/convergence.ts 与界面、导出共用同一份解析结果。
        </p>
      </div>
    </details>
  );
}
