/**
 * ============================================================
 * 文件：app/api/image/route.ts —— 制作图片接口
 * ============================================================
 *
 * 【这个接口是干什么的】
 * 浏览器（图片工作台 /image）把「画面描述 + 尺寸 / 质量 / 张数 + 用哪一家」
 * POST 到这里，本文件负责：
 *   ① 限流（同一 IP 一个窗口内最多几次，和聊天 / 圆桌分开计数）
 *   ② 清洗请求体：byok 走 cleanByokPayload，出图参数走 cleanImageRequest
 *   ③ 挑本次要用的那一家出图厂商（必须启用且带自己的 key）
 *   ④ 调 lib/tools/generate-image.ts 去请求用户填的 OpenAI 兼容端点
 *   ⑤ 把清洗后的图片（网址或 base64）返回给界面，并把失败翻成中文
 *
 * 【为什么是一个独立接口，不塞进 /api/chat】
 * 出图是「用户主动发起的重操作」：要选尺寸、质量、张数，可能等几十秒，
 * 还常常一次要几张。塞进聊天流里既不好调参数，也容易把几 MB 的图片数据
 * 混进模型上下文和会话存档，反而弄巧成拙。独立接口让主聊天链路**零改动**，
 * 设置页 / 工作台 / 服务端各管一段，边界和 /api/roundtable 一样清楚。
 *
 * 【密钥红线（和 lib/byok.ts 的新红线一致）】
 * 用户自己的 key 允许存本机 localStorage、随请求发给自己的服务端；
 * 服务端绝不写日志、不进证据账本、不进响应头、不回显、不进导出文件、
 * 不缓存到模块级变量 —— 只在本次 POST 的局部变量里存在，用完即弃。
 * 响应头里出现的 X-Image-Provider 只是 image- 前缀的代号，不是密钥。
 *
 * 【环境变量兜底】
 * 项目定位是「AI 壳」，付费服务默认都要用户自己填 key。
 * 但和聊天厂商一样保留一个可选兜底：若请求没带图片厂商，且部署者
 * 在 .env.local 里设了 IMAGE_API_KEY，则用 IMAGE_BASE_URL / IMAGE_MODEL
 * 组一份临时配置。没设就给中文提示，绝不会拿聊天厂商的 key 去试出图。
 *
 * 【错误怎么处理】
 * 这个接口不是 SSE 流，只是普通 JSON 响应，所以所有失败都能直接返回
 * 带状态码的中文纯文本，前端用 res.ok 判断即可，比聊天接口简单。
 */
import { cleanByokPayload } from '@/lib/byok';
import { limitOf, serverLimitFromEnv } from '@/lib/limits';
import {
  cleanImageRequest,
  imageProviderFor,
  DEFAULT_IMAGE_BASE_URL,
  DEFAULT_IMAGE_MODEL,
} from '@/lib/image';
// 服务端出图模块：generateImageHttp 负责真的发请求，ImageRuntime 是它
// 需要的「地址 / key / 模型」这三项配置的类型，形状只在那里定义一次。
import { generateImageHttp, type ImageRuntime } from '@/lib/tools/generate-image';
import { checkRateLimit } from '@/lib/rate-limit';
import { logEvent, recordRequest } from '@/lib/observability';

/**
 * 平台执行时间上限（秒）。Vercel Hobby 是 60 秒，Next.js 会据此截断请求。
 * 设置页里的「图片生成超时」可以调得更大，但真到公网部署仍以平台上限为准，
 * README 里也写明了这一点，避免用户以为调了就一定生效。
 */
export const maxDuration = 60;

/** 被限流 / 校验挡下时统一记一笔，避免几个 400 分支各写一遍 */
function recordBlocked(startedAt: number, reason: string) {
  recordRequest({
    at: Date.now(), route: 'image', outcome: 'blocked',
    durationMs: Date.now() - startedAt, note: reason,
  });
}

export async function POST(req: Request) {
  // 记下请求进来的时刻，用于最后统计耗时（可观测性）。
  const startedAt = Date.now();

  // ⓪ 限流检查：放在最前面，被挡下的请求连请求体都不该解析。
  // key 前缀 image: 让「出图次数」和聊天 / 圆桌分开计数，
  // 免得搜索打多了导致画不了图，也不让出图把聊天的名额吃掉。
  const forwarded = req.headers.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim() || 'local';
  const limit = checkRateLimit(
    `image:${ip}`, Date.now(),
    serverLimitFromEnv('rateWindowMs', process.env),
    serverLimitFromEnv('rateMaxRequests', process.env),
  );
  if (!limit.allowed) {
    recordBlocked(startedAt, '出图限流挡下');
    logEvent({ event: 'image_blocked', reason: 'rate_limit' });
    return new Response(`出图请求太频繁，请约 ${limit.retryAfter} 秒后再试。`, {
      status: 429,
      headers: { 'Retry-After': String(limit.retryAfter) },
    });
  }

  // ① 解析请求体。类型写成 unknown：来源不可信，必须交给纯函数洗过再用。
  let payload: { image?: unknown; byok?: unknown };
  try {
    payload = await req.json();
  } catch {
    recordBlocked(startedAt, '请求体不是合法 JSON');
    return new Response('请求体不是合法的 JSON。', { status: 400 });
  }

  // ② 清洗。byok 里含用户设置（厂商、限制覆盖值），image 里是这次的出图参数。
  // 两处都用同一份注册表现取现用：设置页调过的值立刻生效，没调过就是默认值。
  const byok = cleanByokPayload(payload.byok);
  const imageReq = cleanImageRequest(payload.image, byok.limits);
  if (!imageReq.prompt) {
    recordBlocked(startedAt, '没有画面描述');
    return new Response('请输入画面描述（提示词）后再生成。', { status: 400 });
  }

  // ③ 挑厂商。优先用请求里指定的那家；没指定就取清单里第一家可用的。
  const picked = imageProviderFor(byok.imageProviders, imageReq.providerId);
  // 运行配置：只留这一家真正要用的三项，绝不把整包 byok 交给 HTTP 模块。
  let runtime: ImageRuntime;
  let providerId = '';
  if (picked) {
    runtime = { baseURL: picked.baseURL, apiKey: picked.apiKey, model: picked.model };
    providerId = picked.id;
  } else {
    // ④ 环境变量兜底（可选）。没带图片厂商、且部署者预置了 key 才走这里。
    // 注意这里用 process.env 只在服务端读取，值不会出现在任何响应里。
    const envKey = process.env.IMAGE_API_KEY ?? '';
    if (!envKey) {
      recordBlocked(startedAt, '没有可用的出图厂商');
      return new Response(
        '还没有可用的出图厂商：请到「设置 · 密钥与模型」添加一家支持 /images/generations 的端点并填好 key。',
        { status: 400 },
      );
    }
    runtime = {
      baseURL: process.env.IMAGE_BASE_URL || DEFAULT_IMAGE_BASE_URL,
      apiKey: envKey,
      model: process.env.IMAGE_MODEL || DEFAULT_IMAGE_MODEL,
    };
    providerId = 'image-env';
  }

  // 超时从注册表取（默认 60 秒，设置页可调）。
  const timeoutMs = limitOf(byok.limits, 'imageTimeoutMs');

  try {
    // ⑤ 真的去调厂商。req.signal 传进去：用户关掉页面时顺手取消厂商请求，不白等。
    const result = await generateImageHttp(runtime, imageReq, timeoutMs, byok.limits, req.signal);

    // 成功：只回「代号 / 张数 / 耗时」这类统计头，绝不回显 key 或提示词正文。
    const headers: Record<string, string> = {
      'Cache-Control': 'no-store',
      'X-Image-Provider': providerId,
      'X-Image-Count': String(result.images.length),
      'X-Image-Elapsed-Ms': String(result.elapsedMs),
      'X-RateLimit-Remaining': String(limit.remaining),
    };
    recordRequest({
      at: Date.now(), route: 'image', outcome: 'ok',
      durationMs: Date.now() - startedAt,
      note: `出图 ${result.images.length} 张`,
    });
    // 结构化日志只记英文代号与数字：不含提示词正文、不含密钥、不含图片数据。
    logEvent({
      event: 'image_finish', provider: providerId, model: runtime.model,
      count: result.images.length, durationMs: Date.now() - startedAt,
    });
    return Response.json(result, { headers });
  } catch (error) {
    // 中文错误文案由 generateImageHttp / explainImageError 生成，直接透传给界面。
    const text = error instanceof Error ? error.message : '出图失败，请稍后重试。';
    recordRequest({
      at: Date.now(), route: 'image', outcome: 'error',
      durationMs: Date.now() - startedAt, note: text.slice(0, 120),
    });
    logEvent({ event: 'image_failed', provider: providerId, reason: text.slice(0, 120) });
    return new Response(text.slice(0, 300), { status: 400 });
  }
}
