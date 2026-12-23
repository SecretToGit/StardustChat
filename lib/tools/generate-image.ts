/**
 * ============================================================
 * 文件：lib/tools/generate-image.ts —— 真正去调「出图端点」的服务端模块
 * ============================================================
 *
 * 【它和 lib/image.ts 的分工】
 * lib/image.ts 是纯逻辑层：只算「参数合不合法」「请求体长什么样」「返回怎么洗」，
 * 不碰网络、不读环境变量，浏览器和测试都能 import。
 * 本文件是**服务端专用**的那一半：拿着已经清洗好的参数，真的发一次 HTTP POST。
 * 分成两个文件的原因和 lib/tools/web-search.ts（调 Tavily）完全一样：
 * 规则可单测、密钥不外泄、浏览器打不进来的代码不会被打包进前端。
 *
 * 【为什么不能用 'use client'】
 * 这里要拿明文 apiKey 放进 Authorization 头。客户端组件会被打进浏览器，
 * 密钥就可能出现在网络面板 / 打包产物里，所以本文件只能在服务端运行。
 *
 * 【走的协议】
 * OpenAI 兼容的 POST {baseURL}/images/generations。绝大多数厂商、
 * 中转站和本地出图服务都提供这个形状，所以「添加不同厂家的出图 key」
 * 不需要为每家装一个 SDK 包。
 *
 * 【红线：密钥怎么走】
 * apiKey 只作为本函数参数里的局部变量存在，出现在一次 fetch 的请求头里，
 * 用完即弃：不写日志、不进指标、不进返回值、不缓存到模块级变量。
 * 错误信息里也只放中文说明，不放请求头。
 *
 * 【零基础提示】
 * fetch 是浏览器和 Node 都内置的「发 HTTP 请求」函数；
 * AbortSignal 是「取消信号」，用来实现超时和「浏览器关掉了就别再等」。
 */
import {
  imageEndpoint,
  buildImageBody,
  cleanImageResult,
  explainImageError,
  type ImageRequest,
  type ImageResult,
} from '../image.ts';
import type { LimitOverrides } from '../limits.ts';

/** 一次调用所需的运行配置：地址、密钥、模型名，三项都来自用户设置（或环境变量兜底） */
export type ImageRuntime = {
  baseURL: string;
  apiKey: string;
  model: string;
};

/**
 * generateImageHttp(config, req, timeoutMs, overrides, outerSignal)：出图主函数。
 *
 * 参数说明：
 * - config      用哪一家的地址 / key / 模型（本函数不自己去读 process.env，保持职责单一）
 * - req         已经过 cleanImageRequest 洗过的请求参数
 * - timeoutMs   这次允许等多久，来自限制注册表 imageTimeoutMs
 * - overrides   用户调过的限制值，用来夹「返回几张图 / 单张 base64 多大」
 * - outerSignal 浏览器断开时由 req.signal 传进来，能顺手取消厂商请求
 *
 * 返回：清洗后的 ImageResult；任何失败都 throw 一个**中文** Error，
 * 由 /api/image 统一翻成 HTTP 响应，不会把英文堆栈给用户看。
 */
export async function generateImageHttp(
  config: ImageRuntime,
  req: ImageRequest,
  timeoutMs: number,
  overrides: LimitOverrides,
  outerSignal?: AbortSignal,
): Promise<ImageResult> {
  // 记下开始时刻：只用来算「这次出图花了多久」，放进结果里给界面显示。
  const startedAt = Date.now();

  // 超时信号：到点自动 abort。timedOut 标记用于把「超时」和「用户点了停止」区分开，
  // 两者的底层都是 AbortError，不区分的话错误文案会写错。
  const timeout = AbortSignal.timeout(timeoutMs);
  let timedOut = false;
  timeout.addEventListener('abort', () => { timedOut = true; }, { once: true });
  // AbortSignal.any：任意一个信号触发就取消（浏览器断开 或 超时）。
  const signal = AbortSignal.any(outerSignal ? [timeout, outerSignal] : [timeout]);

  let response: Response;
  try {
    response = await fetch(imageEndpoint(config.baseURL), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Bearer 是 OpenAI 兼容接口的固定写法；config.apiKey 只在这一行出现
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(buildImageBody(req, config.model)),
      signal,
      // 出图每次都是新结果，绝不缓存响应
      cache: 'no-store',
    });
  } catch (error) {
    // 主动断开（用户关页面 / 点停止）不该被当成故障报错，交给上层安静结束。
    if (outerSignal?.aborted && !timedOut) throw error;
    if (timedOut) {
      throw new Error(`出图超时（${timeoutMs / 1000} 秒内没有返回结果），可以在设置页调大「图片生成超时」，或换一家厂商。`);
    }
    throw new Error('连不上出图服务，请检查接口地址、网络 / 代理后重试。');
  }

  // HTTP 状态码不是 2xx：先读一小段响应正文，再交给纯逻辑翻成中文。
  // 只读前 200 字（explainImageError 里再截一次），避免把厂商回显的一大段内容带进日志。
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(explainImageError(response.status, text));
  }

  // 2xx 也不代表一定有图：解析失败给空对象，后面统一判断「返回 0 张」的情况。
  const raw: unknown = await response.json().catch(() => ({}));
  const result = cleanImageResult(raw, req, config.model, overrides, Date.now() - startedAt);

  if (result.images.length === 0) {
    throw new Error(
      '出图服务返回成功但没有可用图片：可能是该模型不支持所选尺寸 / 质量，' +
      '也可能是返回的图片超过了「单张 base64 上限」被安全过滤。换一组参数再试。',
    );
  }
  return result;
}
