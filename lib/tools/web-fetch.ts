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
 *   先搜索 Next.js 16 → 找到官方发布页 → 再抓取官方页面正文 → 总结。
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
 * webFetch(urls)：抓取一个或多个网页的正文。
 *
 * @param urls 模型给出的网址数组；也兼容只传一个字符串
 * @param start 正文起始字符位置，默认 0；用于分段读取长网页
 * @returns   每个网址的本段正文、全文长度、下一段起始位置

 * 失败策略：
 *   - 全部失败：抛出中文错误，让工具结果可以回传给模型
 *   - 部分失败：保留成功结果，不让一个坏链接拖垮整批抓取
 */
export async function webFetch(
  urls: string[],
  start = 0,
): Promise<WebFetchResult[]> {
  // start 只允许非负整数；小数和 NaN 都拒绝，避免切出位置不明的内容
  if (!Number.isInteger(start) || start < 0) {
    throw new Error('正文起始位置必须是非负整数。');
  }
  // ① 兼容单个 URL：外部调用者可能传字符串而不是数组
  const input = Array.isArray(urls) ? urls : [urls];

  if (input.length === 0) throw new Error('至少需要一个网页地址。');
  if (input.length > MAX_URLS) {
    throw new Error(`一次最多抓取 ${MAX_URLS} 个网页。`);
  }

  // ② 去重并规范化 URL，避免模型重复抓同一个页面浪费额度
  const cleaned = [...new Set(input.map(url => assertSafeUrl(url.trim())))];

  // ③ 读取密钥。只读、不打印、不返回给前端
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) {
    throw new Error('Tavily 未配置 API key，请在 .env.local 设置 TAVILY_API_KEY 后重启服务。');
  }

  // ④ 请求 Tavily 正文提取接口
  let response: Response;
  try {
    response = await fetch(EXTRACT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        urls: cleaned,
        extract_depth: 'basic',
        include_images: false,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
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

  // ⑤ HTTP 错误：key 无效、额度用完等
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`网页正文抓取失败（HTTP ${response.status}）：${detail}`);
  }

  // ⑥ 解析返回，并裁剪正文长度
  const data = (await response.json()) as ExtractResponse;
  const pages = (data.results ?? []).map(item => {
    const fullContent = item.raw_content ?? '';
    const content = fullContent.slice(start, start + MAX_CONTENT_CHARS);

    // 本段末尾是否还没到全文末尾。
    // nextStart 直接告诉模型下一次该传什么，不让它自己猜页码。
    const nextStart = start + content.length < fullContent.length
      ? start + content.length
      : null;

    return {
      url: item.url,
      start,
      content,
      totalChars: fullContent.length,
      nextStart,
      truncated: nextStart !== null,
    };
  });


  if (pages.length === 0) {
    // 把 Tavily 给的失败原因带回去，模型可以换个网址再试
    const reason = data.failed_results?.[0]?.error ?? '没有抓到可读正文';
    throw new Error(`网页抓取失败：${reason}`);
  }

  return pages;
}
