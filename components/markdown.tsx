'use client';

/**
 * ============================================================
 * 文件：components/markdown.tsx —— 把 Markdown 文本渲染成带样式的界面
 * ============================================================
 *
 * 【为什么需要这个文件】
 * 模型返回的是 Markdown 源码，比如 `**加粗**`、`- 列表`、三反引号包起来的代码块。
 * 如果直接塞进 <div>，用户看到的就是一堆星号和反引号。
 * 这里用 react-markdown 把它解析成真正的标题、列表、表格、代码块。
 *
 * 【为什么是 'use client'】
 * 代码块右上角的「复制」按钮要用 useState 记住「已复制」状态，
 * 还要调用浏览器的剪贴板 API，这些只在浏览器里存在，所以整份组件必须是客户端组件。
 *
 * 【安全边界（重要）】
 * react-markdown 默认不解析原始 HTML —— 模型返回 <script> 不会被当成标签执行；
 * 链接里的 javascript: 协议也会被过滤掉。所以这里不需要额外做 XSS 清洗。
 * 但只要有人给 ReactMarkdown 加上 rehype-raw 插件，这条安全边界就消失了，
 * 那时必须自己接一套 sanitize，别随手加。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
// react-markdown：把 Markdown 字符串解析成 React 元素树（不产生 innerHTML）
import ReactMarkdown from 'react-markdown';
// remark-gfm：支持 GitHub 风格的扩展语法，主要是表格、删除线、任务列表、自动链接
import remarkGfm from 'remark-gfm';

/**
 * CopyButton：代码块右上角的复制按钮。
 *
 * 参数 getText 是一个「取值函数」而不是字符串本身：
 * 点击时再去读 DOM 里的真实文本，比在渲染时把文本存进 props 更可靠
 * （流式输出时文本还在变）。
 */
function CopyButton({ getText }: { getText: () => string }) {
  // copied：是否刚复制成功，用来把按钮文字从「复制」变成「已复制」
  const [copied, setCopied] = useState(false);
  // timerRef：记下那个 1.5 秒后复原的定时器，组件卸载时要清掉，避免在已卸载组件上 setState
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 组件卸载时清理定时器。这里只做清理、不 setState，符合 lint 规则
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  /**
   * copy()：把代码块文本写进系统剪贴板。
   * navigator.clipboard 只在 HTTPS 或 localhost 下可用，其他环境会抛错，
   * 所以整段包在 try/catch 里 —— 复制失败不该让页面报错。
   */
  async function copy() {
    const text = getText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch { /* 浏览器拒绝剪贴板权限：静默失败即可 */ }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      /* opacity-0 + group-hover:opacity-100：平时隐藏，鼠标移到代码块上才浮现 */
      className="absolute right-2 top-2 rounded border border-zinc-600 bg-zinc-800/90 px-2 py-0.5 text-xs text-zinc-200 opacity-0 transition group-hover:opacity-100"
      aria-label="复制代码"
    >
      {copied ? '已复制' : '复制'}
    </button>
  );
}

/**
 * CodeBlock：替换掉 Markdown 里的默认 <pre>。
 *
 * 为什么包一层 <div>：复制按钮要绝对定位到右上角，
 * 需要一个 position: relative 的容器，而 <pre> 自己不适合当这个容器。
 *
 * 为什么用 innerText 取文本：<pre> 里是 React 元素（可能还有高亮用的 span），
 * innerText 能拿到用户真正看到的纯文本，比遍历子节点简单得多。
 */
function CodeBlock({ children }: { children?: ReactNode }) {
  const preRef = useRef<HTMLPreElement>(null);
  return (
    <div className="group relative">
      <CopyButton getText={() => preRef.current?.innerText ?? ''} />
      <pre ref={preRef}>{children}</pre>
    </div>
  );
}

/**
 * Markdown：对外暴露的组件，页面里只需要 <Markdown text={...} />。
 *
 * 外层 div 上那几个类来自 @tailwindcss/typography（已在 globals.css 里加载）：
 *   prose         给整块富文本一套排版规则（标题、段落、列表、表格、代码块）
 *   prose-sm      用偏小的字号，适合聊天气泡
 *   prose-zinc    中性灰配色，和页面其他部分统一
 *   max-w-none    取消默认的最大宽度限制，让它撑满父容器
 *   dark:prose-invert  深色模式下自动把文字反色、代码块换成深底
 */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="prose prose-sm prose-zinc max-w-none dark:prose-invert">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // 所有 <pre> 换成带复制按钮的版本
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          // 模型给出的链接一律新窗口打开，并且带上 noopener/noreferrer：
          // noopener 防止新页面通过 window.opener 操作我们这一页，
          // noreferrer 不把来源地址传给对方
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
