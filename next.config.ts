/**
 * ============================================================
 * 文件：next.config.ts —— Next.js 框架的配置文件
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 它不在浏览器里运行，而是「启动/构建时」被 Next.js 读取，
 * 用来打开或关闭框架的某些能力。改完配置通常需要重启 npm run dev。
 * 这个文件是 create-next-app 脚手架生成的，我们只加注释、没有改配置项。
 *
 * 【最重要的一个开关：cacheComponents】
 * 下面开了 cacheComponents: true（Next 16 新模板默认开启）。
 * 它带来一个必须记住的后果：
 *   GET 接口默认会被「预渲染」，且禁止写 export const dynamic = 'force-dynamic'。
 * 我们项目里 app/api/models/route.ts 因此改用 await connection()
 * 来声明「每次请求都要重新读环境变量」。
 * 曾经直接写 force-dynamic 导致 /api/models 编译期 500，别改回去。
 */

import type { NextConfig } from "next"; // 配置对象的类型，写错字段编辑器会提示

const nextConfig: NextConfig = {
  /* config options here */

  /**
   * Cache Components：让框架更激进地缓存页面与 GET 接口的结果。
   * 代价是「依赖运行时数据」的代码必须显式声明，
   * 所以 /api/models 里要 await connection()。
   */
  cacheComponents: true,

  /**
   * 部分预取：提前加载页面可能用到的资源，让跳转更快。
   * 对本项目没有功能影响，保持模板默认值即可。
   */
  partialPrefetching: true,

  /**
   * Turbopack 是 Next.js 的新一代打包器（比老的 webpack 快）。
   * 这段规则告诉它：遇到 .css 文件时，交给 Tailwind 4 的 Turbopack 插件处理，
   * 这样 app/globals.css 里的 @import "tailwindcss" 才能生效。
   */
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// 导出配置对象，Next.js 启动时会读取它
export default nextConfig;
