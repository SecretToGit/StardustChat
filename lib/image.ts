/**
 * ============================================================
 * 文件：lib/image.ts —— 「制作图片」的纯逻辑层
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 项目原来只会聊天、联网搜索、多模型圆桌；现在要再加一项能力：制作图片（文生图）。
 * 和之前所有功能一样，规矩是「AI 壳」：
 *   - 出图是付费服务，key 由使用者自己在设置页填，服务端不保管、不代付；
 *   - 配置存当前浏览器 localStorage，发请求时只带「本次用的那一家」；
 *   - 服务端清洗后转发给用户填的端点，用完即弃，不写日志、不回显。
 *
 * 【为什么单独一个纯逻辑文件】
 * 和 lib/byok.ts、lib/session-io.ts 是同一个思路：
 * 把「用户填的什么算合法」「请求体长什么样」「厂商返回怎么洗」写成一组**纯函数** ——
 * 不读 process.env、不发 fetch、不碰 localStorage、不 import 任何 AI SDK。
 * 好处有三个：
 *   ① 浏览器（设置页 / 图片工作台）和服务端（/api/image）共用同一份规则，
 *      不会出现「前端放行了、后端却拒绝」；
 *   ② node --test 可以直接跑，不用启动 Next 服务；
 *   ③ 坏数据一律被洗成可信形状，不会让界面白屏或让请求体变得畸形。
 *
 * 【为什么图片厂商要和聊天厂商分开】
 * 会聊天的模型（gpt-4o-mini、deepseek-chat…）和会出图的模型
 * （gpt-image-1、dall-e-3、各家兼容端点）通常不是同一个、也不一定同一家厂商。
 * 如果共用一份清单，很容易把「聊天用的 key」发到「出图端点」去，
 * 或者反过来。所以图片厂商的 id 统一用 image- 前缀，两套配置互不干扰；
 * 设置页另外给一个「从聊天厂商复制配置」的按钮，方便同一家中转站两边都用。
 *
 * 【走的是什么协议】
 * 绝大多数厂商都提供 OpenAI 兼容的 POST {baseURL}/images/generations：
 * 传 model / prompt / n / size / quality，返回 data 数组，
 * 每项可能是 url（图片网址）或 b64_json（图片本体）。两种都在这里清洗。
 * 所以「添加不同厂家的出图 key」不需要装任何新 SDK 包，换个地址即可。
 *
 * 【和 lib/limits.ts 的关系】
 * 提示词字数、张数上限、超时、返回条数、base64 上限、历史条数、厂商数
 * 都登记在限制注册表里（GROUP_IMAGE 分组），设置页自动出现。
 * 本文件只负责用 limitOf() 现取现用，不自己再抄一份默认值。
 *
 * 【零基础提示】
 * `raw: unknown` 表示「来源不可信、什么类型都有可能」（localStorage 能被人手改，
 * HTTP 请求体也能伪造），所以每个函数第一步都是先判类型再取值 —— 这就是白名单清洗。
 */
// 和 lib/byok.ts 一样用相对路径 + .ts 后缀：本文件会被
// node --test --experimental-strip-types 直接执行，那一层不认 '@/lib/...' 别名。
import { limitOf, type LimitOverrides } from './limits.ts';

// ── 一组常量 ────────────────────────────────────────────────
// 常量不是「写死不许改」：它们只是默认形状与硬边界，
// 真正可调的数值都在 lib/limits.ts 里，由设置页覆盖。

/** 图片厂商 id 的统一前缀，用来和聊天厂商的 custom- 前缀区分开 */
export const IMAGE_PREFIX = 'image-';
/** 留空地址时用的官方 OpenAI 兼容地址（仍然需要用户自己填 key） */
export const DEFAULT_IMAGE_BASE_URL = 'https://api.openai.com/v1';
/** 留空模型名时用的保底名；任何厂商都可以在设置页改掉 */
export const DEFAULT_IMAGE_MODEL = 'gpt-image-1';
/** OpenAI 兼容出图接口的路径，拼在 baseURL 后面 */
export const IMAGE_PATH = '/images/generations';
/** 图片工作台的本机历史存在 localStorage 的哪个键下 */
export const IMAGE_HISTORY_KEY = 'stardust-chat:images';

/**
 * 常用尺寸白名单。
 * 为什么还要支持白名单之外的自定义尺寸：用户要「最大的设置自由度」，
 * 但完全不设防会让 prompt 里随便一个字符串变成请求参数、被厂商 400 打回。
 * 所以做法是「白名单 + 形如 512x768 的自定义尺寸」，见 cleanSize()。
 */
export const IMAGE_SIZES = [
  'auto', '1024x1024', '1536x1024', '1024x1536',
  '256x256', '512x512', '1792x1024', '1024x1792',
] as const;
/** 质量档位：gpt-image-1 认 auto/low/medium/high，dall-e-3 认 standard/hd */
export const IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high', 'standard', 'hd'] as const;
/** 风格档位：只有部分厂商支持，选 auto 时干脆不传这个参数 */
export const IMAGE_STYLES = ['auto', 'vivid', 'natural'] as const;

/** 单个字符串字段的长度上限，防止超长文本撑爆界面或请求体 */
const MAX_LABEL_CHARS = 40;
const MAX_BASE_URL_CHARS = 300;
const MAX_MODEL_CHARS = 120;
const MAX_API_KEY_CHARS = 300;
const MAX_PROMPT_CHARS_HARD = 100_000;
const MAX_URL_CHARS = 2_000;
const MAX_REVISED_CHARS = 1_000;
const MAX_ID_CHARS = 48;

// ── 数据结构 ────────────────────────────────────────────────

/**
 * ImageProvider：设置页里「一家出图厂商」的完整配置。
 * - id      ：image- 前缀的代号
 * - label   ：显示名
 * - baseURL ：OpenAI 兼容端点地址；留空 = 用 DEFAULT_IMAGE_BASE_URL
 * - model   ：出图模型名；清洗后会补 DEFAULT_IMAGE_MODEL
 * - apiKey  ：明文密钥，只在本机 localStorage 与本次请求体里出现
 * - enabled ：false 表示「先停用但保留配置」
 */
export type ImageProvider = {
  id: string;
  label: string;
  baseURL: string;
  model: string;
  apiKey: string;
  enabled: boolean;
};

/** 一次出图请求清洗后的形状。size/quality/style 都已经过白名单 */
export type ImageRequest = {
  providerId: string;
  prompt: string;
  size: string;
  quality: string;
  style: string;
  /** 一次生成几张，已被 imageMaxCount 夹过 */
  count: number;
};

/** 厂商返回的一张图片：网址或 base64 至少有一个 */
export type ImageItem = {
  url: string;
  b64: string;
  /** 部分厂商会返回「润色后的提示词」，只作展示 */
  revisedPrompt: string;
};

/** 一次成功生成的结果。elapsedMs 由服务端填，纯逻辑层默认 0 */
export type ImageResult = {
  providerId: string;
  model: string;
  prompt: string;
  size: string;
  quality: string;
  style: string;
  images: ImageItem[];
  elapsedMs: number;
};

/** 图片工作台存在本机的一条历史记录 */
export type ImageHistoryItem = {
  id: string;
  at: number;
  prompt: string;
  size: string;
  quality: string;
  style: string;
  providerId: string;
  model: string;
  images: ImageItem[];
};

// ── 小工具：逐字段清洗 ──────────────────────────────────────

/** 洗字符串：不是字符串就空串，去掉首尾空格后截断到上限 */
function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, max);
}

/** 洗整数：不是有限数字就用 fallback，取整后夹在 [min, max] 里 */
function cleanInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(Math.max(Math.trunc(raw), min), max);
}

/**
 * 洗图片厂商代号：只允许小写字母、数字、连字符，且必须是 image- 前缀。
 * 为什么要这么严：id 会进白名单比对、进请求字段、进日志字段名，
 * 放行任意字符串等于给伪造厂商开了口子。
 */
export function cleanImageId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const id = raw.trim().toLowerCase();
  if (id.length > MAX_ID_CHARS || !/^[a-z0-9-]+$/.test(id)) return '';
  return id.startsWith(IMAGE_PREFIX) && id.length > IMAGE_PREFIX.length ? id : '';
}

/**
 * 洗接口地址：只接受 http/https，去掉末尾斜杠，拒绝空格和账号密码写法。
 * 和 lib/byok.ts 的 cleanBaseURL 同口径：URL 里带 https://a:b@host
 * 容易把秘密带进日志，直接挡掉。允许 localhost 是为了本地出图服务。
 * 留空是合法的，调用端点时由 imageEndpoint() 补官方默认地址。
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
 * cleanImageProvider(raw)：把一条不可信数据洗成 ImageProvider，洗不干净返回 null。
 * apiKey 允许为空：脱敏导入后要能留下厂商骨架，让用户在设置页补一把 key；
 * 但「有骨架没 key」不会被 imageProviderFor() 选中，所以混不进请求体。
 */
export function cleanImageProvider(raw: unknown): ImageProvider | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const id = cleanImageId(o.id);
  const label = cleanText(o.label, MAX_LABEL_CHARS);
  if (!id || !label) return null;
  return {
    id,
    label,
    baseURL: cleanBaseURL(o.baseURL),
    model: cleanText(o.model, MAX_MODEL_CHARS) || DEFAULT_IMAGE_MODEL,
    apiKey: cleanText(o.apiKey, MAX_API_KEY_CHARS),
    // 只有明确写了 false 才算停用；不写视为启用，老数据不会莫名消失
    enabled: o.enabled !== false,
  };
}

/**
 * cleanImageProviders(raw, maxProviders)：洗一整份图片厂商清单。
 * maxProviders 从限制注册表 imageMaxProviders 现取，越界由调用方负责（这里只按传入值截断）。
 * 限量 + 按 id 去重 + 丢掉坏项，返回的一定是可以直接渲染的合法数组。
 */
export function cleanImageProviders(raw: unknown, maxProviders = 8): ImageProvider[] {
  const list = Array.isArray(raw) ? raw.slice(0, Math.max(1, maxProviders)) : [];
  const seen = new Set<string>();
  const out: ImageProvider[] = [];
  for (const item of list) {
    const p = cleanImageProvider(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

/**
 * imageProviderFor(list, id)：挑本次要用的那一家。
 * 规则：必须启用且有 key；id 为空时用清单里第一家可用的（「不挑也能用」）。
 * 返回 null 时服务端会给中文提示，不会拿环境变量里的聊天 key 去试出图。
 */
export function imageProviderFor(list: readonly ImageProvider[], id: string): ImageProvider | null {
  const usable = list.filter(p => p.enabled && Boolean(p.apiKey));
  if (!id) return usable[0] ?? null;
  return usable.find(p => p.id === id) ?? null;
}

/** 拼出真实的请求地址：留空地址时补官方默认，再拼上 /images/generations */
export function imageEndpoint(baseURL: string): string {
  return `${baseURL || DEFAULT_IMAGE_BASE_URL}${IMAGE_PATH}`;
}

/**
 * cleanSize(raw)：尺寸白名单 + 自定义尺寸。
 * 自定义尺寸要求形如 512x768，且每边在 64~4096 之间，
 * 这样既给了自由度，又不会被随便一段文字污染请求参数。
 */
export function cleanSize(raw: unknown): string {
  const value = cleanText(raw, 20).toLowerCase();
  if ((IMAGE_SIZES as readonly string[]).includes(value)) return value;
  const m = /^(\d{2,4})x(\d{2,4})$/.exec(value);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w >= 64 && w <= 4096 && h >= 64 && h <= 4096) return value;
  }
  return 'auto';
}

/** 洗质量档位：不在白名单就回 auto，避免厂商收到不认识的值直接 400 */
export function cleanQuality(raw: unknown): string {
  const value = cleanText(raw, 20).toLowerCase();
  return (IMAGE_QUALITIES as readonly string[]).includes(value) ? value : 'auto';
}

/** 洗风格档位：auto 表示「不传这个参数」，兼容不认 style 的厂商 */
export function cleanStyle(raw: unknown): string {
  const value = cleanText(raw, 20).toLowerCase();
  return (IMAGE_STYLES as readonly string[]).includes(value) ? value : 'auto';
}

/**
 * cleanImageRequest(raw, overrides)：把一次出图请求洗成 ImageRequest。
 * prompt 截到 imagePromptChars；count 夹到 [1, imageMaxCount]；
 * 其余字段走白名单。返回值里 prompt 仍可能是空串，由调用方给中文提示。
 */
export function cleanImageRequest(raw: unknown, overrides?: LimitOverrides): ImageRequest {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const promptChars = limitOf(overrides, 'imagePromptChars');
  const maxCount = limitOf(overrides, 'imageMaxCount');
  return {
    providerId: cleanImageId(o.providerId),
    prompt: cleanText(o.prompt, Math.min(promptChars, MAX_PROMPT_CHARS_HARD)),
    size: cleanSize(o.size),
    quality: cleanQuality(o.quality),
    style: cleanStyle(o.style),
    count: cleanInt(o.count, 1, maxCount, 1),
  };
}

/**
 * buildImageBody(req, model)：造出真正发给厂商的 JSON 请求体。
 * 为什么 style 只在非 auto 时带：gpt-image-1 不认 style 参数，
 * 多传一个字段有些兼容端点会直接 400。其余字段各家基本都认。
 * 不传 response_format，让厂商自己决定返回 url 还是 b64_json（两种我们都洗）。
 */
export function buildImageBody(req: ImageRequest, model: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: model || DEFAULT_IMAGE_MODEL,
    prompt: req.prompt,
    n: req.count,
    size: req.size,
    quality: req.quality,
  };
  if (req.style !== 'auto') body.style = req.style;
  return body;
}

/** 洗一条图片：网址必须是 http/https；base64 只允许 base64 字符集，两者至少留一个 */
function cleanImageItem(raw: unknown, maxBase64Chars: number): ImageItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;

  // 网址：只放行 http/https，挡掉 javascript: / data:text/html 这类注入写法。
  // 长度也夹一下，避免一个畸形长网址把界面撑坏。
  let url = cleanText(o.url, MAX_URL_CHARS);
  if (url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') url = '';
    } catch {
      url = '';
    }
  }
  // base64：厂商字段名是 b64_json，本项目内部统一叫 b64。
  // 去掉换行空白后再看长度；超长就丢掉（说明这张图不该塞进 JSON 响应）。
  let b64 = cleanText(o.b64_json ?? o.b64, maxBase64Chars + 1).replace(/\s/g, '');
  if (b64.length > maxBase64Chars) b64 = '';
  if (b64 && !/^[A-Za-z0-9+/=]+$/.test(b64)) b64 = '';
  if (!url && !b64) return null;
  return {
    url,
    b64,
    revisedPrompt: cleanText(o.revised_prompt ?? o.revisedPrompt, MAX_REVISED_CHARS),
  };
}

/**
 * cleanImageItems(raw, overrides)：洗厂商返回的 data 数组。
 * 最多取 imageMaxResults 条；每条再按 cleanImageItem 洗，坏项直接丢。
 */
export function cleanImageItems(raw: unknown, overrides?: LimitOverrides): ImageItem[] {
  if (!Array.isArray(raw)) return [];
  const maxResults = limitOf(overrides, 'imageMaxResults');
  const maxBase64Chars = limitOf(overrides, 'imageMaxBase64Chars');
  const out: ImageItem[] = [];
  for (const item of raw.slice(0, maxResults)) {
    const cleaned = cleanImageItem(item, maxBase64Chars);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

/**
 * cleanImageResult(raw, req, model, overrides, elapsedMs)：组装最终返回给前端的结果。
 * req 是已经清洗过的请求，所以尺寸 / 质量 / 提示词不用再洗一遍；
 * 图片数据来自不可信的厂商响应，必须走 cleanImageItems。
 */
export function cleanImageResult(
  raw: unknown,
  req: ImageRequest,
  model: string,
  overrides?: LimitOverrides,
  elapsedMs = 0,
): ImageResult {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  return {
    providerId: req.providerId,
    model: model || DEFAULT_IMAGE_MODEL,
    prompt: req.prompt,
    size: req.size,
    quality: req.quality,
    style: req.style,
    images: cleanImageItems(o.data, overrides),
    elapsedMs: Math.max(0, Math.trunc(Number.isFinite(elapsedMs) ? elapsedMs : 0)),
  };
}

/** 前端 <img src> 用的地址：有网址用网址，否则把 base64 拼成 data URL */
export function imageSrc(item: ImageItem): string {
  return item.url || (item.b64 ? `data:image/png;base64,${item.b64}` : '');
}

/** 下载用的文件名，按图片序号排，避免同一个文件名互相覆盖 */
export function imageFileName(index: number): string {
  return `stardust-image-${index + 1}.png`;
}

/**
 * explainImageError(status, text)：把厂商的英文错误翻成中文。
 * 和 /api/chat 的 explain() 是同一个思路：直接把 401 Unauthorized 给用户看等于没说。
 * status 是 HTTP 状态码，text 是响应正文（可能很长，这里只取前 200 字）。
 */
export function explainImageError(status: number, text: string): string {
  const raw = (text || '').slice(0, 200);
  if (status === 401 || status === 403) {
    return '出图服务的 API key 无效或没有权限，请到设置页检查这一家的 key。';
  }
  if (status === 429) {
    return '出图服务请求太频繁或额度用完，请等一会儿再试，或换一家图片厂商。';
  }
  if (status === 404) {
    return '接口地址或模型名不对：请确认该端点支持 /images/generations，并检查模型名。';
  }
  if (status === 400) {
    return `出图参数不被厂商接受（${raw || '请求格式有误'}）。常见原因：模型不支持所选尺寸 / 质量 / 风格，或一次要的张数太多。`;
  }
  if (status >= 500) {
    return '出图服务暂时不可用（厂商返回服务端错误），请稍后重试或换一家。';
  }
  return raw ? `出图失败：${raw}` : '出图失败，请稍后重试。';
}

/**
 * cleanImageHistory(raw, maxItems, overrides)：洗本机出图历史。
 * localStorage 里的东西可以被手改，所以整份重新过一遍白名单：
 * 限量、丢坏项、图片数据仍按 imageMaxBase64Chars / imageMaxResults 夹。
 */
export function cleanImageHistory(
  raw: unknown,
  maxItems: number,
  overrides?: LimitOverrides,
): ImageHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ImageHistoryItem[] = [];
  for (const item of raw.slice(0, Math.max(1, maxItems))) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    // 历史里存的字段名是 b64（不是厂商的 b64_json），这里转成清洗函数认识的形状。
    // 先判 Array.isArray 再 map：localStorage 被人手改成对象时会得到 undefined，
    // 直接调 .map 会抛异常，所以坏形状一律当成空数组。
    const rawImages: unknown[] = Array.isArray(o.images) ? o.images as unknown[] : [];
    const images = cleanImageItems(rawImages.map((x: unknown) => {
      if (x && typeof x === 'object' && !Array.isArray(x)) {
        const p = x as Record<string, unknown>;
        return { url: p.url, b64: p.b64, revisedPrompt: p.revisedPrompt };
      }
      return x;
    }), overrides);
    out.push({
      // 缺 id 时给一个固定占位名，不用随机数：纯函数更好测、结果可预期
      id: cleanText(o.id, 40) || 'unknown',
      at: cleanInt(o.at, 0, Number.MAX_SAFE_INTEGER, Date.now()),
      prompt: cleanText(o.prompt, MAX_PROMPT_CHARS_HARD),
      size: cleanSize(o.size),
      quality: cleanQuality(o.quality),
      style: cleanStyle(o.style),
      providerId: cleanImageId(o.providerId),
      model: cleanText(o.model, MAX_MODEL_CHARS) || DEFAULT_IMAGE_MODEL,
      images,
    });
  }
  return out;
}

/**
 * appendImageHistory(list, item, maxItems)：把新记录插到最前面并限量。
 * UI 里「最近生成的在最上面」，返回新数组而不是改原数组（React 靠引用变化重渲染）。
 */
export function appendImageHistory(
  list: readonly ImageHistoryItem[],
  item: ImageHistoryItem,
  maxItems: number,
): ImageHistoryItem[] {
  return [item, ...list].slice(0, Math.max(1, maxItems));
}
