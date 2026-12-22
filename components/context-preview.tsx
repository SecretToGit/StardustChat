'use client';

/**
 * ============================================================
 * 文件：components/context-preview.tsx —— 发送前的「上下文预算预演」面板
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 大多数聊天应用在后台悄悄丢掉早期消息，用户以为模型记得全部，其实早被裁掉了。
 * 这个面板在点「发送」之前就把结果摆出来：会发出去几条、会丢掉哪几条、
 * 大约花多少 token、预算用到了几成；点开还能看到被丢弃消息的摘要。
 *
 * 【为什么数字一定是真的】
 * 它调用 lib/context.ts 的 previewContext()，而后者内部直接调用同一个
 * truncate() —— 服务端 /api/chat 也是 import 这份 truncate。
 * 前后端共用同一套算法，界面上的「保留 / 丢弃」就是服务端真会做的，
 * 不是前端自己猜一遍（那只要规则差一点就会显示假数字）。
 *
 * 【为什么用 <details> 而不是 useState】
 * <details>/<summary> 是浏览器原生的「可折叠」元素，自带键盘操作与读屏语义，
 * 不需要再往页面组件里加一个布尔状态。项目里已有「别往 Home() 堆状态」的纪律，
 * 能不用状态就不用。
 *
 * 【这里显示的 token 是什么】
 * estimateTokens() 按「2 个字符 ≈ 1 token」给数量级提示，只用于界面参考。
 * 真实用量由模型返回、显示在每条消息下方的用量栏，两者不要混为一谈。
 *
 * 【钉住历史】
 * 每条消息可标记 metadata.pinned，truncate() 会让它无视预算优先保留。
 * 本面板显示「钉住几条、生效几条」，并在丢弃清单里标出没生效的钉住条目；
 * 生效上限（条数 / 字符）与服务端、与禁用按钮共用同一份常量。
 */

// useMemo：值不变时复用上次计算结果。流式输出时 messages 每个字都在变，
// 预演也会跟着重算；但 previewContext 只是遍历数组做加法，开销可以忽略。
import { useMemo } from 'react';
// import type 表示「只要类型、不要运行时代码」，打包时会被完全擦掉。
import type { UIMessage } from 'ai';
// 与服务端共用的裁剪 / 预演纯函数，不读环境变量、不碰 API key，客户端可安全 import。
// isPinned 用来在丢弃清单里标出「钉住却没生效」的条目；两个上限用于展开说明。
import {
  previewContext,
  textOf,
  isPinned,
  MAX_CONTEXT_CHARS,
  MAX_PINNED_MESSAGES,
  PINNED_CHAR_LIMIT,
} from '@/lib/context';

type Props = {
  /** 当前会话已有的全部消息 */
  messages: UIMessage[];
  /** 输入框里的草稿文字（还没发出去） */
  draft: string;
  /**
   * 多模型协作开启时置 true：那种请求改道 /api/roundtable，
   * 由那边自己组装提示词，根本不走 /api/chat 的裁剪，显示预演反而误导。
   */
  disabled?: boolean;
  /**
   * 可选：这家的上下文预算（字符）。设置页给用户自带厂商单独设了上限时，
   * 由调用方传进来；不传就用项目默认值 MAX_CONTEXT_CHARS。
   * 预演与服务端 /api/chat 的 truncate 共用同一份 previewContext / budget，
   * 所以显示的数字与真会发生的裁剪完全一致。
   */
  budget?: number;
  /**
   * 可选：钉住消息生效的条数 / 字符上限（设置页可调，默认与服务端一致）。
   * 和服务端 /api/chat 传给 truncate 的是同一组值，预演才不会说谎。
   */
  maxPinned?: number;
  pinnedChars?: number;
};

/** 把一条消息压成一行摘要：合并空白、截前 42 字，方便在折叠区里快速辨认 */
function excerpt(message: UIMessage): string {
  const text = textOf(message).replace(/\s+/g, ' ').trim();
  if (!text) return '（无正文，例如只有工具卡片）';
  return text.length > 42 ? `${text.slice(0, 42)}…` : text;
}

export function ContextPreview({
  messages, draft, disabled = false, budget = MAX_CONTEXT_CHARS,
  maxPinned = MAX_PINNED_MESSAGES, pinnedChars = PINNED_CHAR_LIMIT,
}: Props) {
  // 有没有正在输入的草稿：决定要不要补假想消息，也决定文案里要不要写「含本轮输入」。
  // 没有草稿却写「含本轮输入」会让人以为多算了一条，属于会误导的假信息，必须区分。
  const hasDraft = draft.trim().length > 0;

  /**
   * 预演用的消息数组 = 已有历史 + 一条「假想的本轮用户消息」。
   * 为什么必须补这一条：服务端收到的 messages 永远包含本轮新问题，
   * 少算一条会让「将发送 N 条」和预算占用都偏小。
   * 只在草稿非空时补：没打字就不该凭空多出一条消息。
   * 它的 id 只是占位，truncate() 只看 role 和文本内容，不认 id。
   */
  const preview = useMemo(() => {
    const text = draft.trim();
    const next: UIMessage[] = text
      ? [...messages, { id: '__draft__', role: 'user', parts: [{ type: 'text', text }] }]
      : messages;
    return previewContext(next, budget, maxPinned, pinnedChars);
  }, [messages, draft, budget, maxPinned, pinnedChars]);

  // 圆桌 / 分工指派：明确写清「不适用」，比显示一份错的预算表更诚实。
  if (disabled) {
    return (
      <div className="rounded border border-zinc-200 px-2 py-1.5 text-xs text-zinc-400 dark:border-zinc-700">
        多模型协作由 /api/roundtable 自行组装提示词，不走聊天接口的上下文预算裁剪，故不显示预演。
      </div>
    );
  }

  // 首屏既没有历史也没有草稿，这时没有可预演的内容，直接不占位，界面更干净。
  if (messages.length === 0 && !hasDraft) return null;

  // 预算占用百分比。单条消息自己就超预算时 keptChars 会大于 budget，
  // 用 Math.min 封顶 100%，进度条不会溢出容器。
  const used = Math.min(100, Math.round((preview.keptChars / preview.budget) * 100));
  const nearLimit = used >= 80;

  return (
    <details className="rounded border border-zinc-200 px-2 py-1.5 text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
      <summary className="cursor-pointer">
        上下文预算 · 将发送 {preview.kept.length} 条{hasDraft ? '（含本轮输入）' : ''} · 丢弃 {preview.dropped.length} 条 · 约 {preview.estimatedTokens} tokens
        {preview.pinnedKept + preview.pinnedDropped > 0 && (
          <span> · 钉住 {preview.pinnedKept + preview.pinnedDropped} 条（生效 {preview.pinnedKept} 条）</span>
        )}
        {preview.pinnedDropped > 0 && (
          <span className="text-amber-600 dark:text-amber-400"> · 有钉住未生效</span>
        )}
        {preview.dropped.length > 0 && (
          <span className="text-amber-600 dark:text-amber-400"> · 点开看丢弃了哪几条</span>
        )}
      </summary>

      {/* 预算占用条：纯 CSS 画的一根细条，宽度按字符数占比，快满时变琥珀色提醒 */}
      <div className="mt-2 h-1 w-full overflow-hidden rounded bg-zinc-200 dark:bg-zinc-700">
        <div
          className={nearLimit
            ? 'h-full bg-amber-500'
            : 'h-full bg-zinc-400 dark:bg-zinc-500'}
          style={{ width: `${used}%` }}
        />
      </div>
      <p className="mt-2 leading-relaxed">
        预算 {preview.budget} 字符，当前占 {used}%（{preview.keptChars} 字符，丢弃 {preview.droppedChars} 字符）。
        只估算历史消息正文，不含系统指令、工具结果和知识库资料；tokens 为粗略估算，真实用量看消息下方的用量栏。
        裁剪规则与服务端共用同一份 truncate()，这里的保留 / 丢弃就是真会发生的。
        <br />
        钉住的消息无视预算优先保留，最多 {maxPinned} 条、合计 {pinnedChars} 字符（较新的优先）；
        超出上限，或某条钉住的助手消息正好落在开头（不能让历史以 assistant 开头），仍会被剔除。
      </p>

      {preview.dropped.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {preview.dropped.map(m => (
            <li key={m.id} className="flex gap-2">
              {/* shrink-0：左侧标签不被挤压，右侧长文本自己省略 */}
              <span className="shrink-0 opacity-70">
                {m.role === 'user' ? '你' : '助手'} · {textOf(m).length} 字
                {/* 钉住却仍被丢弃：如实标出来，用户才知道要去取消别处的钉住 */}
                {isPinned(m) && (
                  <span className="text-amber-600 dark:text-amber-400"> · 钉住未生效</span>
                )}
              </span>
              <span className="min-w-0 truncate">{excerpt(m)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2">当前没有消息会被丢弃，整段对话都会发出去。</p>
      )}
    </details>
  );
}
