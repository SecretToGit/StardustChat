/**
 * ============================================================
 * 文件：app/api/chat/route.ts —— 聊天接口（整个项目最核心的文件）
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 浏览器把「整段对话 + 选了哪家厂商」POST 到这里，本文件负责：
 *   ① 校验请求、裁剪过长历史
 *   ② 调用模型，拿到流式结果
 *   ③ 把结果转成 SSE 流，边生成边发给浏览器
 *   ④ 生成结束时把 token 用量一起告诉前端
 *   ⑤ 把各种失败翻译成用户看得懂的中文（第 11 步新增）
 *
 * 【错误分两类，处理方式完全不同】
 * - 发生在「开始流之前」的错误（请求体坏了、key 没配、厂商名不认识）：
 *   这时还没有流，只能自己 try/catch，返回一个带状态码的普通 Response。
 * - 发生在「流进行中」的错误（超时、厂商限流、网络断）：
 *   这时 HTTP 200 已经发出去了，无法再改状态码，只能通过 onError 把
 *   一段中文错误当「流里的一个错误片段」发给前端。
 */

import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  streamText,
  toUIMessageStream,
  type UIMessage,
} from 'ai';
import { resolveModel } from '@/lib/models';
// 从预设清单里取出「这个角色对应的系统指令」。
// 这里 import 的是同一份纯数据，没有任何服务端专有逻辑，
// 所以客户端 import 它也不会泄露 key（key 只由 lib/models.ts 在服务端读）。
import { instructionsOf } from '@/lib/presets';

export const maxDuration = 30;

/** 超时时间：比 maxDuration(30s) 早 5 秒，留出把错误消息发回前端的时间 */
const TIMEOUT_MS = 25_000;

const MAX_CONTEXT_CHARS = 12_000;

/** 把一条消息里的纯文本抽出来，用于估算长度（非文本片段不占预算） */
function textOf(message: UIMessage) {
  return message.parts
    .map(part => (part.type === 'text' ? part.text : ''))
    .join('');
}

/**
 * 从最新消息往回保留，超预算就停；并保证第一条不是孤立的 assistant 回复。
 *
 * 【budget 参数是干什么的】
 * 原来这里写死用 MAX_CONTEXT_CHARS（12000 字符）。改成可传参，默认还是 12000，
 * 所以现在的普通聊天完全不受影响。
 * 为什么现在就要留这个口子：以后做「多模型圆桌讨论」，多个 AI 的发言会拼成
 * 很长的历史，需要按「轮」而不是按字符保留，那时会传一个不同的预算进来。
 * 它不是空壳参数 —— 下面两处 if 真的在用 budget 做判断。
 */
function truncate(messages: UIMessage[], budget = MAX_CONTEXT_CHARS) {
  const kept: UIMessage[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const next = chars + textOf(messages[i]).length;
    if (next > budget && kept.length > 0) break;
    kept.unshift(messages[i]);
    chars = next;
    if (next > budget) break;
  }
  while (kept.length > 0 && kept[0].role !== 'user') kept.shift();
  return kept;
}


/**
 * explain(error, timedOut)：把各种错误翻译成用户能看懂的一句话。
 *
 * 为什么必须翻译：厂商返回的原始错误是英文（401 Unauthorized、
 * 429 rate limit exceeded...），直接显示给用户等于没说。
 * 参数 timedOut 用来区分「超时」和「用户自己点了停止」——两者底层
 * 都是 AbortError，分不清的话，用户主动停止也会弹一条错误。
 */
function explain(error: unknown, timedOut: boolean) {
  if (timedOut) return `请求超时（${TIMEOUT_MS / 1000} 秒内没有返回完整回答），请重试，或在左侧换一家模型。`;
  if (error instanceof Error) {
    const msg = error.message || '';
    if (error.name === 'AbortError') return '生成已中断。';
    if (/401|unauthorized|invalid api key|invalid_api_key/i.test(msg)) {
      return 'API key 无效或已过期，请检查 .env.local 后重启 npm run dev。';
    }
    if (/429|rate.?limit|quota/i.test(msg)) return '请求太频繁或额度用完（限流），请等几秒再试，或换一家模型。';
    if (/ENOTFOUND|ECONNREFUSED|fetch failed|network/i.test(msg)) {
      return '连不上模型服务，请检查网络 / 代理后重试。';
    }
    if (/model.*(not.*found|does not exist)|invalid model/i.test(msg)) {
      return '模型名不存在，请到 lib/models.ts 修改该厂商的 model 字段。';
    }
    return msg.slice(0, 200) || '请求失败，请稍后重试。';
  }
  return '请求失败，请稍后重试。';
}

export async function POST(req: Request) {
  // timedOut 会被闭包读取：流式过程中超时信号一触发就置 true，
  // 之后 explain() 才能知道「这次 AbortError 是超时，不是用户点停止」。
  let timedOut = false;
  const explainError = (error: unknown) => explain(error, timedOut);

    // preset 是可选的：老版本页面不传它，就落回默认角色，不会报错
  let payload: { messages?: UIMessage[]; model?: string; preset?: string };

  try {
    payload = await req.json();
  } catch {
    return new Response('请求体不是合法的 JSON。', { status: 400 });
  }
  const messages = payload.messages ?? [];
  const model = payload.model ?? '';
    // 没传就存空字符串，交给 instructionsOf 兜底成「通用助手」
  const preset = payload.preset ?? '';


  // ② 裁剪历史。context 为空说明历史全是 assistant（异常数据），
  //    继续发给模型只会拿到一个看不懂的 400，直接在这里挡住。
  const context = truncate(messages);
  if (context.length === 0) {
    return new Response('没有可发送的用户消息，请重新输入。', { status: 400 });
  }
  const dropped = messages.length - context.length;
  const headers = {
    'X-Context-Kept': String(context.length),
    'X-Context-Dropped': String(dropped),
  };

  // ③ 造模型对象。这一步在「开始流之前」，抛错不会进流，
  //    必须自己兜住 —— 切到没配 key 的厂商走的就是这里。
  let modelInstance: ReturnType<typeof resolveModel>;
  try {
    modelInstance = resolveModel(model);
  } catch (error) {
    return new Response(explainError(error), { status: 400, headers });
  }

  // ④ 超时信号。AbortSignal.any = 两个信号任意一个触发就中止：
  //    浏览器断开（req.signal）或超时（timeout）都能取消模型请求。
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  timeout.addEventListener('abort', () => { timedOut = true; }, { once: true });

  // ⑤ 发起流式调用
  const result = streamText({
    model: modelInstance,
       // 原来是写死的一句话，现在按前端传来的 preset 去 PRESETS 里查。
    // 传了不认识的 id（篡改请求、旧缓存）会自动退回默认角色，不会抛错。
    instructions: instructionsOf(preset),
    messages: await convertToModelMessages(context),
    abortSignal: AbortSignal.any([req.signal, timeout]),
  });

  // ⑥ 流式错误靠 onError 处理：它返回的字符串会成为前端 error.message。
  //    这一步之后 HTTP 状态码已经发出去了，改不了，只能把错误塞进流里。
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
           // messageMetadata：生成结束（finish 事件）时，把「这条消息的附加信息」
      // 拼进流里发给前端，前端会把它存到 message.metadata 上。
      // metrics 里除 usage 外，现在多带两个字段：
      //   model  这个请求用的是哪家厂商（存英文代号，如 deepseek）
      //   preset 用的是哪个角色（如 translate）
      // 为什么现在就要存：以后做「多模型并排」和「圆桌讨论」时，
      // 需要靠这两个字段区分「这句话是谁、用什么身份说的」。
      messageMetadata: ({ part }) =>
        part.type === 'finish'
          ? {
              usage: {
                inputTokens: part.totalUsage.inputTokens,
                outputTokens: part.totalUsage.outputTokens,
                totalTokens: part.totalUsage.totalTokens,
              },
              model,
              preset,
            }
          : undefined,

      onError: explainError,
    }),
    headers,
  });
}
