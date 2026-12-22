'use client';

/**
 * ============================================================
 * 文件：components/send-glance.tsx —— 点「发送」前的一行总览
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 把「这次点下去会发生什么」压成一行字，摆在最靠近输入框的地方：
 *   将发送几条 / 丢弃几条、钉住几条、草稿多少字、这个会话累计花了多少 token，
 *   以及**上一次请求**的限流剩余次数和 RAG 命中数。
 * 数字来源分两类，界面上必须诚实区分：
 *   ① 本地现在就能算的（本次预演、钉住、草稿、累计用量）——说的是「这一发」；
 *   ② 上一次请求响应头里带回来的（限流剩余、RAG 命中）——统一加「上次」前缀，
 *      不能让人误以为这次也会命中同样的知识块。
 *
 * 【为什么不发请求】
 * 预演直接调 lib/context.ts 的 previewContext()，它和服务端共用同一份 truncate()；
 * 累计用量、钉住、草稿都是页面已有的派生值，由父组件传进来。
 * 「上次」的数据来自包装 fetch 读到的响应头（见 app/page.tsx 的 makeMetaFetch），
 * 那是本来就会发出的那个请求，不是额外查一次接口。所以本组件零网络请求。
 *
 * 【为什么不用 useState】
 * 折叠 / 展开、选中态这里都不需要，全部是「输入 → 输出」的纯展示；
 * 项目有「别往 Home() 堆状态」的纪律，组件里也不该为了显示一行字加状态。
 * 唯一用到 useMemo 是缓存预演结果，避免流式输出每个字都重算一遍数组。
 *
 * 【和 context-preview.tsx 的分工】
 * 那个是**可展开的明细**：预算百分比、被丢弃消息的摘要、钉住为何没生效。
 * 这个是**不展开的一行**：不点开就能扫一眼关键数字。两者共用同一份
 * previewContext，所以「将发送 N 条」两处永远一致，不会各算各的。
 */

// useMemo：依赖不变时复用上次结果。流式输出时 messages 每个字都在变，
// 预演跟着重算；previewContext 只是遍历数组做加法，开销可以忽略。
import { useMemo } from 'react';
// import type 表示「只要类型、不要运行时代码」，打包时会被完全擦掉。
import type { UIMessage } from 'ai';
// 与服务端共用的预演纯函数：内部调同一份 truncate()，数字不是前端猜的。
import { previewContext } from '@/lib/context';
// 上一次请求的响应头摘要类型（白名单清洗过的统计，不含正文与 key）。
import type { RequestMeta } from '@/lib/session-io';

type Props = {
  /** 当前会话已有的全部消息 */
  messages: UIMessage[];
  /** 输入框里的草稿文字（还没发出去） */
  draft: string;
  /** 这个会话累计用掉的 token（由 sessionUsage(messages) 算好传进来） */
  sessionTokens: number;
  /** 上一次请求的响应头摘要；null 表示本页还没发过请求 */
  lastMeta: RequestMeta | null;
  /**
   * 多模型协作开启时置 true：那种请求改道 /api/roundtable，
   * 不走 /api/chat 的裁剪与 RAG，显示这行数字会误导，故明确写「不适用」。
   */
  disabled?: boolean;
};

/** 把 -1（头缺失）显示成破折号，其余原样转成字符串 */
function fmt(n: number): string {
  return n < 0 ? '—' : String(n);
}

export function SendGlance({ messages, draft, sessionTokens, lastMeta, disabled = false }: Props) {
  /**
   * 预演用的消息数组 = 已有历史 + 一条「假想的本轮用户消息」。
   * 和 context-preview.tsx 写法完全一致：服务端收到的 messages 永远含本轮新问题，
   * 少算一条会让「将发送 N 条」偏小；没打字就不该凭空多出一条。
   * id 只是占位，truncate() 只看 role 与文本内容，不认 id。
   */
  const preview = useMemo(() => {
    const text = draft.trim();
    const next: UIMessage[] = text
      ? [...messages, { id: '__draft__', role: 'user', parts: [{ type: 'text', text }] }]
      : messages;
    return previewContext(next);
  }, [messages, draft]);

  // 圆桌 / 分工指派：明确写清「不适用」，比显示一份错的预算表更诚实。
  if (disabled) {
    return (
      <div className="rounded border border-zinc-200 px-2 py-1.5 text-xs text-zinc-400 dark:border-zinc-700">
        多模型协作由 /api/roundtable 自行组装提示词，不走聊天接口的裁剪与 RAG，故不显示发送前一眼。
      </div>
    );
  }

  // 首屏既没有历史也没有草稿，也没有「上次」记录，这时没有可看的东西，直接不占位。
  if (messages.length === 0 && !draft.trim() && !lastMeta) return null;

  // 钉住条数：生效的 + 没生效的，就是用户一共标了几条（与预演展开区口径一致）。
  const pinned = preview.pinnedKept + preview.pinnedDropped;

  return (
    // 一行总览，但不强制 nowrap：窄屏自动换行，避免被挤出屏幕。
    // text-zinc-500 是次要信息色，不跟消息正文抢注意力。
    <div className="rounded border border-zinc-200 px-2 py-1.5 text-xs leading-relaxed text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
      <span className="font-medium">发送前一眼</span>
      <span> · 将发送 {preview.kept.length} 条 · 丢弃 {preview.dropped.length} 条</span>
      <span> · 钉住 {pinned} 条</span>
      <span> · 草稿 {draft.length} 字</span>
      <span> · 会话累计 {sessionTokens} tokens</span>
      {/* 「上次」这一段明确标注来源，避免和上面「这一发」的数字混为一谈。 */}
      <span>
        {' · 上次：'}
        {lastMeta
          ? <>限流剩余 {fmt(lastMeta.rateRemaining)} · RAG 命中 {fmt(lastMeta.ragHits)}</>
          : '本页暂无请求记录'}
      </span>
    </div>
  );
}
