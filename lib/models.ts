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
 * 【早期为什么 key 只能放在服务端】
 * 浏览器里的一切（JS 代码、localStorage、网络请求）用户按 F12 都能看到。
 * 所以「开发者预置、所有访客共用」的那类密钥只能写在 .env.local 里、由服务端读取：
 *   - 绝不能加 NEXT_PUBLIC_ 前缀（那会把它编译进浏览器代码）
 *   - 绝不能通过接口返回给前端
 *
 * 【BYOK 改造后的新约定（重要，别再按老注释理解）】
 * 项目现在是「AI 壳」：要付费的服务都由用户自己提供密钥（见 /settings 与 lib/byok.ts）。
 * 用户自己的 key 允许存本机 localStorage，并随 POST 请求发给自己的服务端，
 * 因为「谁用谁付钱」本来就需要把它送到服务端才能调用厂商。
 * 老红线换成下面这几条，服务端必须严格遵守：
 *   - 用户传来的 key 只在本次 POST 的局部变量里存在，用完即弃；
 *   - 绝不写日志、不进证据账本、不进响应头、不回显给前端、不进导出文件；
 *   - /api/models 与 available() 仍然只回 id / label / configured，绝不回密钥；
 *   - 环境变量里的 key 保留作兜底：没带 byok 的请求行为一字不变。
 *
 * 【红线】
 * 本文件只允许在服务端模块中被 import（也就是两个 route.ts）。
 * 带 'use client' 的组件里 import 它，会把厂商 SDK 与配置打包进浏览器。
 */

// ── 依赖：各厂商官方提供的「工厂函数」────────────────────────
// 「工厂函数」的意思是：调用它、传入 apiKey，会返回一个能造出模型对象的工具。
// 函数名里的 create 就是这个含义。
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createDeepSeek } from '@ai-sdk/deepseek';
// @ai-sdk/openai-compatible 是「万能适配器」：只要某家厂商提供
// OpenAI 兼容接口（硅基流动 / 腾讯云 TokenHub / 通义千问 / GLM / Kimi / 本地 Ollama 等），
// 改一个 baseURL 就能接，不必为每家单独装一个包。
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
// 算出「这次真正用哪个模型名」的纯函数：优先读环境变量，没配就用表里的保底名。
// 单独放一个文件是为了能单测、也不把 @ai-sdk/* 拉进测试环境。
import { resolveModelName } from '@/lib/model-env';
// BYOK 纯逻辑层里定义的「用户覆盖配置」形状。只 import 类型（type），
// 编译后这行会被完全擦掉，不会把任何代码带进本文件，也不涉及密钥读取。
import type { ProviderOverride } from '@/lib/byok';

/**
 * ModelId：所有支持的厂商代号，写成 TypeScript 的「联合类型」。
 * 好处：以后哪里把名字写错（例如 'deepsek'），编辑器会立刻标红，
 * 不用等到运行时才发现问题。
 */
export type ModelId = 'openai' | 'anthropic' | 'google' | 'deepseek' | 'compat' | 'tencent';

/**
 * ModelEntry：注册表里每一行的形状（有哪几个字段、各是什么类型）。
 * - id     ：内部代号，前端下拉框传的就是它
 * - label  ：显示给用户看的名字
 * - envKey ：这家厂商的密钥放在哪个环境变量里（只存「变量名」，不存值）
 * - model  ：保底模型名。没配 modelEnv 时就用它；配了则只当兜底值。
 * - baseURLEnv：可选。只有「OpenAI 兼容端点」才需要，登记服务器地址的变量名；
 *               官方厂商（OpenAI / Anthropic / Google / DeepSeek）的 SDK 自带地址，不用填。
 *               有了它，多家兼容端点可以共用同一段 resolveModel 逻辑，
 *               每家读自己的地址、互不影响 —— 这是 L4 多厂商的基础。
 * - modelEnv：可选。登记「模型名放在哪个环境变量里」，例如 'TOKENHUB_MODEL'。
 *             填了它，换厂商 / 换模型只改 .env.local，不必改代码再提交。
 *             官方厂商的模型名由 SDK 决定，一般不填。
 */
type ModelEntry = {
  id: ModelId;
  label: string;
  envKey: string;
  model: string;
  baseURLEnv?: string;   // 字段名后的 ? 表示「这一列可以省略」
  modelEnv?: string;
};

/**
 * MODELS：注册表本体，也是「添加一家新厂商」时唯一要改的清单。
 *
 * 加一家的三步：
 *   ① 在 .env.local 里加一行对应的密钥
 *   ② 在这个数组里加一项（兼容端点还要填 baseURLEnv 指向自己的地址变量）
 *   ③ 在下面 resolveModel 的 switch 里加一个 case
 * 其余代码（聊天页、各个接口）一行都不用动 —— 这就是「注册表模式」的好处。
 *
 * 只是「换个模型」不用走上面三步：填 modelEnv 指向的那个环境变量即可。
 * 自动降级：某家厂商创建模型对象失败时，lib/fallback.ts 会按本表顺序
 * 自动试下一家，不再需要用户手动去下拉框换（详见 /api/chat 的接线）。
 */
// 加一家厂商 = 加一条环境变量 + 加一个数组项 + 加一个 case
export const MODELS: ModelEntry[] = [
  { id: 'openai',    label: 'OpenAI',    envKey: 'OPENAI_API_KEY',                model: 'gpt-4o-mini' },
  { id: 'anthropic', label: 'Anthropic', envKey: 'ANTHROPIC_API_KEY',             model: 'claude-sonnet-4-5' },
  { id: 'google',    label: 'Google',    envKey: 'GOOGLE_GENERATIVE_AI_API_KEY',  model: 'gemini-2.5-flash' },
  { id: 'deepseek',  label: 'DeepSeek',  envKey: 'DEEPSEEK_API_KEY',              model: 'deepseek-chat' },
  // 兼容端点的模型名必须和 COMPAT_BASE_URL 那家厂商的模型清单一致：
  // 现在配的是硅基流动，用「厂商/模型」格式；若换回百炼要改成 qwen-plus。
  // 下面这一列是「保底名」，真正在用的是 .env.local 里的 COMPAT_MODEL。
  { id: 'compat',    label: '兼容端点',   envKey: 'COMPAT_API_KEY',                model: 'Qwen/Qwen3.8-27B', modelEnv: 'COMPAT_MODEL' },
  // 第二家兼容端点：腾讯云 TokenHub（按量调用站点）。
  // 它一家就聚合了混元 / DeepSeek / GLM / Kimi / MiniMax 等模型，
  // 换 TOKENHUB_MODEL 就能换「不同 AI」，不必再申请一把新 key。
  // baseURLEnv 指向自己的地址变量，和硅基流动的 COMPAT_BASE_URL 互不干扰。
  { id: 'tencent',   label: '腾讯云',     envKey: 'TOKENHUB_API_KEY',              model: 'hy4-flash', baseURLEnv: 'TOKENHUB_BASE_URL', modelEnv: 'TOKENHUB_MODEL' },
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
 * resolveModel(id, override?)：把一个厂商代号变成「可以直接交给 streamText 的模型对象」。
 *
 * 参数 id      ：前端传来的字符串，例如 'deepseek'，或 custom- 开头的自定义代号。
 * 参数 override：可选，服务端从清洗后的 byok 请求体里取出的用户配置。
 *                有 apiKey 就优先用用户的 key；有 baseURL 就走 OpenAI 兼容适配器；
 *                有 model 就覆盖模型名。没传（老请求）时行为与改造前完全一致。
 * 返回  ：AI SDK 的 LanguageModel 对象（内部带着密钥，但不会往外传）。
 * 抛错  ：厂商代号不存在 / 没配 key / 自定义端点缺地址或缺模型名。
 *
 * 四步走：① 查表 ② 取密钥 ③ 算模型名 ④ 按厂商创建模型对象。
 * 密钥只在这一段被读取，之后留在本函数作用域内，不会出现在响应或日志里。
 * override 也只是局部变量，绝不写到模块级缓存 —— 这是 BYOK 的新红线。
 */
export function resolveModel(id: string, override?: ProviderOverride | null) {
  // 只有真的带了 apiKey 才算「有覆盖」，避免一份空配置把环境变量兜底挤掉。
  const own = override?.apiKey ? override : null;

  // ① 按代号在注册表里找那一项。
  // 找不到时不再直接报错：用户自己新增的厂商本来就不在表里，
  // 只要 override 里有地址 + 模型名，就按 OpenAI 兼容端点创建（万能适配器）。
  // 这正是「设置页能加不同厂家」的落点，不需要为每家装一个 SDK 包。
  const entry = MODELS.find(m => m.id === id);
  if (!entry) {
    if (!own || !own.baseURL || !own.model) throw new Error(`未知厂商: ${id}`);
    return createOpenAICompatible({ name: id, baseURL: own.baseURL, apiKey: own.apiKey })(own.model);
  }

  // ② 取密钥：用户自带优先，没有才回退环境变量（开发者预置的兜底）。
  const apiKey = own?.apiKey || process.env[entry.envKey];
  if (!apiKey) throw new Error(`${entry.label} 未配置 API key，请到设置页填写或在 .env.local 配置`);

  // ③ 算出这次真正使用的模型名：用户填的 > 环境变量 > 表里保底名。
  // 传 process.env 是「读取」而非「保存」，密钥仍然只留在本函数作用域内。
  const modelName = own?.model?.trim() || resolveModelName(entry.modelEnv, entry.model, process.env);

  // ③.5 用户给内置厂商也填了地址 → 直接改走兼容端点（例如把 DeepSeek 换成中转站）。
  // 放在 switch 之前，下面的官方 case 就不用各写一遍重复判断。
  if (own?.baseURL) {
    return createOpenAICompatible({ name: entry.id, baseURL: own.baseURL, apiKey })(modelName);
  }

  // ④ 按厂商创建模型对象。各家的 provider 用法略有差异，所以分开写。
  switch (entry.id) {
    case 'openai':
      // 显式走 Chat Completions，避开新版默认 Responses API
      // （.chat() 就是「用聊天补全接口」的意思，不写的话新版会走另一套协议）
      return createOpenAI({ apiKey }).chat(modelName);
    case 'anthropic':
      // Anthropic / Google 的 provider 直接当函数调用即可：provider(模型名)
      return createAnthropic({ apiKey })(modelName);
    case 'google':
      return createGoogleGenerativeAI({ apiKey })(modelName);
    case 'deepseek':
      return createDeepSeek({ apiKey }).chat(modelName);
    // compat（硅基流动）和 tencent（腾讯云 TokenHub）都是 OpenAI 兼容端点，
    // 共用同一段逻辑：按各自的 baseURLEnv 读地址，再交给同一个适配器。
    // 不写两份重复代码，是「注册表模式」的意义，也是 L4 能加第三家的关键。
    case 'compat':
    case 'tencent': {
      // 兼容端点除了密钥，还需要一个服务器地址（baseURL）。
      // baseURLEnv 登记的是「变量名」而不是地址本身，密钥绝不写进这张表。
      // compat 没填这个字段，兜底读老变量 COMPAT_BASE_URL，旧配置不受影响。
      const baseURLEnv = entry.baseURLEnv ?? 'COMPAT_BASE_URL';
      const baseURL = process.env[baseURLEnv];
      if (!baseURL) throw new Error(`${entry.label} 未配置 ${baseURLEnv}`);
      // 注意：openai-compatible 的 provider 没有 .chat()，必须直接调用
      // 写成 .chat(模型名) 会运行时报 "pc.chat is not a function"。
      // name 用 id，报错信息里就能看出是哪一家兼容端点出的问题。
      return createOpenAICompatible({ name: entry.id, baseURL, apiKey })(modelName);
    }
    default:
      // 理论上走不到这里（ModelId 联合类型已经限制住了），留着是防御性写法。
      throw new Error(`未实现的厂商: ${id}`);
  }
}
