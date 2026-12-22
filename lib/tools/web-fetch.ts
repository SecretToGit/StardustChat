/**
 * ============================================================
 * 文件：lib/tools/web-fetch.ts —— 网页正文抓取工具
 * ============================================================
 *
 * 【它和 web-search 有什么区别】
 * web-search：给关键词，返回一堆网页的标题和短摘要。
 * web-fetch ：给一个具体网址，读取这个网页的正文。
 *
 * 模型典型用法：
 *   先搜索 Next.js 16 → 找到官方发布页 → 从 start=0 读取正文
 *   → 若 truncated=true 就按 nextStart 续读 → 综合各段内容总结。
 *
 * 【为什么要分段】
 * 单个网页可能有几万字，一次性塞进模型上下文既费 token 又容易被截断。
 * 所以每次只返回 6000 字符，并把下一段起点告诉模型。
 *
 * 【为什么有进程内短期缓存】
 * 续读时不应重复向 Tavily 请求同一个网址。
 * 本文件缓存网页全文 10 分钟，之后各段都从同一份全文切分，
 * 既省额度，也避免续读过程中网页更新造成前后内容对不上。
 * 注意：缓存只在当前服务进程内有效，重启后会清空。
 *
 * 【为什么不能加 'use client'】
 * 这里要读取 TAVILY_API_KEY。客户端组件会被打进浏览器，密钥就可能泄露。
 * 所以本文件只能在服务端运行。
 *
 * 【为什么使用 Tavily 的 extract 接口】
 * 它会把 HTML 转成适合模型阅读的正文，去掉导航、脚本等噪声。
 * 网页实际由 Tavily 抓取，而不是我们的服务器直接请求，
 * 因此也减少了目标地址是内网地址时造成 SSRF 的风险。
 */

/** Tavily 抓取成功的单条结果 */
type ExtractResult = {
  url: string;
  raw_content: string;
};

/** Tavily 对抓取失败的网址给出的说明 */
type FailedResult = {
  url: string;
  error: string;
};

/** Tavily /extract 接口的返回结构 */
type ExtractResponse = {
  results?: ExtractResult[];
  failed_results?: FailedResult[];
};

/** 本项目暴露给 route.ts 的返回类型 */
export type WebFetchResult = {
  url: string;
  /** 这一段从全文的第几个字符开始，从 0 计数 */
  start: number;
  /** 本段正文 */
  content: string;
  /** 全文总字符数 */
  totalChars: number;
  /** 还有下一段时，下一段从哪个字符开始；没有则为 null */
  nextStart: number | null;
  /** 是否还有后续正文 */
  truncated: boolean;
};


/** Tavily 正文提取接口 */
const EXTRACT_URL = 'https://api.tavily.com/extract';

/** 单次抓取超时：12 秒。比搜索稍长，因为读取正文通常更慢 */
const TIMEOUT_MS = 12_000;

/** 一个网页最多返回多少字符，防止一次抓取撑爆模型上下文 */
const MAX_CONTENT_CHARS = 6_000;

/** 一次最多抓几个网页。模型一次要太多会慢，也浪费额度 */
const MAX_URLS = 5;

/**
 * 缓存容量 / 有效期这三项是「服务端全局」级：不随请求体走（否则任何人都能把缓存撑大），
 * 由部署者通过环境变量调整，设置页会生成可复制的环境变量文本。
 * serverLimitFromEnv 在没配、写错、越界时都回退到注册表里的默认值
 * 20 条 / 50000 字符 / 10 分钟。
 * 用相对路径 + .ts 后缀是为了让本文件在被 node:test 直接引用时也能解析。
 */
import { serverLimitFromEnv } from '../limits.ts';

const CACHE_MAX_ENTRIES = serverLimitFromEnv('fetchCacheEntries', process.env);
const CACHE_MAX_CONTENT_CHARS = serverLimitFromEnv('fetchCacheContentChars', process.env);
const CACHE_TTL_MS = serverLimitFromEnv('fetchCacheTtlMs', process.env);

/** 缓存条目：完整正文 + 写入时间。正文必须是全文，不能只缓存第一段 */
type CacheEntry = {
  content: string;
  cachedAt: number;
};

/**
 * 进程内缓存。
 * Map 的 key 是规范化后的 URL，value 是正文和缓存时间。
 * 注意：服务重启后缓存会清空，这是正常现象。
 */
const pageCache = new Map<string, CacheEntry>();

/** 读取未过期的缓存；过期就删除并返回 null */
function readCache(url: string): string | null {
  const entry = pageCache.get(url);
  if (!entry) return null;

  if (Date.now() - entry.cachedAt >= CACHE_TTL_MS) {
    pageCache.delete(url);
    return null;
  }

  return entry.content;
}

/** 写入缓存；超长页面和超过容量时按需跳过或淘汰最早写入的条目 */
function writeCache(url: string, content: string) {
  if (content.length > CACHE_MAX_CONTENT_CHARS) return;

  // 如果缓存已满，先淘汰最早写入的一条。
  // Map 按插入顺序迭代，所以第一个 key 就是最早写入的。
  if (!pageCache.has(url) && pageCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = pageCache.keys().next().value;
    if (oldestKey !== undefined) pageCache.delete(oldestKey);
  }

  pageCache.set(url, { content, cachedAt: Date.now() });
}


/**
 * 校验 URL 是否适合交给抓取工具。
 *
 * 这里只接受 http/https，并明确拒绝 localhost、回环地址和内网 IP 字面量。
 * 虽然实际请求由 Tavily 发出，这道校验仍能拦住明显不该访问的地址，
 * 也能防止模型误把文件路径或其他协议当成网页。
 *
 * 注意：这不是完整的 DNS 重绑定防护。真正的网络出口控制需要由 Tavily 承担。
 */
function assertSafeUrl(value: string) {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error('网页地址格式不正确。');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http 或 https 网页。');
  }

  const host = url.hostname.toLowerCase();

  // hostname 对 localhost 可能不带末尾点，所以两种都检查
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '[::1]'
  ) {
    throw new Error('不允许抓取本机地址。');
  }

  // 仅拦截 IPv4 字面量；域名最终指向哪里由抓取服务处理
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = ipv4.slice(1).map(Number);
    const isPrivate =
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a === 0;

    if (isPrivate) throw new Error('不允许抓取内网或回环地址。');
  }

  return url.toString();
}

/**
 * 调用 Tavily 提取正文。
 * 这个函数只负责「发请求」，不碰缓存，也不负责切段，
 * 这样缓存命不命中都不会影响分页计算。
 */
async function requestContents(
  urls: string[],
  apiKey: string,
  timeoutMs = TIMEOUT_MS,
): Promise<ExtractResult[]> {
  let response: Response;

  try {
    response = await fetch(EXTRACT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        urls,
        extract_depth: 'basic',
        include_images: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError')
    ) {
      throw new Error('网页正文抓取超时，请稍后重试。');
    }
    throw new Error('网页正文抓取失败，请检查网络后重试。');
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`网页正文抓取失败（HTTP ${response.status}）：${detail}`);
  }

  const data = (await response.json()) as ExtractResponse;
  const results = data.results ?? [];

  if (results.length === 0) {
    const reason = data.failed_results?.[0]?.error ?? '没有抓到可读正文';
    throw new Error(`网页抓取失败：${reason}`);
  }

  return results;
}

/**
 * webFetch(urls, start)：抓取网页正文，并按字符位置分段返回。
 *
 * @param urls   模型给出的网址数组；也兼容只传一个字符串
 * @param start  本段起点，默认 0；必须是非负整数
 * @param apiKey 可选：用户在设置页自己填的 Tavily key（BYOK）。
 *               传了优先用，没传回退 .env.local 的 TAVILY_API_KEY；绝不写日志或返回前端。
 * @returns      每个网址的本段正文、全文长度、下一段起点
 *
 * 缓存策略：
 *   ① 命中缓存的网址直接使用全文，不再请求 Tavily
 *   ② 未命中的网址合并成一次批量请求
 *   ③ 只缓存完整正文，后续分段都从同一份全文切，避免前后对不上
 *   ④ 请求失败不写缓存，下次仍可重试
 */
export async function webFetch(
  urls: string[],
  start = 0,
  apiKey?: string,
  timeoutMs = TIMEOUT_MS,
  contentChars = MAX_CONTENT_CHARS,
  maxUrls = MAX_URLS,
): Promise<WebFetchResult[]> {
  if (!Number.isInteger(start) || start < 0) {
    throw new Error('正文起始位置必须是非负整数。');
  }

  // ① 兼容单个 URL，并校验数量
  const input = Array.isArray(urls) ? urls : [urls];
  if (input.length === 0) throw new Error('至少需要一个网页地址。');
  if (input.length > maxUrls) {
    throw new Error(`一次最多抓取 ${maxUrls} 个网页。`);
  }

  // ② 去重、规范化 URL；重复网址只处理一次
  const cleaned = [...new Set(input.map(url => assertSafeUrl(url.trim())))];

  // ③ 先查缓存。fullContents 用 Map 保存，保证最后能按用户给的网址顺序返回
  const fullContents = new Map<string, string>();
  const missing: string[] = [];

  for (const url of cleaned) {
    const cached = readCache(url);
    if (cached !== null) fullContents.set(url, cached);
    else missing.push(url);
  }

  // ④ 只请求未命中的网址。全部命中时完全跳过 Tavily
  if (missing.length > 0) {
    // BYOK：优先用用户设置页里的 key，没带才回退环境变量。
    // 只在本次调用的局部变量里存在，不写缓存、不写日志、不返回前端。
    const key = apiKey?.trim() || process.env.TAVILY_API_KEY;
    if (!key) {
      throw new Error('Tavily 未配置 API key，请到设置页填写，或在 .env.local 设置 TAVILY_API_KEY 后重启服务。');
    }

    const fetched = await requestContents(missing, key, timeoutMs);

    for (const item of fetched) {
      const content = item.raw_content ?? '';
      fullContents.set(item.url, content);
      writeCache(item.url, content);
    }
  }

  // ⑤ 按原始网址顺序切段。Tavily 返回顺序不保证与请求顺序一致
  const pages = cleaned.map(url => {
    const fullContent = fullContents.get(url);
    if (fullContent === undefined) {
      // 批量请求中某个网址失败：保留其他成功结果，不给它编造正文
      return null;
    }

    const content = fullContent.slice(start, start + contentChars);
    const nextStart = start + content.length < fullContent.length
      ? start + content.length
      : null;

    return {
      url,
      start,
      content,
      totalChars: fullContent.length,
      nextStart,
      truncated: nextStart !== null,
    };
  });

  const successfulPages = pages.filter(
    (page): page is NonNullable<typeof page> => page !== null,
  );

  if (successfulPages.length === 0) {
    throw new Error('网页抓取失败：没有获取到可读正文。');
  }

  return successfulPages;
}
