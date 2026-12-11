/**
 * ============================================================
 * 文件：app/layout.tsx —— 全站外壳（根布局）
 * ============================================================
 *
 * 【这个文件是干什么的】
 * Next.js 规定 app/layout.tsx 是「根布局」：不管访问哪个页面，
 * 都会被包在这段 <html> / <body> 里面。它只负责整体骨架，
 * 不负责聊天业务（业务都在 app/page.tsx）。
 *
 * 【为什么它没有 'use client'】
 * 它不需要任何浏览器能力，所以是「服务端组件」，性能更好，
 * 也方便在服务端设置网页标题等元信息。
 * 子页面 app/page.tsx 是客户端组件，二者可以混用，互不冲突。
 *
 * 【children 是什么】
 * React 里把「夹在组件标签中间的内容」传进来的参数。
 * Next.js 会自动把当前页面（也就是 page.tsx 渲染出来的内容）作为
 * children 传进来，所以 {children} 就是「页面本身」。
 *
 * 【LayoutProps<"/"> 是什么】
 * Next.js 16 构建时自动生成的类型（写在 .next/types 里，不用自己建文件），
 * 它描述「根布局能收到哪些属性」。这里只用到 children。
 */

import type { Metadata } from "next";       // 网页元信息的类型（只给编辑器用，运行时不存在）
import { Geist, Geist_Mono } from "next/font/google"; // Next.js 自带的字体加载器
import "./globals.css";                     // 引入全局样式（Tailwind 也在里面被加载）

// ── 字体 ──────────────────────────────────────────────────
// next/font 会在构建时把字体文件下载并自托管，避免页面加载时再去请求外部字体。
// variable: 把字体暴露成一个 CSS 变量，之后在 CSS 里就能用 var(--font-geist-sans)。
// subsets: 只加载需要的字符集，减小体积。
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/**
 * metadata：网页标题和描述，会出现在浏览器标签页、搜索结果、分享卡片里。
 * Next.js 会把它自动写成 <head> 里的 <title> / <meta> 标签。
 * v3 第 ② 步把脚手架默认值换成产品本身的信息 —— 浏览器标签页、
 * 分享卡片、搜索结果里显示的不再是「Create Next App」。
 */
export const metadata: Metadata = {
  title: "StardustChat — 多厂商流式 AI 对话",
  description: "支持多厂商模型、联网查证与本地知识库检索的流式 AI 对话应用。",
};

/**
 * RootLayout：根布局组件，导出后 Next.js 会自动用它包裹所有页面。
 * 返回完整的 <html> 文档结构 —— 注意只有根布局能写 <html> 和 <body>。
 * className 里把两个字体变量挂到 <html> 上，全站都能用；
 * h-full / antialiased 分别是「高度占满」和「字体抗锯齿更顺滑」的样式类。
 * lang="zh-CN" 告诉浏览器和读屏软件「页面主体是简体中文」，发音与断句才正确。
 */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="zh-CN"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
