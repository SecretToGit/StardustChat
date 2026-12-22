'use client';

/**
 * ============================================================
 * 文件：components/roundtable.tsx —— L4 圆桌讨论视图
 * ============================================================
 *
 * 【这个组件做什么】
 * 一条圆桌助手消息里装着好几块「发言」，每块是 AI SDK 的
 * data-roundtable 数据片段。本组件把它们按「轮次」分组显示：
 *   第 1 轮 · 独立发言 → 各家卡片
 *   第 2 轮 · 交叉回应 → 各家卡片（可能没有）
 *   汇总             → 一张特别标注的卡片
 * 每张卡片显示「谁说的、第几轮 / 哪道工序、是否还在生成、这一块花了多少 token」，
 * 正文交给 components/markdown.tsx 渲染，标题/列表/代码块都带样式。
 *
 * 【两种模式共用一个组件】
 * 圆桌讨论的块没有 phase，按「轮次」分组；分工指派的块带 phase
 * （起草 / 审校 / 定稿），按「工序」分组并显示琥珀色阶段徽章。
 * 判断只有 `turn.phase` 一处，不需要为 L4-B 再造一个视图组件。
 *
 * 【为什么单独一个组件】
 * 分组、状态标签、失败态都是展示逻辑，塞进 page.tsx 会让已经很长的
 * 消息区更难读。page.tsx 只负责把「这条消息的全部 parts」传进来，
 * 写法和 components/tool-card.tsx 完全一致。
 *
 * 【为什么需要 'use client'】
 * 它由客户端聊天页面渲染，且引用了同样带 'use client' 的 Markdown 组件。
 *
 * 【数据从哪来】
 * app/api/roundtable/route.ts 用 writer.write 反复写同一个 id 的
 * data-roundtable 片段；客户端 processUIMessageStream 会「更新同一个 part」，
 * 所以 parts 里最终只有「发言块数」个元素，每个的 text 是完整正文。
 * 生成过程中 text 会不断变长，界面随之刷新 —— 这就是流式效果。
 */

import type { UIMessage } from 'ai';
import type { RoundtableTurn } from '@/lib/roundtable';
import { Markdown } from '@/components/markdown';
// ② 汇总发言末尾附有「结构化收敛清单」，那是给程序解析的机器协议，
// 不该混在给人看的自然语言结论里。渲染汇总块前先剥掉它，
// 再由 components/convergence.tsx 单独画成分歧矩阵。
import { stripConvergenceBlock } from '@/lib/convergence';

/**
 * asTurnPart(part)：类型守卫 + 数据清洗。
 *
 * 为什么不能直接 (part as any).data：parts 里混着文本、工具、文件等片段，
 * 而且 data 在 AI SDK 的类型里是 unknown（它不知道我们自定义了什么）。
 * 这里先确认 type 对得上、data 是对象、必要字段类型正确，
 * 再窄化成我们要的形状，后面用起来才有编辑器提示、也不会读到 undefined。
 */
function asTurnPart(part: UIMessage['parts'][number]): RoundtableTurn | null {
  if (part.type !== 'data-roundtable') return null;
  const data = (part as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return null;
  const t = data as Partial<RoundtableTurn>;
  // index / round / stage 用来排序和分组，缺了就没法正确排版，宁可跳过这块
  if (typeof t.index !== 'number' || typeof t.round !== 'number' || !t.stage) return null;
  return {
    id: t.id ?? `turn-${t.index}`,
    modelId: t.modelId ?? '',
    modelLabel: t.modelLabel ?? '未知模型',
    round: t.round,
    stage: t.stage,
    index: t.index,
    // phase 只有分工指派才有；老消息没有就是 undefined，组件照常显示轮次标题
    phase: t.phase,
    text: typeof t.text === 'string' ? t.text : '',
    status: t.status ?? 'streaming',
    usage: t.usage,
    error: t.error,
  };
}

/**
 * 一组的标题。
 * 分工指派（有 phase）时按「工序」说，讨论时按「轮次」说：
 * 两种模式共用同一个组件，靠 phase 是否存在来切换文案。
 */
function roundLabel(round: number, stage: RoundtableTurn['stage'], rounds: number, phase?: string) {
  if (phase) return `${phase} · 第 ${round} 道工序`;
  if (stage === 'summary') return '汇总 · 共识 / 分歧 / 待确认';
  if (round === 1) return '第 1 轮 · 独立发言';
  if (round <= rounds) return `第 ${round} 轮 · 交叉回应`;
  return `第 ${round} 轮`;
}

/** 状态标签的文字与颜色；生成中用一个小圆点做「正在说」的视觉提示 */
function statusLabel(status: RoundtableTurn['status']) {
  if (status === 'done') return { text: '完成', cls: 'text-zinc-400' };
  if (status === 'failed') return { text: '失败', cls: 'text-red-600 dark:text-red-400' };
  return { text: '正在发言…', cls: 'text-blue-600 dark:text-blue-400' };
}

/**
 * extractTurns(parts)：从一条消息的所有片段里提取并排好序的发言块。
 *
 * 为什么导出：app/page.tsx 的「导出会话」也要读同一份数据，
 * 把清洗规则放在一处，界面和导出才不会出现「看得见但导不出」的分歧。
 * 排序按 index（后端 planTurns 生成的顺序），和后端时间线严格一致。
 */
export function extractTurns(parts: UIMessage['parts']): RoundtableTurn[] {
  return parts
    .map(asTurnPart)
    .filter((t): t is RoundtableTurn => t !== null)
    .sort((a, b) => a.index - b.index);
}

/**
 * RoundtableView({ parts })：对外唯一的组件。
 * 没有圆桌片段时返回 null —— 普通聊天消息照常走 Markdown，不占任何界面空间。
 */
export function RoundtableView({ parts }: { parts: UIMessage['parts'] }) {
  // 提取 → 过滤掉无效项 → 按 index 排序，复用上面导出的函数。
  // SSE 是按「写」的顺序到达的，但同 id 更新会保持数组位置，
  // 显式排一次才能保证界面上的时间线和后端 plans 完全一致。
  const turns = extractTurns(parts);

  if (turns.length === 0) return null;

  // 按 round 分组。Map 会保留首次出现的顺序，正好是 1 → 2 → 汇总。
  const groups = new Map<number, RoundtableTurn[]>();
  for (const t of turns) {
    const list = groups.get(t.round) ?? [];
    list.push(t);
    groups.set(t.round, list);
  }
  // rounds 从消息 metadata 拿不到也没关系：用「汇总轮 - 1」推出来，只影响标题文案
  const summaryRound = turns.find(t => t.stage === 'summary')?.round ?? 0;
  const discussRounds = summaryRound > 0 ? summaryRound - 1 : Math.max(...turns.map(t => t.round));

  return (
    <div className="space-y-4">
      {[...groups.entries()].map(([round, list]) => (
        <section key={round} className="space-y-2">
          {/* 轮次分隔标题：一条细线 + 小字，不抢正文的视觉重心 */}
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <span className="shrink-0 font-medium">
              {roundLabel(round, list[0]?.stage ?? 'discuss', discussRounds, list[0]?.phase)}
            </span>
            <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-700" />
          </div>

          {list.map(turn => {
            const status = statusLabel(turn.status);
            return (
              // 汇总块用浅色底 + 左边框强调，和讨论块区分开
              <article
                key={turn.id}
                className={`rounded border px-3 py-2 text-sm ${
                  turn.stage === 'summary'
                    ? 'border-blue-300 bg-blue-50/60 dark:border-blue-800 dark:bg-blue-950/30'
                    : 'border-zinc-200 dark:border-zinc-700'
                }`}
              >
                <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  {/* 发言者：这是「谁说的」，身份信息来自 data 片段而不是正文 */}
                  <span className="font-medium">{turn.modelLabel}</span>
                  {/* 分工指派的阶段徽章：和「汇总」徽章同级，标明这家干的是哪道工序 */}
                  {turn.phase && (
                    <span className="rounded bg-amber-100 px-1 dark:bg-amber-900">{turn.phase}</span>
                  )}
                  {turn.stage === 'summary' && (
                    <span className="rounded bg-blue-100 px-1 dark:bg-blue-900">汇总</span>
                  )}
                  <span className={status.cls}>{status.text}</span>
                  {/* 用量只有 done 之后才有，避免生成中跳出一排 0 */}
                  {turn.usage && (
                    <span className="text-zinc-400 opacity-80">
                      {turn.usage.totalTokens ?? '—'} tokens
                    </span>
                  )}
                </header>

                {turn.status === 'failed' ? (
                  // 一家失败不拖垮整场，把中文原因显示在这一块上
                  <p className="text-xs text-red-600 dark:text-red-400">
                    {turn.error ?? '这一家发言失败。'}
                  </p>
                ) : turn.text ? (
                  // 复用全站统一的 Markdown 渲染：标题、列表、代码块、复制按钮都一致。
                  // 只有汇总块要剥掉末尾的机器协议清单（其它块调用该函数原样返回）。
                  <Markdown text={turn.stage === 'summary' ? stripConvergenceBlock(turn.text) : turn.text} />
                ) : (
                  // 还没吐出第一个字时给一句占位，别让卡片空白
                  <p className="text-xs text-zinc-400">正在等待模型响应…</p>
                )}
              </article>
            );
          })}
        </section>
      ))}
    </div>
  );
}
