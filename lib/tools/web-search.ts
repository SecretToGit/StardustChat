/**
 * ============================================================
 * 文件：lib/tools/web-search.ts —— 联网搜索工具
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 给 AI 提供一个「能上网查资料」的能力。
 * 以后 route.ts 会把这个函数包装成 AI SDK 的 tool()，
 * 模型判断需要最新信息时，就会调用它，把返回的搜索结果读进上下文。
 *
 * 【为什么这个文件绝对不能加 'use client'】
 * 它要读 process.env.TAVILY_API_KEY。带 'use client' 的代码会被打进浏览器，
 * 环境变量就可能泄露。这个文件只能在服务端运行。
 *
 * 【为什么结果要裁剪到 500 字】
 * Tavily 返回的正文可能很长，几条结果就能撑爆模型的上下文窗口。
 * 我们只取前 500 字，够模型判断相关性，又不会浪费 token。
 */

/** Tavily 返回的单条结果形状（我们只取需要的字段） */
type TavilyResult = {
  title: string;
  url: string;
  content: string;
  score: number;
};

/** 暴露给项目其他文件的返回类型 */
export type WebSearchResult = {
  title: string;
  url: string;
  content: string;
  score: number;
};

/** Tavily 的搜索接口地址 */
const TAVILY_URL = 'https://api.tavily.com/search';

/** 超时时间：10 秒。超过就放弃，不让整个聊天一直转圈 */
const TIMEOUT_MS = 10_000;

/** 每条搜索结果最多保留多少字，防止上下文爆炸 */
const MAX_CONTENT_CHARS = 500;

/**
 * webSearch(query, maxResults)：执行一次联网搜索。
 *
 * @param query       搜索关键词，由模型生成
 * @param maxResults  想拿几条结果，默认 5 条；内部会限制在 1~10 条
 * @param apiKey      可选：用户在设置页自己填的 Tavily key（BYOK）。
 *                    传了就优先用它；没传则回退 .env.local 里的 TAVILY_API_KEY。
 *                    它只是局部变量，绝不写日志、绝不返回给前端。
 * @param timeoutMs   可选：设置页可调的超时，默认仍是 10 秒
 * @param contentChars 可选：设置页可调的每条结果正文长度，默认仍是 500 字
 * @param resultsCap  可选：设置页可调的结果条数天花板，默认仍是 10 条
 * @returns           裁剪后的搜索结果数组
 *
 * 这个函数只负责「调 API + 整理结果」，
 * 不负责决定什么时候调——那是模型和 route.ts 的工作。
 * 可调参数刻意用「普通数值 + 默认值」，不 import 注册表，保持本文件零依赖。
 */
export async function webSearch(
  query: string,
  maxResults = 5,
  apiKey?: string,
  timeoutMs = TIMEOUT_MS,
  contentChars = MAX_CONTENT_CHARS,
  resultsCap = 10,
): Promise<WebSearchResult[]> {
  // ① 参数校验。模型可能生成空字符串或超长关键词，先在这里挡掉
  const q = query.trim();
  if (!q) throw new Error('搜索关键词不能为空。');
  if (q.length > 500) throw new Error('搜索关键词过长，请缩短到 500 字以内。');

  // 把结果数限制在 1~10，避免模型一次要太多、既慢又费额度
  const limit = Math.min(Math.max(Math.trunc(maxResults), 1), resultsCap);

  // ② 读取密钥。BYOK 模式下优先用用户自己填的那把，没带才回退环境变量。
  // 只在这里读，绝不打印、绝不返回给前端、绝不写日志。
  const key = apiKey?.trim() || process.env.TAVILY_API_KEY;
  if (!key) {
    throw new Error('Tavily 未配置 API key，请到设置页填写，或在 .env.local 设置 TAVILY_API_KEY 后重启服务。');
  }

  // ③ 发请求。AbortSignal.timeout 会在 10 秒后自动中止 fetch
  let response: Response;
  try {
    response = await fetch(TAVILY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query: q,
        max_results: limit,
        search_depth: 'basic',
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // 超时和断网分开提示，方便用户判断该重试还是检查网络
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error('联网搜索超时，请稍后重试。');
    }
    throw new Error('联网搜索请求失败，请检查网络后重试。');
  }

  // ④ HTTP 层错误：key 无效、额度用完、请求太频繁都会走到这里
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`联网搜索失败（HTTP ${response.status}）：${detail}`);
  }

  // ⑤ 解析结果。results 缺失时按空数组处理，不让页面崩
  const data = (await response.json()) as { results?: TavilyResult[] };
  const results = data.results ?? [];

  // ⑥ 只取需要的字段，并裁掉过长的正文
  return results.slice(0, limit).map(item => ({
    title: item.title,
    url: item.url,
    content: item.content.slice(0, contentChars),
    score: item.score,
  }));
}
