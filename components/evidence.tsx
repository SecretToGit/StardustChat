'use client';

/**
 * ============================================================
 * 文件：components/evidence.tsx —— ③ 可复现会话的「证据账本」展示卡
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 每条普通聊天回答生成时，服务端会在 message.metadata.evidence 里附一份
 * 「这次链路是怎么跑出来的」记录：模型 / 角色 / 模式、各种上限、
 * 上下文发了多少条丢了多少条、输入内容指纹、知识库命中、工具账单、用量。
 * 本组件把它显示成可折叠卡片，并当场重算 replayKey 校验记录是否完整。
 *
 * 【为什么叫「账本」而不是「日志」】
 * 日志只负责「记下来」，账本还要能「对得上」：verifyLedger() 对配置与统计
 * 重算一遍指纹，和记录里的 replayKey 比对。对不上就明确标「校验失败」，
 * 而不是拿着一份被改坏 / 被截断的数据去假装复现。
 * 界面与服务端、导出文本共用 lib/ledger.ts 的同一份规则，不存在三套口径。
 *
 * 【为什么不自己解析 metadata】
 * props 收的是 raw: unknown —— 数据可能来自升级前的老消息、手改过的
 * localStorage 或导入的 JSON。parseLedgerEvidence() 会认版本、逐字段清洗、
 * 丢掉白名单外的东西；清洗不出来就整块不显示，绝不让坏数据把页面带崩。
 *
 * 【为什么用 <details> 而不是 useState】
 * 和 components/context-preview.tsx 一个理由：原生折叠自带键盘与读屏语义，
 * 不需要再往页面里加状态。本组件不读写 useChat 的 messages / status，
 * 只接收「一份账本 + 一个重放回调」，是纯展示组件。
 *
 * 【重放做了什么 / 没做什么】
 * 点「按此配置重放」会把账本里的模型 / 角色 / 模式回填，并在**当前会话末尾**
 * 用同一问题再发一次（不是覆盖旧回答）。真正发消息的动作在 page.tsx，
 * 这里只调用传进来的 onReplay 回调。
 * 注意指纹的语义：replayKey 是「链路指纹」，包含发送上下文。会话内重放会
 * 多出上一轮问答，指纹理应不同 —— 这恰好证明账本没把不同链路说成相同；
 * 要验证「同一链路得到同一指纹」，需在相同上下文下重发（例如全新会话）。
 */

import { useMemo } from 'react';
// 与服务端共用的账本纯函数：不读环境变量、不碰 API key，客户端可安全 import。
import { parseLedgerEvidence, verifyLedger, ledgerSummary } from '@/lib/ledger';

type Props = {
  /** message.metadata?.evidence，可能来自老消息 / 本地存储 / 导入文件 */
  raw: unknown;
  /** 这条助手消息前面能不能找到「同一问题」供重放 */
  canReplay?: boolean;
  /** 正在生成 / 其它需要禁用操作的时刻 */
  disabled?: boolean;
  /** 由 page.tsx 提供的重放动作 */
  onReplay?: () => void;
};

/** 把时间戳显示成 UTC 字符串：与导出的 ledgerMarkdown 一致，避开本地时区差异 */
const utcTime = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';

export function EvidenceView({ raw, canReplay = false, disabled = false, onReplay }: Props) {
  // useMemo：messages 每流出几个字就会重渲染，但同一份 raw 不必反复清洗
  const entry = useMemo(() => parseLedgerEvidence(raw), [raw]);
  if (!entry) return null;   // 老消息 / 圆桌消息 / 不认识的版本：整块不显示
  const ok = verifyLedger(entry);

  return (
    <details className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-500 dark:border-zinc-700">
      <summary className="cursor-pointer">
        证据账本 · {ledgerSummary(entry)}
        <span className={ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
          {' · '}{ok ? '校验通过' : '校验失败'}
        </span>
        <span className="opacity-70"> · 点开看链路与复现</span>
      </summary>

      <div className="mt-2 space-y-1.5 leading-relaxed">
        <div>
          复现指纹 <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">{entry.replayKey}</code>
          {' · '}完成时间 {utcTime(entry.at)}
          {' · '}请求 id {entry.id}
        </div>
        <div>
          模型 / 角色 / 模式：{entry.config.model || '—'} / {entry.config.preset || '通用助手'} / {entry.config.research ? '深度研究' : '普通聊天'}
        </div>
        <div>
          上限：上下文 {entry.config.contextBudget} 字符 · 工具 {entry.config.toolBudget} 次 · {entry.config.maxSteps} 步 · 超时 {entry.config.timeoutMs / 1000} 秒
        </div>
        <div>
          上下文：发送 {entry.context.kept} 条 · 丢弃 {entry.context.dropped} 条 · 钉住 {entry.context.pinned} 条 · 共 {entry.context.chars} 字符
        </div>
        <div>
          输入内容指纹 <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">{entry.context.fingerprint}</code>（只记指纹，不记正文）
        </div>
        <div>
          工具：共 {entry.tools.toolCalls} 次（搜索 {entry.tools.webSearch} / 抓取 {entry.tools.webFetch}）· 读入 {entry.tools.fetchedChars} 字符 · 预算挡下 {entry.tools.blocked} 次
        </div>
        <div>
          知识库命中：{entry.citations.length
            ? entry.citations.map(c => `[${c.id}] ${c.title}（${c.score.toFixed(2)}${c.matched.length ? '，命中 ' + c.matched.join(' / ') : ''}）`).join('；')
            : '无'}
        </div>
        {entry.usage && (
          <div>用量：输入 {entry.usage.inputTokens ?? '—'} / 输出 {entry.usage.outputTokens ?? '—'} / 合计 {entry.usage.totalTokens ?? '—'} tokens</div>
        )}
        {entry.fallbackFrom && <div>自动降级：原本选 {entry.fallbackFrom}</div>}
        <p className="opacity-70">
          账本只记录配置、统计与指纹，不保存对话正文与密钥。replayKey 是「链路指纹」：
          配置与发送上下文完全一致时才相同，任一变化都会不同。
        </p>
        {!ok && (
          <p className="text-amber-600 dark:text-amber-400">
            校验失败：记录不完整或已被改动，请勿据此判断复现结果。
          </p>
        )}
        {onReplay && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="button" onClick={onReplay} disabled={disabled || !canReplay}
              title={canReplay ? '回填账本里的模型 / 角色 / 模式，并用同一问题在当前会话末尾再发一次' : '这条回答前面找不到可重放的用户问题'}
              className="rounded border border-zinc-300 px-2 py-1 hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-600 dark:hover:bg-zinc-800">
              按此配置重放
            </button>
            <span className="opacity-70">在会话末尾重发同一问题；历史变长，指纹通常不同（如实反映链路已变）</span>
          </div>
        )}
      </div>
    </details>
  );
}
