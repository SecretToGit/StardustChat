/**
 * ============================================================
 * 文件：app/api/roundtable/route.ts —— L4「多模型圆桌」接口
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 接收「问题 + 选了哪几家 + 讨论几轮 + 角色 + 编排模式」，让几家模型依次工作，
 * 边生成边用 SSE 推给浏览器。
 *
 * 【L4-B 两种模式】
 *   discuss ：多家轮流发言 → 交叉回应 → 汇总共识/分歧（原有行为）
 *   pipeline：起草 → 审校 → 定稿，三阶段分给不同模型，后一阶段看得到前一阶段产出
 * 接口层只做「按模式换一份 plans」，其余循环、提示词构造、data-* 片段、
 * 累计用量、错误容灾全部复用，所以旧模式零回归。
 *
 * 【和普通聊天接口的区别】
 *   /api/chat      ：一次请求 → 一个模型 → 一条助手消息
 *   /api/roundtable：一次请求 → 多次模型调用 → 仍是**一条**助手消息，
 *                    里面按「发言块」分组展示（详见下面 data-* 的说明）
 * 两个接口互不调用、互不修改：/api/chat 保持一行不改，旧聊天路径零回归。
 *
 * 【为什么一个流里能装下多家发言，却不会变成多条消息】
 * AI SDK 7 的 createUIMessageStream 允许我们手动 write 各种 chunk。
 * 这里用「数据片段」type: 'data-roundtable' 表示一块发言，
 * 每块分配固定 id（turn-0、turn-1…）；边生成边用同一个 id 重复写，
 * 客户端 processUIMessageStream 会**更新同一个 part**，不是无限追加新 part。
 * 于是界面看到的是「几块发言各自实时变长」，而 useChat 只需处理一条消息。
 * 这条写法已核对 ai@7.1.1 的类型与实现，不是猜测。
 *
 * 【为什么不在一个流里造多条 assistant 消息】
 * 客户端 useChat 只有「续传流」(resume-stream) 才会因 messageId 变化新建消息；
 * 正常提交时 resetStateOnMessageIdChange = false，多次 start 会让 parts 累积，
 * 得到「内容越滚越长」的错误结果。所以刻意只发一次 start、一次 finish。
 *
 * 【无状态与成本防线】
 * - 所有统计（累计用量、已完成发言）都是 POST 函数内的局部变量；
 * - 参与模型必须来自 available() 且 configured，轮数 1~2，最多 3 家；
 *   模式只能是 discuss / pipeline，非法值在 parseRoundtable 就被挡下；
 * - 每次发言 maxOutputTokens 600，问题与上下文都有字符上限；
 * - 默认**不注册任何工具**，圆桌不花 Tavily 额度；
 * - 整体 90 秒超时 + 每 IP 独立限流，req.signal 断开即中止。
 */

import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  type UIMessage,
} from 'ai';

import { available, resolveModel } from '@/lib/models';
// BYOK：清洗请求体里的用户配置、把自定义厂商合并进白名单、按家取覆盖配置与输出上限。
// 和 /api/chat 用同一份纯函数，规则不会两边漂移；byok 同样只在 POST 局部变量里存在。
import { cleanByokPayload, mergeProviderOptions, providerOverride, outputTokensFor } from '@/lib/byok';
import { instructionsOf } from '@/lib/presets';
import { checkRateLimit } from '@/lib/rate-limit';
// 可观测性：和普通聊天共用一份进程内指标与结构化日志。
// 只记数字、英文代号和中文简述，绝不记请求正文或 key。
import { logEvent, recordRequest, bumpCounter } from '@/lib/observability';
import {
  parseRoundtable,
  planTurns,
  planPipelineTurns,
  PIPELINE_PHASES,
  buildPrompt,
  instructionsFor,
  type RoundtableTurn,
} from '@/lib/roundtable';
// 限制注册表：本路由所有「写死的数」都改成从这里按本次请求的用户设置现取。
import { limitOf, serverLimitFromEnv } from '@/lib/limits';

/** Vercel 上的最长执行时间（本地 dev 不受限制）。圆桌会串行调多次模型，给足余量 */
export const maxDuration = 100;

/**
 * 下面这些「写死的数」现在全部登记在 lib/limits.ts，由 limitOf(byok.limits, ...)
 * 在本次请求里取；默认值一字未改，所以不改设置时行为完全相同。
 *
 * 其中最典型的是「单次发言的输出上限」：讨论要简明，也防住某一家突然长篇大论。
 * 默认 1000 而不是 600：像 hy4-flash 这类「思考模型」会先把 token
 * 花在 reasoning_content 上，预算太小会出现「思考完了、正文一个字没有」。
 * 指令里已要求 300 / 400 字以内，正常情况用不到这么多，这里只是留余量。
 * 用户现在可以在设置页「多模型圆桌」分组里把它调大或调小。
 */

/**
 * lastUserText(messages)：倒序找最后一条用户消息，取出纯文本。
 * 和 /api/chat 的写法一致（7.x 的消息没有 .content，文本在 parts 里）。
 * 截到 questionChars：圆桌里这一段会被送进每一位参与者的上下文，
 * 不截断等于把成本乘以「发言次数」。默认仍是 4000 字符，设置页可调。
 */
function lastUserText(messages: UIMessage[], questionChars = 4000): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    return m.parts
      .map(part => (part.type === 'text' ? part.text : ''))
      .join('')
      .trim()
      .slice(0, questionChars);
  }
  return '';
}

/**
 * collectHistory(messages)：把「之前几轮圆桌」的发言块捞出来。
 *
 * 【为什么需要】用户看完讨论后追问一句，是同一个会话里的第二场圆桌。
 * 带上次的结论，新一场才有上下文，而不是每次都从零开始。
 *
 * 【怎么认】助手消息的 parts 里，type === 'data-roundtable' 的就是发言块，
 * 它的 data 是 lib/roundtable.ts 定义的 RoundtableTurn 形状。
 * 只收 status === 'done' 的，失败 / 生成中的不当依据；
 * 最多留 maxTurns 块、每块文本截到 turnChars，避免历史无限膨胀；
 * 两者默认仍是 12 块 / 1200 字符，设置页可调。
 */
function collectHistory(
  messages: UIMessage[],
  turnChars = 1200,
  maxTurns = 12,
): RoundtableTurn[] {
  const out: RoundtableTurn[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const part of m.parts) {
      if (part.type !== 'data-roundtable') continue;
      const data = (part as { data?: unknown }).data;
      if (!data || typeof data !== 'object') continue;
      const t = data as RoundtableTurn;
      if (t.status !== 'done' || typeof t.text !== 'string' || !t.text.trim()) continue;
      out.push({ ...t, text: t.text.slice(0, turnChars) });
      if (out.length >= maxTurns) return out;
    }
  }
  return out;
}

/**
 * explain(error)：把厂商的英文错误翻成中文。
 * 和 /api/chat 的 explain 是同一套判断思路，但这里更短：
 * 圆桌里单家出错不会中断整场，错误文案会显示在那一家自己的发言块上。
 */
function explain(error: unknown): string {
  if (error instanceof Error) {
    const msg = error.message || '';
    if (error.name === 'AbortError') return '生成已中断。';
    if (/401|unauthorized|invalid api key|invalid_api_key/i.test(msg)) return 'API key 无效或已过期。';
    if (/429|rate.?limit|quota/i.test(msg)) return '请求太频繁或额度用完。';
    if (/ENOTFOUND|ECONNREFUSED|fetch failed|network/i.test(msg)) return '连不上模型服务。';
    return msg.slice(0, 200) || '请求失败，请稍后重试。';
  }
  return '请求失败，请稍后重试。';
}

export async function POST(req: Request) {
  // 记下请求进来的时刻，最后统计整场圆桌耗时（可观测性）。
  const startedAt = Date.now();

  /** 被限流 / 校验挡下时统一记一笔，避免四个 400 分支各写一遍 */
  const recordBlocked = (reason: string) => {
    recordRequest({
      at: Date.now(), route: 'roundtable', outcome: 'blocked',
      durationMs: Date.now() - startedAt, note: reason,
    });
  };

  // ⓪ 限流：和 /api/chat 用同一个纯逻辑模块，但 key 加前缀分开计数。
  // 圆桌一次请求会串行调好几次模型，不该挤占普通聊天的 10 次名额；
  // 反过来普通聊天打太多次也不该影响圆桌。仍是进程内、重启清零的软防线。
  const forwarded = req.headers.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim() || 'local';
  // 和 /api/chat 一样：窗口与次数从环境变量读（服务端全局，不随请求体走）。
  const limit = checkRateLimit(
    `roundtable:${ip}`, Date.now(),
    serverLimitFromEnv('rateWindowMs', process.env),
    serverLimitFromEnv('rateMaxRequests', process.env),
  );
  if (!limit.allowed) {
    recordBlocked('圆桌限流挡下');
    logEvent({ event: 'roundtable_blocked', reason: 'rate_limit' });
    return new Response(`圆桌请求太频繁，请约 ${limit.retryAfter} 秒后再试。`, {
      status: 429,
      headers: { 'Retry-After': String(limit.retryAfter) },
    });
  }

  // ① 解析请求体。所有字段都按「可选 + 严格校验」处理，见 lib/roundtable.ts 的 parseRoundtable。
  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    recordBlocked('请求体不是合法 JSON');
    return new Response('请求体不是合法的 JSON。', { status: 400 });
  }
  const messages = Array.isArray(payload.messages) ? payload.messages as UIMessage[] : [];

  // ② 清洗 BYOK 配置并校验圆桌参数。
  // 白名单 = 服务端 available() 合并「用户在设置页自己加/覆盖的厂商」后、
  // configured 为 true 的那几家。同一份 merged 清单同时喂给下拉框、圆桌校验和 labels，
  // 所以新加的厂商会**自动同步进圆桌候选**，不需要额外接口或注册表改动。
  // 「选了没配 key 的厂商」在解析阶段就被挡下，不会走到 resolveModel 才发现。
  const byok = cleanByokPayload(payload.byok);
  const usable = mergeProviderOptions(available(), byok.providers).filter(m => m.configured);
  const parsed = parseRoundtable(
    payload, usable,
    limitOf(byok.limits, 'roundtableMaxModels'),
    limitOf(byok.limits, 'roundtableMaxRounds'),
  );
  if (!parsed.ok) {
    recordBlocked(parsed.error.slice(0, 120));
    return new Response(parsed.error, { status: 400 });
  }
  const config = parsed.config;

  // ③ 本轮问题。空问题没必要让 3 家模型空转。
  const question = lastUserText(messages, limitOf(byok.limits, 'roundtableQuestionChars'));
  if (!question) {
    recordBlocked('没有可发送的用户消息');
    return new Response('没有可发送的用户消息，请重新输入。', { status: 400 });
  }

  const labels = new Map(usable.map(m => [m.id, m.label]));
  // L4-B：两种编排模式只是「换一份发言计划」。
  // discuss 走原来的轮次 + 汇总；pipeline 走起草 → 审校 → 定稿三阶段。
  // 下面 for 循环、buildPrompt、data-* 片段、metadata 全都照旧复用。
  const isPipeline = config.mode === 'pipeline';
  const plans = isPipeline ? planPipelineTurns(config, labels) : planTurns(config, labels);
  const phases = isPipeline ? PIPELINE_PHASES.map(p => p.label) : [];
  const history = collectHistory(
    messages,
    limitOf(byok.limits, 'roundtableTurnChars'),
    limitOf(byok.limits, 'roundtableHistoryTurns'),
  );
  logEvent({
    event: 'roundtable_start', mode: config.mode ?? 'discuss',
    models: config.models, rounds: config.rounds, turns: plans.length,
  });

  // ④ 超时信号：浏览器断开（req.signal）或 90 秒到点，都能取消尚在进行的模型请求。
  const timeout = AbortSignal.timeout(limitOf(byok.limits, 'roundtableTimeoutMs'));
  const signal = AbortSignal.any([req.signal, timeout]);

  // ⑤ 本场圆桌的「账本」，全部是 POST 内的局部变量 —— 接口依然无状态。
  // completed 会喂给 buildPrompt，让后发言的模型看得到前面的观点。
  const completed: RoundtableTurn[] = [];
  const total = { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 };

  // ⑥ 创建一条 UI 消息流。execute 里的 writer 就是「往 SSE 里写片段」的笔。
  const stream = createUIMessageStream({
    // onError 只兜住 execute 里没被我们 try/catch 接住的异常，
    // 返回的中文会变成流里的 error 片段，前端 errorText() 原样显示。
    // execute 里没被各家 try/catch 接住的异常会走到这里。
    // 除了翻成中文，也记一笔失败指标（单家失败不进这里，那块自己标 failed）。
    onError: error => {
      const text = explain(error);
      recordRequest({
        at: Date.now(), route: 'roundtable', outcome: 'error',
        durationMs: Date.now() - startedAt, note: text.slice(0, 120),
      });
      logEvent({ event: 'roundtable_error', reason: text.slice(0, 120) });
      return text;
    },
    execute: async ({ writer }) => {
      // 一次 start：告诉客户端「新建一条助手消息」。
      // roundtable 字段放进 metadata，身份信息不塞正文 —— 沿用项目一贯约定。
      writer.write({
        type: 'start',
        messageId: crypto.randomUUID(),
        messageMetadata: {
          roundtable: {
            models: config.models,
            rounds: config.rounds,
            turns: plans.length,
            mode: config.mode ?? 'discuss',
            phases,
          },
        },
      });

      // 按计划**串行**依次发言。串行是刻意的：
      // 下一位要能看到上一位的完整发言，并行就做不到「互相回应」。
      for (const plan of plans) {
        // 先写一块空发言（status=streaming），界面立刻出现「谁正在说」。
        const initial: RoundtableTurn = {
          ...plan,
          text: '',
          status: 'streaming',
        };
        writer.write({ type: 'data-roundtable', id: plan.id, data: initial });

        try {
          // 给这一位拼输入：本轮问题 + 上一场讨论 + 本场已完成的发言。
          const prompt = buildPrompt(
            question, [...history, ...completed],
            limitOf(byok.limits, 'roundtableQuestionChars'),
            limitOf(byok.limits, 'roundtableTurnChars'),
            limitOf(byok.limits, 'roundtablePromptChars'),
          );
          const result = streamText({
            // 只把「这一家」的覆盖配置传进去：有用户 key 就用用户的，否则走环境变量兜底。
            model: resolveModel(plan.modelId, providerOverride(byok, plan.modelId)),
            instructions: instructionsFor(plan, instructionsOf(config.preset)),
            prompt,
            // 用户在设置页给这家单独设了输出上限就用它；没设仍用圆桌的保底值 1000。
            maxOutputTokens: outputTokensFor(byok, plan.modelId)
              ?? limitOf(byok.limits, 'roundtableOutputTokens'),
            abortSignal: signal,
            // 刻意不传 tools：圆桌不联网、不花 Tavily 额度，
            // 也避免 N 家 × R 轮的搜索成本被放大。
          });

          // 手动消费文本流：每来一个增量就把它拼进 text，
          // 再用同一个 id 写一次完整 data —— 客户端据此更新同一块内容。
          let text = '';
          for await (const delta of result.textStream) {
            text = (text + delta).slice(0, limitOf(byok.limits, 'roundtablePromptChars'));
            writer.write({
              type: 'data-roundtable',
              id: plan.id,
              data: { ...plan, text, status: 'streaming' },
            });
          }

          // usage 是 Promise，要等流结束才有最终值。
          const usage = await result.usage;
          const piece = {
            inputTokens: usage.inputTokens ?? 0,
            outputTokens: usage.outputTokens ?? 0,
            totalTokens: usage.totalTokens ?? 0,
          };
          total.inputTokens += piece.inputTokens;
          total.outputTokens += piece.outputTokens;
          total.totalTokens += piece.totalTokens;
          total.calls += 1;

          // 【空正文兜底】思考模型可能把全部输出花在 reasoning_content 上，
          // result.textStream 一个字都没有。这时不能标成 done：
          // 界面会一直显示「正在等待模型响应…」，而且空内容也不该
          // 作为依据喂给后面的发言（buildPrompt 只收 status==='done'）。
          // 所以标成 failed 并给出可操作的中文说明，账单照记（钱确实花了）。
          if (!text.trim()) {
            writer.write({
              type: 'data-roundtable',
              id: plan.id,
              data: {
                ...plan,
                text: '',
                status: 'failed',
                usage: piece,
                error: '这一家没有生成正文（可能把输出全用在思考上），可重试或换一家模型。',
              },
            });
            continue;
          }

          const done: RoundtableTurn = {
            ...plan,
            text,
            status: 'done',
            usage: piece,
          };
          writer.write({ type: 'data-roundtable', id: plan.id, data: done });
          completed.push(done);
          // 累计「成功完成的发言块」数，供 /api/metrics 查看。
          bumpCounter('turns');
        } catch (error) {
          // 一家失败不拖垮整场：把中文原因写在这一块上，继续下一位。
          // 这正是「多厂商」的实际好处之一 —— 天然容灾。
          const failed: RoundtableTurn = {
            ...plan,
            text: '',
            status: 'failed',
            error: explain(error),
          };
          writer.write({ type: 'data-roundtable', id: plan.id, data: failed });
        }
      }

      // 整场结束：把这一笔请求记进指标与日志。
      // 圆桌即使有个别发言 failed 也算 ok —— 流正常走完了、用户拿到了内容；
      // 「几块完成 / 共几块」放在 note 与 roundtable metadata 里，信息不丢。
      recordRequest({
        at: Date.now(), route: 'roundtable', outcome: 'ok',
        durationMs: Date.now() - startedAt,
        usage: {
          inputTokens: total.inputTokens,
          outputTokens: total.outputTokens,
          totalTokens: total.totalTokens,
        },
        note: `${completed.length}/${plans.length} 块发言完成`,
      });
      logEvent({
        event: 'roundtable_finish', models: config.models,
        turns: plans.length, completed: completed.length,
        tokens: total.totalTokens, durationMs: Date.now() - startedAt,
      });

      // 一次 finish：把整场累计用量与配置回写到消息 metadata。
      // 客户端的 metadata 是「合并」语义，所以 start 里给的 roundtable 仍在。
      writer.write({
        type: 'finish',
        messageMetadata: {
          // 保持和 /api/chat 的 usage 完全同样的三个字段，
          // 前端 sessionUsage() 才能照常把这一场算进会话累计。
          usage: {
            inputTokens: total.inputTokens,
            outputTokens: total.outputTokens,
            totalTokens: total.totalTokens,
          },
          roundtable: {
            models: config.models,
            rounds: config.rounds,
            turns: plans.length,
            completed: completed.length,
            calls: total.calls,
            mode: config.mode ?? 'discuss',
            phases,
          },
        },
      });
    },
  });

  // ⑦ 交给 SDK 转成 SSE 响应。自定义头方便在 DevTools 里核对本场规模。
  return createUIMessageStreamResponse({
    stream,
    headers: {
      'X-Roundtable-Models': config.models.join(','),
      'X-Roundtable-Turns': String(plans.length),
      'X-Roundtable-Mode': config.mode ?? 'discuss',
      'X-RateLimit-Remaining': String(limit.remaining),
    },
  });
}
