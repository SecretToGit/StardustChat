/**
 * ============================================================
 * 文件：lib/models.ts —— 多厂商「模型注册表」
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 把「支持哪些 AI 厂商 / 每家需要哪个环境变量 / 怎么创建对应的模型对象」
 * 集中登记在一张表里。整个项目里只有这一个地方碰 API key。
 *
 * 【它在整个应用里的位置】
 *   浏览器（app/page.tsx）
 *     ↓ 只发送一个字符串，例如 "deepseek"
 *   app/api/chat/route.ts（服务端接口）
 *     ↓ 调用 resolveModel("deepseek")
 *   lib/models.ts（本文件）
 *     ↓ 读取 .env.local 里的 DEEPSEEK_API_KEY，创建模型对象
 *   模型厂商的服务器
 *
 * 【为什么 key 只能放在服务端】
 * 浏览器里的一切（JS 代码、localStorage、网络请求）用户按 F12 都能看到。
 * 所以密钥只能写在 .env.local 里、由 Node.js 服务端读取：
 *   - 绝不能加 NEXT_PUBLIC_ 前缀（那会把它编译进浏览器代码）
 *   - 绝不能通过接口返回给前端
 *   - 绝不能存进 localStorage 再随请求发送
 *
 * 【红线】
 * 本文件只允许在服务端模块中被 import（也就是两个 route.ts）。
 * 带 'use client' 的组件里 import 它，会把密钥打包进浏览器。
 */

// ── 依赖：各厂商官方提供的「工厂函数」────────────────────────
// 「工厂函数」的意思是：调用它、传入 apiKey，会返回一个能造出模型对象的工具。
// 函数名里的 create 就是这个含义。
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createDeepSeek } from '@ai-sdk/deepseek';
// @ai-sdk/openai-compatible 是「万能适配器」：只要某家厂商提供
// OpenAI 兼容接口（硅基流动 / 通义千问 / GLM / Kimi / 本地 Ollama 等），
// 改一个 baseURL 就能接，不必为每家单独装一个包。
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

/**
 * ModelId：所有支持的厂商代号，写成 TypeScript 的「联合类型」。
 * 好处：以后哪里把名字写错（例如 'deepsek'），编辑器会立刻标红，
 * 不用等到运行时才发现问题。
 */
export type ModelId = 'openai' | 'anthropic' | 'google' | 'deepseek' | 'compat';

/**
 * ModelEntry：注册表里每一行的形状（有哪几个字段、各是什么类型）。
 * - id     ：内部代号，前端下拉框传的就是它
 * - label  ：显示给用户看的名字
 * - envKey ：这家厂商的密钥放在哪个环境变量里（只存「变量名」，不存值）
 * - model  ：默认使用的模型名（厂商会更新模型名，改这一列即可）
 */
type ModelEntry = {
  id: ModelId;
  label: string;
  envKey: string;
  model: string;
};

/**
 * MODELS：注册表本体，也是「添加一家新厂商」时唯一要改的清单。
 *
 * 加一家的三步：
 *   ① 在 .env.local 里加一行对应的密钥
 *   ② 在这个数组里加一项
 *   ③ 在下面 resolveModel 的 switch 里加一个 case
 * 其余代码（聊天页、两个接口）一行都不用动 —— 这就是「注册表模式」的好处。
 *
 * 额外红利：某家厂商超时或限流时，用户可以在下拉框换一家继续用，等于天然降级。
 */
// 加一家厂商 = 加一条环境变量 + 加一个数组项 + 加一个 case
export const MODELS: ModelEntry[] = [
  { id: 'openai',    label: 'OpenAI',    envKey: 'OPENAI_API_KEY',                model: 'gpt-4o-mini' },
  { id: 'anthropic', label: 'Anthropic', envKey: 'ANTHROPIC_API_KEY',             model: 'claude-sonnet-4-5' },
  { id: 'google',    label: 'Google',    envKey: 'GOOGLE_GENERATIVE_AI_API_KEY',  model: 'gemini-2.5-flash' },
  { id: 'deepseek',  label: 'DeepSeek',  envKey: 'DEEPSEEK_API_KEY',              model: 'deepseek-chat' },
  // 兼容端点的 model 名必须和 COMPAT_BASE_URL 那家厂商的模型清单一致：
  // 现在配的是硅基流动，用「厂商/模型」格式；若换回百炼要改成 qwen-plus。
  { id: 'compat',    label: '兼容端点',   envKey: 'COMPAT_API_KEY',                model: 'Qwen/Qwen3.8-27B' },
];

/**
 * available()：给 /api/models 接口用的「可用厂商清单」。
 *
 * 做什么：把注册表逐条转成 { id, label, configured }。
 *   configured = 对应的环境变量有没有填值。
 *   Boolean(...) 的作用是把「非空字符串」变成 true、「空/不存在」变成 false。
 *
 * 为什么只返回这三个字段：前端下拉框需要知道「哪些厂商能用」，
 * 但绝不能拿到密钥本身，也不能拿到环境变量名。这里刻意做了过滤，
 * 是多厂商方案里最重要的一道安全闸门。
 *
 * 返回示例：[{ id: 'deepseek', label: 'DeepSeek', configured: true }, ...]
 */
// 给 /api/models 用：只暴露「是否配置」，绝不返回 key
export function available() {
  return MODELS.map(({ id, label, envKey }) => ({
    id, label, configured: Boolean(process.env[envKey]),
  }));
}

/**
 * resolveModel(id)：把一个厂商代号变成「可以直接交给 streamText 的模型对象」。
 *
 * 参数 id：前端传来的字符串，例如 'deepseek'。
 * 返回  ：AI SDK 的 LanguageModel 对象（内部带着密钥，但不会往外传）。
 * 抛错  ：厂商代号不存在 / 该厂商没配 key / 兼容端点没配 baseURL。
 *
 * 三步走：① 查表 ② 校验环境变量确实存在 ③ 按厂商创建对应的模型对象。
 * 密钥只在这一段被读取，之后就留在本文件的作用域内，不会出现在响应里。
 */
export function resolveModel(id: string) {
  // ① 按代号在注册表里找那一项；找不到就直接报错，别让请求打到模型厂商去。
  const entry = MODELS.find(m => m.id === id);
  if (!entry) throw new Error(`未知厂商: ${id}`);

  // ② 读取对应的环境变量。process.env 只在 Node.js 服务端存在。
  const apiKey = process.env[entry.envKey];
  if (!apiKey) throw new Error(`${entry.label} 未配置 API key`);

  // ③ 按厂商创建模型对象。各家的 provider 用法略有差异，所以分开写。
  switch (entry.id) {
    case 'openai':
      // 显式走 Chat Completions，避开新版默认 Responses API
      // （.chat() 就是「用聊天补全接口」的意思，不写的话新版会走另一套协议）
      return createOpenAI({ apiKey }).chat(entry.model);
    case 'anthropic':
      // Anthropic / Google 的 provider 直接当函数调用即可：provider(模型名)
      return createAnthropic({ apiKey })(entry.model);
    case 'google':
      return createGoogleGenerativeAI({ apiKey })(entry.model);
    case 'deepseek':
      return createDeepSeek({ apiKey }).chat(entry.model);
    case 'compat': {
      // 兼容端点除了密钥，还需要一个服务器地址（baseURL）。
      const baseURL = process.env.COMPAT_BASE_URL;
      if (!baseURL) throw new Error('兼容端点未配置 COMPAT_BASE_URL');
      // 注意：openai-compatible 的 provider 没有 .chat()，必须直接调用
      // 写成 .chat(模型名) 会运行时报 "pc.chat is not a function"。
      return createOpenAICompatible({ name: 'compat', baseURL, apiKey })(entry.model);
    }
    default:
      // 理论上走不到这里（ModelId 联合类型已经限制住了），留着是防御性写法。
      throw new Error(`未实现的厂商: ${id}`);
  }
}
