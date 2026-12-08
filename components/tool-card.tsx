'use client';

/**
 * ============================================================
 * 文件：components/tool-card.tsx —— 工具调用过程卡片
 * ============================================================
 *
 * 【这个组件做什么】
 * 把 AI SDK 流式返回的「工具调用片段」变成用户看得懂的卡片：
 *   正在搜索 → 搜索完成 → 展开查看来源和摘要
 *
 * 【为什么单独一个组件】
 * 卡片内部有自己的判断和样式，塞进 page.tsx 会让页面越来越难读。
 * page.tsx 只负责把「当前消息的全部 parts」传进来。
 *
 * 【为什么需要 'use client'】
 * 后面会用到点击展开等浏览器交互。
 * 即使不用交互，它也是由客户端聊天页面渲染的，标上更明确。
 */

import type { UIMessage } from 'ai';

/**
 * webSearch 的输入形状。
 * 这里只声明展示真正需要的 query；maxResults 用不到，就不用写。
 */
/** 工具输入：webSearch 用 query，webFetch 用 urls */
type ToolInput = {
  query?: string;
  urls?: string[];
  /** 正在读取正文的哪个字符位置 */
  start?: number;
};


/** Tavily 搜索返回的单条结果（和 lib/tools/web-search.ts 对应） */
/** 工具返回的单条内容：搜索有标题和摘要，抓取有正文和截断标记 */
type ToolResult = {
  title?: string;
  url?: string;
  content?: string;
  truncated?: boolean;
  /** 本段起点、全文长度、下一段起点 */
  start?: number;
  totalChars?: number;
  nextStart?: number | null;

};


/**
 * 工具成功时返回结果数组；失败时 route.ts 返回 { error: ... }。
 * 所以 output 必须是两种可能的联合类型。
 */
type ToolOutput = ToolResult[] | { error?: string } | undefined;


/**
 * 我们只关心「工具片段」中的展示字段。
 * 没有直接依赖 AI SDK 内部的复杂工具泛型，而是先用类型守卫确认 part 是对象，
 * 再转换成这个简单的形状。好处：SDK 升级时不容易被内部类型牵着改。
 */
type ToolPartView = {
  type: string;
  /** search = 关键词搜索；fetch = 读取网页正文 */
  kind: 'search' | 'fetch';
  state?: string;
  input?: ToolInput;
  output?: ToolOutput;
  errorText?: string;
};


/**
 * 把任意消息片段转换成 ToolPartView。
 * 这里只做「类型层面的重新解释」，不修改数据、不执行任何操作。
 */
function asToolPart(part: unknown): ToolPartView | null {
  // 排除 null 和字符串、数字等非对象片段
  if (part === null || typeof part !== 'object') return null;

  const candidate = part as Record<string, unknown>;
  if (typeof candidate.type !== 'string') return null;

  // 静态工具名直接写在 type 里，例如 tool-webSearch。
  // 动态工具则统一叫 dynamic-tool，必须再看 toolName。
  let kind: ToolPartView['kind'] | null = null;

  if (
    candidate.type === 'tool-webSearch' ||
    (candidate.type === 'dynamic-tool' && candidate.toolName === 'webSearch')
  ) {
    kind = 'search';
  }

  if (
    candidate.type === 'tool-webFetch' ||
    (candidate.type === 'dynamic-tool' && candidate.toolName === 'webFetch')
  ) {
    kind = 'fetch';
  }

  // 其他工具暂时不显示；以后新增工具时在这里加一个分支即可
  if (kind === null) return null;
  return { ...candidate, kind } as ToolPartView;
}


/**
 * 当前是否还在等待工具完成。
 * input-available：参数已经收到，但还没开始执行
 * input-streaming：模型还在边生成参数（流式参数场景）
 */
function isPending(part: ToolPartView) {
  return (
    part.state === 'input-streaming' ||
    part.state === 'input-available'
  );
}

/** 是否执行成功。只有拿到 output 才展示「找到几条结果」 */
function isComplete(part: ToolPartView) {
  return part.state === 'output-available';
}

/** 工具失败。输出被拒绝也会落到这里，统一显示停止原因 */
function isFailed(part: ToolPartView) {
  return part.state === 'output-error' || part.state === 'output-denied';
}

/**
 * 从 output 里取错误文案。
 * route.ts 执行失败时返回 { error: '具体原因' }，
 * SDK 自身出错时则可能放在 errorText 字段里。
 */
function errorOf(part: ToolPartView) {
  const output = part.output;
  if (
    output !== null &&
    typeof output === 'object' &&
    !Array.isArray(output) &&
    'error' in output &&
    typeof output.error === 'string'
  ) {
    return output.error;
  }
  return part.errorText || '工具执行失败，请稍后重试。';
}

/**
 * ToolCards({ parts })：渲染一条助手消息里的全部 webSearch 卡片。
 *
 * 为什么返回数组而不是一次只找第一个：
 * 之前实测模型会把一个问题拆成中英文两次并行搜索。
 * 每次调用都是一张独立卡片，不能只显示第一次。
 */
export function ToolCards({ parts }: { parts: UIMessage['parts'] }) {
  // filter(Boolean) 用来去掉 null；第二个 as 是告诉 TS 这里已经全是有效对象
  const calls = parts
    .map(asToolPart)
    .filter((part): part is ToolPartView => part !== null);

  // 普通聊天没有工具调用，此时返回 null，不占任何界面空间
  if (calls.length === 0) return null;

  return (
    <div className="my-2 space-y-2">
      {calls.map((part, index) => {
                const pending = isPending(part);

        // route.ts 的工具失败是「正常返回一个 { error } 对象」，
        // 所以不能只看 SDK 的 state，还要检查 output 里有没有 error。
        const output = part.output;
        const returnedError =
          output !== null &&
          typeof output === 'object' &&
          !Array.isArray(output) &&
          typeof output.error === 'string';

        const failed = isFailed(part) || returnedError;
        const complete = isComplete(part) && !failed;
        const results = Array.isArray(output) ? output : [];

        // 两种工具共用状态逻辑，但标题、进行中提示和结果数量不同
        const isFetch = part.kind === 'fetch';
        const title = isFetch ? '读取网页' : '联网搜索';
        const target = isFetch
          ? `${part.input?.urls?.join('、') ?? ''}${(part.input?.start ?? 0) > 0 ? `（从第 ${part.input?.start} 字符开始）` : ''}`
          : part.input?.query;


        return (
          <section
            // 同一条消息里可能有多个工具调用，用数组下标区分它们的 key
            key={index}
            aria-label={title}
            className="rounded-lg border border-zinc-200 bg-zinc-50 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            {/* 卡片头部：工具名 + 状态 + 搜索关键词 */}
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="font-medium">{title}</span>

              {/* 不同状态用不同颜色；搜索中不显示结果数量 */}
              <span
                className={
                  failed
                    ? 'text-red-600 dark:text-red-400'
                    : complete
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                }
              >
                {failed
                  ? '失败'
                  : complete
                    ? isFetch
                      ? `完成 · 已读取 ${results.length} 个网页`
                      : `完成 · ${results.length} 条结果`
                    : isFetch
                      ? '读取中…'
                      : '搜索中…'}
              </span>

              {target && (
                <span className="min-w-0 flex-1 truncate text-zinc-500" title={target}>
                  “{target}”
                </span>
              )}

            </div>

            {/* 失败：直接把原因显示出来，不让用户面对一张空白失败卡片 */}
            {failed && (
              <p className="border-t border-red-200 px-3 py-2 text-red-700 dark:border-red-900 dark:text-red-300">
                {errorOf(part)}
              </p>
            )}

            {/* 搜索中：用文字提示当前阶段，不伪造百分比进度 */}
            {pending && (
              <p className="border-t border-zinc-200 px-3 py-2 text-zinc-500 dark:border-zinc-700">
              {isFetch ? '正在读取网页正文，请稍候…' : '正在向搜索引擎查询，请稍候…'}

              </p>
            )}

            {/* 搜索完成：默认折叠，点标题展开来源，避免长结果把回答挤走 */}
                       {!isFetch && complete && results.length > 0 && (
              <details className="border-t border-zinc-200 dark:border-zinc-700">

                <summary className="cursor-pointer px-3 py-2 text-zinc-600 dark:text-zinc-300">
                  查看来源与摘要
                </summary>

                <ol className="space-y-3 border-t border-zinc-200 px-3 py-3 dark:border-zinc-700">
                  {results.map((item, resultIndex) => (
                    <li key={item.url ?? resultIndex} className="space-y-1">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-all font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        [{resultIndex + 1}] {item.title || '未命名网页'}
                      </a>

                      {/* 摘要只显示前 180 字，完整内容仍留在模型上下文中 */}
                      {item.content && (
                        <p className="line-clamp-3 text-xs leading-relaxed text-zinc-500">
                          {item.content.slice(0, 180)}
                          {item.content.length > 180 ? '…' : ''}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {/* 网页抓取结果：显示网址、正文长度和截断提示，正文默认只展开预览 */}
            {isFetch && complete && results.length > 0 && (
              <div className="space-y-3 border-t border-zinc-200 px-3 py-3 dark:border-zinc-700">
                {results.map((item, resultIndex) => (
                  <div key={item.url ?? resultIndex} className="space-y-1">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-all text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      {item.url || '未命名网页'}
                    </a>

                    <p className="text-xs text-zinc-500">
                      第 {item.start ?? 0}–{(item.start ?? 0) + (item.content?.length ?? 0)} 字符
                      {' / '}全文 {item.totalChars ?? '未知'} 字符
                      {item.truncated
                        ? ` · 还有后续，下一段从 ${item.nextStart} 开始`
                        : ' · 已读到全文末尾'}
                    </p>

                    <details>
                      <summary className="cursor-pointer text-xs text-zinc-600 dark:text-zinc-300">
                        查看正文预览
                      </summary>
                      <p className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded bg-white p-2 text-xs leading-relaxed text-zinc-600 dark:bg-zinc-950 dark:text-zinc-300">
                        {item.content?.slice(0, 500) || '没有可显示的正文。'}
                        {(item.content?.length ?? 0) > 500 ? '…' : ''}
                      </p>
                    </details>
                  </div>
                ))}
              </div>
            )}

            {/* 成功但结果为空：给明确提示，而不是只写「完成 · 0 条结果」 */}
            {complete && results.length === 0 && (
              <p className="border-t border-zinc-200 px-3 py-2 text-zinc-500 dark:border-zinc-700">
                                {isFetch ? '读取完成，但没有获取到网页正文。' : '搜索完成，但没有找到可用结果。'}

              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
