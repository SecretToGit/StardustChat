/**
 * ============================================================
 * 文件：lib/byok.ts —— 用户自带密钥（BYOK）的纯逻辑层
 * ============================================================
 *
 * 【BYOK 是什么意思】
 * BYOK = Bring Your Own Key，自带密钥。以前这个项目的做法是：
 *   开发者把各家厂商的 key 写进 .env.local，服务端读取，所有访客共用这一份额度。
 * 现在要改成「AI 壳」：谁用谁自己填 key，联网搜索的 Tavily key 也一样。
 * 服务端只负责转发和编排，不替任何人保管密钥、不替任何人付钱。
 *
 * 【这个文件是干什么的】
 * 把「用户填的配置怎么算合法」「怎么合并到厂商清单」「发请求时带哪些 key」
 * 这些规则写成一组**纯函数**：不读 process.env、不 import 任何 AI SDK、
 * 不发请求、不碰 localStorage。浏览器和服务器 import 同一份规则，
 * 界面和单元测试也用同一份，不会出现「前端放行了、后端却拒绝」的错位。
 *
 * 【为什么必须清洗】
 * localStorage 里的东西可以被人手动改，HTTP 请求体也可以是伪造的。
 * 所以「用户设置」和「请求体里的 byok」都要按同一套白名单过一遍：
 * 只留认识的形状，长度与数值一律夹在安全范围内，坏数据直接丢掉而不是报错白屏。
 *
 * 【密钥流向（改动后的新约定）】
 *   设置页 /settings  →  localStorage（只存本机，界面只显示后四位）
 *          ↓ 每次请求只带「本次可能用到的几家」
 *   请求体 byok       →  服务端 cleanByokPayload() 清洗
 *          ↓
 *   resolveModel / Tavily 工具  →  各家厂商的服务器
 *
 * lib/models.ts 原来的红线写的是「绝不能存进 localStorage 再随请求发送」。
 * 在 BYOK 模式下这一条要换成新版本（两边注释一起改）：
 *   ✅ 用户自己的 key 允许存本机 localStorage，并随请求发给自己的服务端；
 *   ❌ 服务端绝不写日志、不进证据账本、不进响应头、不回显、不进导出文件、
 *      不缓存到模块级变量，用完即弃（只在本次 POST 的局部变量里存在）。
 * 环境变量仍然保留作兜底：没带 byok 的老请求、以及开发者本机预置的 key 照常工作。
 *
 * 【将来接后端时（用户已明确：后面要是有后端，密钥也要上传）】
 * 当前设置只落本机，走 lib/settings-store.ts 的本地实现。将来把那个文件底部的
 * settingsClient 换成 HTTP 实现后，整份设置（含 key）会随版本信封上传到自己的后端。
 * 那一刻上面「服务端绝不写日志 / 用完即弃」的红线要扩展成云端版：
 * 必须补鉴权、HTTPS 传输、服务端加密存储与不落日志，且仍禁止回显与进导出文件。
 * 这条只是提前写明的约定，当前没有启用任何上传。
 *
 * 【零基础提示】
 * 下面大量出现的 `raw: unknown` 意思是「来源不可信、什么类型都有可能」，
 * 所以每个函数第一步都是先判类型，再取值 —— 这就是「白名单清洗」。
 *
 * 【和 lib/limits.ts 的关系】
 * 整份设置里还有一组「数值限制」（上下文预算、圆桌轮数、超时、限流……），
 * 登记在 lib/limits.ts 的注册表里。这里只负责把它们**带着走**：
 * 存 localStorage 时一起存、发请求时一起发、导出导入时一起洗，
 * 具体该用哪个数由 limitOf() 在各处现取，本文件不重复写一套默认值。
 */
// 这里用相对路径 + .ts 后缀，而不是项目里常见的 '@/lib/limits'：
// 本文件会被 node --test --experimental-strip-types 直接执行，那一层不认 '@/' 别名。
// tsconfig 开了 allowImportingTsExtensions，Next 的 bundler 解析同样没问题。
import { cleanLimits, limitOf, type LimitOverrides } from './limits.ts';
// 制作图片是另一套厂商清单：会出图的模型与会聊天的模型通常不是同一个。
// 这里只借它的清洗函数与类型，本文件不去 import 任何会读环境变量的模块。
// 详细规则见 lib/image.ts 的文件头说明。
import { cleanImageProviders, type ImageProvider } from './image.ts';

// ── 一组上限常量 ────────────────────────────────────────────
// 为什么要有上限：localStorage 和请求体都可能有坏数据或被人手改坏，
// 不设上限的话，一个超长字符串就能撑爆界面或让请求体变得很大。

/** 设置页最多能存几家厂商（含内置覆盖 + 自定义） */
export const MAX_PROVIDERS = 12;
/** 一次请求最多带几家的配置（圆桌最多 3 家 + 降级候选，6 家足够） */
export const MAX_REQUEST_PROVIDERS = 6;
/** 设置页最多能存几家出图厂商（硬边界；设置页实际可调值来自 imageMaxProviders） */
export const MAX_IMAGE_PROVIDERS = 20;
/** 一次出图请求最多带几家图片厂商（正常只用选中的那一家，2 家留余量） */
export const MAX_REQUEST_IMAGE_PROVIDERS = 2;
/** 厂商显示名最长字数 */
export const MAX_LABEL_CHARS = 40;
/** 接口地址最长字数 */
export const MAX_BASE_URL_CHARS = 300;
/** 模型名最长字数 */
export const MAX_MODEL_NAME_CHARS = 120;
/** 单个密钥最长字数（各家 key 一般 40~100 字，300 留足余量） */
export const MAX_API_KEY_CHARS = 300;
/** 上下文预算（字符数）允许的最小 / 最大值 */
export const MIN_CONTEXT_BUDGET = 2_000;
export const MAX_CONTEXT_BUDGET = 100_000;
/** 不自定义时沿用的上下文预算，和 lib/context.ts 的 MAX_CONTEXT_CHARS 一致。
 *  这里不 import 那个文件：本文件要能被浏览器和 node:test 同时安全引用，
 *  保持零依赖更稳妥；两个数字若将来改动，需一起改（测试里有对齐断言）。 */
export const DEFAULT_CONTEXT_BUDGET = 12_000;
/** 最大输出 token 允许的最小 / 最大值；0 表示「不覆盖，用服务端默认值」 */
export const MIN_OUTPUT_TOKENS = 100;
export const MAX_OUTPUT_TOKENS = 32_000;
/** localStorage 里存设置用的键名 */
export const SETTINGS_KEY = 'stardust-chat:settings';
/** 内置 6 家的代号，和 lib/models.ts 的 MODELS 表一致 */
export const BUILTIN_IDS = ['openai', 'anthropic', 'google', 'deepseek', 'compat', 'tencent'] as const;
/** 自定义厂商的 id 统一用这个前缀，服务端据此判断「表里没有、要走兼容端点」 */
export const CUSTOM_PREFIX = 'custom-';

// ── 数据结构 ────────────────────────────────────────────────

/**
 * ProviderSetting：设置页里「一家厂商」的完整配置。
 * - id       ：内置代号，或 custom- 开头的自定义代号
 * - label    ：显示名（内置覆盖时仅作备注，界面仍用注册表里的名字）
 * - baseURL  ：OpenAI 兼容端点地址；内置厂商留空表示用官方 SDK 自带地址
 * - model    ：模型名；留空表示用 lib/models.ts 的保底名 / 环境变量
 * - apiKey   ：明文密钥。只在本机 localStorage 与请求体里出现
 * - contextBudget   ：这家的上下文预算（字符数），影响历史裁剪
 * - maxOutputTokens ：这家单次最多输出多少 token；0 = 不覆盖服务端默认值
 * - enabled  ：false 表示「先停用但保留配置」，不参与下拉框与圆桌
 */
export type ProviderSetting = {
  id: string;
  label: string;
  baseURL: string;
  model: string;
  apiKey: string;
  contextBudget: number;
  maxOutputTokens: number;
  enabled: boolean;
};

/**
 * UserSettings：整份设置。字段刻意很少，方便存 localStorage 与导出。
 * limits 是「数值限制」的覆盖值（只存与默认值不同的项），详见 lib/limits.ts。
 * 它不含任何密钥，所以脱敏导出时照样保留。
 * imageProviders 是「制作图片」专用的另一套厂商清单（image- 前缀），
 * 和上面聊天用的 providers 完全分开，见 lib/image.ts 的说明。
 * quietMode 是「安静模式」界面偏好：true 时聊天页收起全部分析卡与统计徽章。
 * 它属于「界面偏好」而不是密钥或请求参数，所以**不进 ByokPayload / 请求体**，
 * 只随设置一起存本机（将来接云端时也随信封走），符合「仿接口形式」的分层。
 */
export type UserSettings = {
  providers: ProviderSetting[];
  /** Tavily 的 key，联网搜索 webSearch 与网页抓取 webFetch 共用一把 */
  tavilyApiKey: string;
  /** 用户在设置页调过的限制值；空对象 = 全用默认 */
  limits: LimitOverrides;
  /** 出图厂商清单；老版本设置文件没有这个字段，cleanSettings 会补成空数组 */
  imageProviders: ImageProvider[];
  /** 安静模式开关；老版本设置文件没有这个字段，cleanSettings 会补成 false（默认展开） */
  quietMode: boolean;
};

/** ByokPayload：随一次 POST 请求带过去的最小配置。
 *  刻意比 UserSettings 少一个 quietMode：界面偏好不该占请求体的字节。 */
export type ByokPayload = {
  providers: ProviderSetting[];
  tavilyApiKey: string;
  limits: LimitOverrides;
  imageProviders: ImageProvider[];
};

/** 服务端清单项：和 /api/models 的 available() 返回形状完全一致 */
export type ProviderOption = { id: string; label: string; configured: boolean };

/** 交给 lib/models.ts 的 resolveModel 的一段「用户覆盖配置」 */
export type ProviderOverride = {
  apiKey: string;
  baseURL: string;
  model: string;
  contextBudget: number;
  maxOutputTokens: number;
};

// ── 小工具：逐字段清洗 ──────────────────────────────────────

/** 洗字符串：不是字符串就空串，去掉首尾空格后截断到上限 */
function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, max);
}

/** 洗整数：不是有限数字就用 fallback，然后夹在 [min, max] 里 */
function cleanInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(Math.max(Math.trunc(raw), min), max);
}

/** 洗「可选整数」：0 / 空 / 非数字都表示不覆盖；有值则夹到 [min, max] */
function cleanOptionalInt(raw: unknown, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(Math.max(Math.trunc(raw), min), max);
}

/**
 * 洗厂商代号：只允许小写字母、数字、连字符，且必须是内置代号或 custom- 前缀。
 * 为什么要这么严：id 会进白名单比对、进日志字段、进圆桌的 labels Map，
 * 放行任意字符串等于给伪造厂商开了口子。
 */
function cleanId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const id = raw.trim().toLowerCase();
  if (id.length > 40 || !/^[a-z0-9-]+$/.test(id)) return '';
  if ((BUILTIN_IDS as readonly string[]).includes(id) || id.startsWith(CUSTOM_PREFIX)) return id;
  return '';
}

/** 是不是自定义厂商 */
export function isCustomId(id: string): boolean {
  return id.startsWith(CUSTOM_PREFIX);
}

/**
 * 洗接口地址：只接受 http/https，去掉末尾斜杠，拒绝带空格和账号密码的写法。
 * URL 里带用户名密码（https://a:b@host）容易把秘密带进日志，直接挡掉。
 * 允许 localhost 是为了本地 Ollama 这类兼容端点；部署在公网时，
 * 服务端会真的去请求用户填的这个地址，这一点由用户自己决定（设置页会写明）。
 */
function cleanBaseURL(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > MAX_BASE_URL_CHARS || /\s/.test(value)) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (url.username || url.password) return '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

/**
 * cleanProvider(raw)：把一条不可信数据洗成 ProviderSetting，洗不干净就返回 null。
 * 自定义厂商必须同时具备「地址 + 模型名」才收（这两项不是机密，脱敏导出会保留），
 * 但 apiKey 允许为空：脱敏导入后要能留下厂商骨架，让用户在设置页补一把 key。
 * 「有骨架但没 key」不会被 mergeProviderOptions / byokForRequest 放行，
 * 所以不会混进下拉框或请求体。内置的 6 家允许只覆盖其中几项，其余留空走原逻辑兜底。
 */
export function cleanProvider(raw: unknown): ProviderSetting | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const id = cleanId(o.id);
  const label = cleanText(o.label, MAX_LABEL_CHARS);
  if (!id || !label) return null;

  const item: ProviderSetting = {
    id,
    label,
    baseURL: cleanBaseURL(o.baseURL),
    model: cleanText(o.model, MAX_MODEL_NAME_CHARS),
    apiKey: cleanText(o.apiKey, MAX_API_KEY_CHARS),
    contextBudget: cleanInt(o.contextBudget, MIN_CONTEXT_BUDGET, MAX_CONTEXT_BUDGET, DEFAULT_CONTEXT_BUDGET),
    maxOutputTokens: cleanOptionalInt(o.maxOutputTokens, MIN_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS),
    // 只有明确写了 false 才算停用；不写视为启用，老数据不会莫名其妙消失
    enabled: o.enabled !== false,
  };

  if (isCustomId(id) && (!item.baseURL || !item.model)) return null;
  return item;
}

/**
 * cleanSettings(raw)：整份设置的入口。永远返回一个合法对象（坏数据被丢掉），
 * 所以调用方可以直接用，不用到处判空。同时做限量与按 id 去重。
 */
export function cleanSettings(raw: unknown): UserSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const list = Array.isArray(o.providers) ? o.providers.slice(0, MAX_PROVIDERS) : [];
  const seen = new Set<string>();
  const providers: ProviderSetting[] = [];
  for (const item of list) {
    const p = cleanProvider(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    providers.push(p);
  }
  // limits 走注册表自己的清洗函数：只认登记的代号、夹到该项的允许区间，
  // 等于默认值的项不存。坏数据在这里就被丢掉，服务端拿到的必是可信形状。
  return {
    providers,
    tavilyApiKey: cleanText(o.tavilyApiKey, MAX_API_KEY_CHARS),
    limits: cleanLimits(o.limits),
    // 老设置文件里没有 imageProviders：cleanImageProviders(undefined) 返回空数组，
    // 所以导入旧文件不会报错、也不会凭空造出厂商。
    imageProviders: cleanImageProviders(o.imageProviders, MAX_IMAGE_PROVIDERS),
    // 安静模式只认布尔 true：其它任何值（undefined / 'true' / 1）都当 false。
    // 这样手改 localStorage 也塞不进奇怪类型，老设置文件导入后默认「不安静」。
    quietMode: o.quietMode === true,
  };
}

/**
 * cleanByokPayload(raw)：服务端用的清洗入口。
 * 复用 cleanSettings 保证前后端规则一字不差，再收紧到「一次请求最多 6 家聊天厂商
 * + 2 家出图厂商」，防止有人手工构造一个超大的请求体。
 */
export function cleanByokPayload(raw: unknown): ByokPayload {
  const s = cleanSettings(raw);
  return {
    providers: s.providers.slice(0, MAX_REQUEST_PROVIDERS),
    tavilyApiKey: s.tavilyApiKey,
    limits: s.limits,
    imageProviders: s.imageProviders.slice(0, MAX_REQUEST_IMAGE_PROVIDERS),
  };
}

/** maskKey：界面显示用的掩码，只露后四位；空值给一句中文提示 */
export function maskKey(key: string): string {
  if (!key) return '未配置';
  if (key.length <= 4) return '****';
  return `****${key.slice(-4)}`;
}

// ── 合并厂商清单 ────────────────────────────────────────────

/**
 * mergeProviderOptions(base, providers)：把用户设置合并进「可用厂商清单」。
 *
 * base 是 /api/models 的 available() 结果（只有 id / label / configured）。
 * 规则：
 *   - 内置厂商被用户明确停用 → configured 变 false（能盖掉环境变量里的旧 key）
 *   - 内置厂商用户填了 key   → configured 变 true（不必改 .env.local）
 *   - 内置厂商只改参数没填 key → 保持原来的 configured，走环境变量兜底
 *   - 自定义厂商（启用的、三项齐全的）→ 追加到清单末尾
 *
 * 返回里**绝不含密钥**，和 available() 的安全闸门保持同一标准。
 * 下拉框、圆桌白名单、功能 2 的 SessionConfig 校验都用这份合并结果，
 * 所以新加的厂商会自动「同步加入圆桌」，不需要任何额外接线。
 */
export function mergeProviderOptions(
  base: readonly ProviderOption[],
  providers: readonly ProviderSetting[],
): ProviderOption[] {
  const byId = new Map(providers.map(p => [p.id, p]));
  const out: ProviderOption[] = base.map(b => {
    const p = byId.get(b.id);
    if (!p) return { ...b };
    if (!p.enabled) return { ...b, configured: false };
    return { id: b.id, label: b.label, configured: b.configured || Boolean(p.apiKey) };
  });
  for (const p of providers) {
    if (base.some(b => b.id === p.id)) continue;
    if (!isCustomId(p.id) || !p.enabled || !p.apiKey || !p.baseURL || !p.model) continue;
    out.push({ id: p.id, label: p.label || p.id, configured: true });
  }
  return out;
}

// ── 生成请求体 / 服务端取值 ─────────────────────────────────

/**
 * byokForRequest(settings, ids, withTavily)：生成随请求发送的最小配置。
 * 只挑「本次可能用到」的那几家（普通聊天是选中厂商 + 降级候选，圆桌是参与厂商），
 * 不把设置页里所有密钥一股脑发出去。withTavily=false 时连搜索 key 也不带。
 */
export function byokForRequest(
  settings: UserSettings,
  ids: readonly string[],
  withTavily = true,
): ByokPayload {
  const wanted = new Set(ids);
  const providers = settings.providers
    .filter(p => p.enabled && Boolean(p.apiKey) && wanted.has(p.id))
    .slice(0, MAX_REQUEST_PROVIDERS)
    .map(p => ({ ...p }));
  // limits 不含密钥，也不随厂商数量变化，整份带过去即可；
  // 真正夹范围的动作在服务端 limitOf() 里再做一次，双保险。
  return {
    providers,
    tavilyApiKey: withTavily ? settings.tavilyApiKey : '',
    limits: cleanLimits(settings.limits),
    // 聊天请求不需要出图厂商，这里给空数组：坚持「只带本次可能用到的 key」。
    // 图片工作台走下面的 imageForRequest()，不会把图片 key 混进聊天请求。
    imageProviders: [],
  };
}

/**
 * imageForRequest(settings, id)：出图请求专用的最小配置。
 * 只有选中的那一家会被带过去（且必须启用 + 有 key），聊天厂商一把都不带。
 * 为什么单独一个函数：出图与聊天是两套厂商清单，混在一起用
 * byokForRequest 会把不相关的聊天 key 也塞进 /api/image 的请求体。
 * 服务端仍会用 cleanByokPayload 再洗一遍，双保险。
 */
export function imageForRequest(settings: UserSettings, id: string): ByokPayload {
  return {
    providers: [],
    tavilyApiKey: '',
    limits: cleanLimits(settings.limits),
    imageProviders: cleanImageProviders(
      settings.imageProviders.filter(p => p.id === id && p.enabled && Boolean(p.apiKey)),
      MAX_REQUEST_IMAGE_PROVIDERS,
    ),
  };
}

/**
 * settingFor：找这家「启用的」配置，不要求有 key。
 * 和 providerOverride 的区别很重要：用户可能只想改上下文上限 / 输出上限，
 * 沿用 .env.local 里那把旧 key，这时参数也必须照样生效。
 */
function settingFor(payload: ByokPayload, id: string): ProviderSetting | null {
  return payload.providers.find(x => x.id === id && x.enabled) ?? null;
}

/** 从清洗后的请求体里取某家的覆盖配置（必须有用户自己的 key）；没有就返回 null，服务端走环境变量兜底 */
export function providerOverride(payload: ByokPayload, id: string): ProviderOverride | null {
  const p = settingFor(payload, id);
  if (!p || !p.apiKey) return null;
  return {
    apiKey: p.apiKey,
    baseURL: p.baseURL,
    model: p.model,
    contextBudget: p.contextBudget,
    maxOutputTokens: p.maxOutputTokens,
  };
}

/**
 * 这家的上下文预算；没单独配就用「全局默认值」（设置页可调）。
 * 优先级：这家的 contextBudget > 请求体 limits.contextBudget > 注册表默认值。
 * 用 limitOf 而不是直接读 payload.limits，是为了再夹一次范围，防止伪造请求体。
 */
export function contextBudgetFor(payload: ByokPayload, id: string): number {
  return settingFor(payload, id)?.contextBudget || limitOf(payload.limits, 'contextBudget');
}

/**
 * 这家的最大输出 token；返回 undefined 表示「不覆盖」。
 * 为什么要 undefined 而不是硬塞一个默认值：/api/chat 原来不传这个参数，
 * 传 undefined 与不传等价，保证老链路行为一字不差；只有用户主动设了才生效。
 */
export function outputTokensFor(payload: ByokPayload, id: string): number | undefined {
  const n = settingFor(payload, id)?.maxOutputTokens ?? 0;
  return n > 0 ? n : undefined;
}

/** 本次请求可用的 Tavily key；没带就空串，工具内部会回退环境变量 */
export function tavilyKeyFor(payload: ByokPayload): string {
  return payload.tavilyApiKey;
}

/**
 * budgetOfSettings(settings, id)：给聊天页「预算预演」用的同源预算值。
 * 为什么不能直接拿 byokForRequest 的结果算：那个函数只挑「有 key」的厂商，
 * 而「只改上下文上限、沿用环境变量旧 key」的配置没有 key 却依然该生效。
 * 这里直接用整份已清洗的设置查，和 cleanByokPayload 后的服务端口径一致。
 */
export function budgetOfSettings(settings: UserSettings, id: string): number {
  // 这里手动拼一份最小 ByokPayload：只查上下文预算，不需要任何图片厂商配置。
  return contextBudgetFor({ providers: settings.providers, tavilyApiKey: '', limits: settings.limits, imageProviders: [] }, id);
}

// ── 设置的导入 / 导出 ───────────────────────────────────────

/**
 * exportSettings(settings, withKeys, now)：导出成 .json 文本。
 * 默认是**脱敏导出**（把所有密钥清空），避免用户顺手把配置分享出去时连 key 一起发。
 * 只有明确勾选「含密钥导出」才保留明文 —— 设置页会把风险写在按钮旁边。
 * now 允许测试传固定时间戳，默认取当前时间。
 */
export function exportSettings(settings: UserSettings, withKeys: boolean, now = Date.now()): string {
  const body = withKeys
    ? settings
    : {
        providers: settings.providers.map(p => ({ ...p, apiKey: '' })),
        tavilyApiKey: '',
        limits: settings.limits,   // 限制值不是密钥，脱敏导出照样带走
        // 出图厂商的 key 也必须一起抹掉：地址 / 模型名 / 显示名属于「骨架」，可以分享
        imageProviders: settings.imageProviders.map(p => ({ ...p, apiKey: '' })),
        // 安静模式不是密钥，脱敏导出照样带上：别人导入后界面偏好也一致
        quietMode: settings.quietMode,
      };
  return JSON.stringify({
    app: 'StardustChat',
    kind: 'settings',
    exportedAt: new Date(now).toISOString(),
    settings: body,
  }, null, 2);
}

/**
 * parseSettingsImport(text)：把导入的文本洗成 UserSettings。
 * 只认本应用导出的格式（app + kind 两个标记），坏文件返回 null 交给界面提示，
 * 不抛异常、不让页面白屏。导入后仍走 cleanSettings 全流程清洗。
 */
export function parseSettingsImport(text: string): UserSettings | null {
  try {
    const o: unknown = JSON.parse(text);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const data = o as Record<string, unknown>;
    if (data.app !== 'StardustChat' || data.kind !== 'settings') return null;
    return cleanSettings(data.settings);
  } catch {
    return null;
  }
}
