/**
 * ============================================================
 * 文件：app/api/chat/route.ts —— 聊天接口（整个项目最核心的文件）
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 浏览器把「整段对话 + 选了哪家厂商 + 角色预设 + 运行模式」POST 到这里，本文件负责：
 *   ① 校验请求与限流（同一 IP 60 秒内最多 10 次），再裁剪过长历史（钉住的优先保留）
 *   ② 加载角色指令 / 研究模式指令，并检索本地知识库、把命中的资料拼进系统指令
 *   ③ 调用模型（选中厂商不可用时按注册表顺序自动降级），拿到流式结果
 *   ④ 把结果转成 SSE 流，边生成边发给浏览器
 *   ⑤ 生成结束时把 token 用量、工具统计、引用资料清单和「证据账本」一起回传前端
 *   ⑥ 把各种失败翻译成用户看得懂的中文（第 11 步新增）
 *   ⑦ 在关键节点打结构化日志、累计进程内指标（可观测性）
 *
 * 【⑤ 里的「证据账本」是什么】
 * 光存「你问了什么、AI 答了什么」，隔一周就不知道这条回答当时用了哪家模型、
 * 哪个角色、发了多少条历史、命中了哪几块资料、工具调了几次，也就无法复现。
 * 所以 finish 时用 lib/ledger.ts 的 buildLedgerEntry() 生成一条**不含正文**的
 * 运行记录（配置 + 统计 + 输入内容指纹），随 metadata 存进浏览器本地，
 * 并给一个可重算的 replayKey 供界面校验。规则只有一份纯函数，
 * 界面展示、导出文本、单测断言都 import 它，不会出现三套口径。
 * 限流特意排在所有步骤之前：被挡下的请求连请求体都不该解析，
 * 更不该走到模型调用，这样才真正省下成本。

 * 【错误分两类，处理方式完全不同】
 * - 发生在「开始流之前」的错误（请求体坏了、限流被挡、key 没配、厂商名不认识）：
 *   这时还没有流，只能自己 try/catch，返回一个带状态码的普通 Response。
 * - 发生在「流进行中」的错误（超时、厂商限流、网络断）：
 *   这时 HTTP 200 已经发出去了，无法再改状态码，只能通过 onError 把
 *   一段中文错误当「流里的一个错误片段」发给前端。
 */

import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
  tool,
  type UIMessage,
} from 'ai';
// zod：给工具参数写「形状校验」，模型必须按这个形状生成参数
import { z } from 'zod';

// available() 只返回 id/label/configured，用来排降级顺序；
// resolveModel() 才真正读取 key 并创建模型对象。
import { available, resolveModel } from '@/lib/models';
// 自动降级：纯逻辑，规则已由 tests/fallback.test.ts 验过。
import { pickModel } from '@/lib/fallback';
// 可观测性：结构化日志 + 进程内指标。只记数字与英文代号，绝不含 key。
import { logEvent, recordRequest, bumpCounter } from '@/lib/observability';
// 从预设清单里取出「这个角色对应的系统指令」。
// 这里 import 的是同一份纯数据，没有任何服务端专有逻辑，
// 所以客户端 import 它也不会泄露 key（key 只由 lib/models.ts 在服务端读）。
import { instructionsOf } from '@/lib/presets';
// 第 2 步写的搜索函数。它只负责调 Tavily，不知道 AI SDK 的存在
import { webSearch } from '@/lib/tools/web-search';
// 网页正文抓取：模型先搜索找到网址，再调用它读取完整页面内容
import { webFetch } from '@/lib/tools/web-fetch';
// v2 RAG：读取本地知识库 + 按关键词检索相关片段。
// 两个模块都只用到 node:fs / 纯计算，属于服务端专用，客户端不能 import。
import { loadChunks } from '@/lib/knowledge';
import { retrieve } from '@/lib/retrieve';
// 限流：判断这个 IP 在 60 秒内是不是已经打了太多次。
// 它是纯逻辑模块（不碰网络、不读环境变量），规则已由 tests/rate-limit.test.ts 验过。
// 注意这里用项目统一的 @/ 别名（由 Next 编译），与测试文件里写 .ts 后缀是两回事。
import { checkRateLimit } from '@/lib/rate-limit';
// 上下文裁剪算法已抽到 lib/context.ts：纯函数、前后端可共用同一份。
// 这里只 import 来用；界面上的「预算预演」也调同一份，
// 这样显示的保留 / 丢弃条数才和服务端真发的完全一致。
// isPinned 用来数「本次真正生效的钉住消息」，只写进响应头方便 DevTools 观察。
// textOf 用来给证据账本取每条上下文的纯文本（只算指纹，不写进账本）；
// 上下文预算由 lib/byok.ts 的 contextBudgetFor 给出（默认仍是 MAX_CONTEXT_CHARS）。
import { truncate, isPinned, textOf } from '@/lib/context';
// BYOK：用户自带密钥的纯逻辑层。这里只 import 纯函数（零依赖、不碰浏览器），
// 负责清洗请求体、合并厂商清单、按厂商取上下文预算与输出上限。
// ⚠️ 洗出来的 byok 只放在 POST 的局部变量里，绝不写日志 / 账本 / 响应头。
import {
  cleanByokPayload, mergeProviderOptions, providerOverride,
  contextBudgetFor, outputTokensFor, tavilyKeyFor,
} from '@/lib/byok';
// 限制注册表：limitOf 按「本次请求带的用户设置」取一个数，没设就回退默认值；
// serverLimitFromEnv 只用于「服务端全局」那几项（限流），从环境变量读、不随请求体走。
import { limitOf, serverLimitFromEnv } from '@/lib/limits';
// ③ 可复现会话：证据账本的生成规则（纯函数，不读 key、不发请求）。
// 服务端负责「生成」，界面负责「展示与校验」，两边共用这一份。
import { buildLedgerEntry } from '@/lib/ledger';


export const maxDuration = 60;

/** 普通聊天超时：给用户快速反馈，不让异常请求一直挂着 */
const TIMEOUT_MS = 25_000;

/**
 * 研究模式超时、工具预算、步数上限等默认值，现在统一登记在 lib/limits.ts，
 * 由 limitOf(byok.limits, '...') 在本次请求里取（设置页可调）。
 * 这里只保留 TIMEOUT_MS 一个常量，因为它要给下面的 explain() 当默认参数。
 *
 * 为什么「工具预算」不能被 stepCountIs() 代替：stopWhen 限制的是「模型被调用了几轮」，
 * 而同一步里模型可以并行发多个工具调用，实测出现过 7 步 / 9 次工具调用，
 * 所以必须按「真正执行次数」再卡一道。
 */

/**
 * 研究模式指令。
 * 它不是另一个角色预设，而是「怎样完成研究任务」的过程要求。
 * preset 仍然决定回答风格，例如翻译或写作；两者可以叠加。
 */
const RESEARCH_INSTRUCTIONS = `
你正在执行受控的多轮联网研究。请按以下要求完成：
1. 先拆解问题，确定需要验证的 3 到 5 个要点，不要急于给结论。
2. 使用 webSearch 从不同角度搜索，优先官方文档、原始论文和一手来源。
3. 使用 webFetch 阅读最相关的页面。正文被截断时，根据 nextStart 继续读取必要部分，不要重复读取同一段。
4. 对关键事实尽量交叉验证；来源互相矛盾时，明确说明分歧，不要强行编造一致结论。
5. 最终回答按「结论、关键依据、来源、不确定性」组织。
6. 引用使用 [1][2] 编号，并在末尾列出编号对应的完整网址。
7. 没有查到的内容必须说明未查到，禁止把猜测写成事实。
8. 工具轮数有限，优先完成最重要的问题，不要反复搜索相同关键词。
`.trim();


/**
 * 【上下文裁剪搬到哪去了】
 * textOf() / truncate() / MAX_CONTEXT_CHARS 原来写在这里，现在搬到 lib/context.ts。
 * 为什么搬：下一步要做「发送前的上下文预算预演」，界面必须和服务端
 * 用同一份算法，否则预演出来的保留 / 丢弃条数会是假数字。
 * 这个文件只在下面 ② 处调用 truncate(messages)，规则与搬迁前完全一致；
 * 详细注释和边界测试见 lib/context.ts 与 tests/context.test.ts。
 */

/**
 * lastUserText(messages)：倒序找出最后一条用户消息，取出其中的纯文本。
 * 为什么倒序：裁剪后的 context 末尾就是本轮问题，不拿几天前的旧问题去检索。
 * 为什么遍历 parts：AI SDK 7 里消息没有 .content，文本藏在 parts 里，
 * 写法和 lib/context.ts 的 textOf() 一致（只取 type === 'text' 的片段）。
 */
function lastUserText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    return m.parts.map(part => (part.type === 'text' ? part.text : '')).join('').trim();
  }
  return '';
}


/**
 * explain(error, timedOut, timeoutMs)：把各种错误翻译成用户能看懂的一句话。
 *
 * 为什么必须翻译：厂商返回的原始错误是英文（401 Unauthorized、
 * 429 rate limit exceeded...），直接显示给用户等于没说。
 * 参数 timedOut 用来区分「超时」和「用户自己点了停止」——两者底层
 * 都是 AbortError，分不清的话，用户主动停止也会弹一条错误。
 * timeoutMs 是本次请求真正使用的超时时间：普通聊天 25 秒、研究模式 55 秒。
 * 把它传进来，错误文案才不会把两种模式都写成同一个秒数。
 */
function explain(error: unknown, timedOut: boolean, timeoutMs = TIMEOUT_MS) {
  if (timedOut) return `请求超时（${timeoutMs / 1000} 秒内没有返回完整回答），请重试，或在左侧换一家模型。`;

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
  // 记下请求进来的时刻，用于最后统计耗时（可观测性）。
  // 放在最前面，才能把限流、解析、模型创建的时间一并算进去。
  const startedAt = Date.now();

  // 本次请求的短 id，用于把「一次 HTTP 请求」「响应头」「消息里的账本」
  // 「终端里的结构化日志」四者对上号。写法与页面里生成会话 id 一致。
  // 它只是人眼用的标签，不参与 replayKey 计算、也不承担任何安全用途，
  // 所以不需要 crypto 级随机数；同样的问题重发会得到不同 id、相同指纹。
  const evidenceId = Math.random().toString(36).slice(2, 10);

  /** 被限流 / 校验挡下时统一记一笔，避免几个 400 分支各写一遍 */
  const recordBlocked = (reason: string) => {
    recordRequest({
      at: Date.now(), route: 'chat', outcome: 'blocked',
      durationMs: Date.now() - startedAt, note: reason,
    });
  };

  // ⓪ 限流检查：必须放在整个 POST 的最前面。
  // 【怎么认出「同一个人」】没做登录，只能用 IP 粗略区分。
  // Vercel / 反向代理把原始 IP 放在 x-forwarded-for 里，格式常是
  // 「真实IP, 代理1, 代理2」，所以取逗号前第一段并 trim 掉空格。
  // 本地 npm run dev 直连时没有这个头，兜底成 'local'（本机共用一个名额）。
  const forwarded = req.headers.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim() || 'local';

  // 窗口长度与次数属于「服务端全局」级：从环境变量读，没配就用注册表默认值
  // 60 秒 / 10 次。它们刻意不随请求体走 —— 否则任何人都能构造请求把自己的限流放大。
  const rateWindowMs = serverLimitFromEnv('rateWindowMs', process.env);
  const rateMaxRequests = serverLimitFromEnv('rateMaxRequests', process.env);
  const limit = checkRateLimit(ip, Date.now(), rateWindowMs, rateMaxRequests);
  if (!limit.allowed) {
    // 429 = Too Many Requests，是「请求太频繁」的标准 HTTP 状态码。
    // 中文文案会被前端 errorText() 原样透传（服务端已翻译，前端不重复翻译）。
    // Retry-After 用秒告诉客户端至少等多久，和响应体里的数字保持一致。
    // 被挡下也要记一笔：指标里的 blocked 就是「没走到模型的请求」数量。
    recordBlocked('限流挡下');
    logEvent({ event: 'chat_blocked', reason: 'rate_limit' });
    return new Response(`请求太频繁，请约 ${limit.retryAfter} 秒后再试。`, {
      status: 429,
      headers: { 'Retry-After': String(limit.retryAfter) },
    });
  }

  // timedOut 会被闭包读取：流式过程中超时信号一触发就置 true，
  // 之后 explain() 才能知道「这次 AbortError 是超时，不是用户点停止」。
  let timedOut = false;


  // mode 可选：不传就是普通聊天；只有明确传 research 才开启研究模式
  // byok?: unknown —— 用户在设置页自己填的厂商 / Tavily 配置，随请求发来。
  // 类型写成 unknown 而不是具体形状：请求体不可信，必须交给 cleanByokPayload 洗过再用。
  let payload: { messages?: UIMessage[]; model?: string; preset?: string; mode?: string; byok?: unknown };

  try {
    payload = await req.json();
  } catch {
    recordBlocked('请求体不是合法 JSON');
    return new Response('请求体不是合法的 JSON。', { status: 400 });
  }
  const messages = payload.messages ?? [];
  const model = payload.model ?? '';
  // ①.5 清洗用户自带配置。得到的一定是合法形状，坏字段被丢掉而不是报错。
  // 不带 byok 的老请求得到空配置，后面每一步都会走原来的环境变量兜底，行为零变化。
  const byok = cleanByokPayload(payload.byok);
  // 本次请求的 Tavily key（用户在设置页填的那把）；空串表示没带，工具内部会回退环境变量。
  const tavilyKey = tavilyKeyFor(byok);
    // 没传就存空字符串，交给 instructionsOf 兜底成「通用助手」
  const preset = payload.preset ?? '';
  // 使用严格比较，避免任意字符串误开启研究模式
  const research = payload.mode === 'research';

  // 默认值仍是 55 秒 / 25 秒，但设置页可以改；本次请求现取现用。
  const timeoutMs = research
    ? limitOf(byok.limits, 'researchTimeoutMs')
    : limitOf(byok.limits, 'chatTimeoutMs');
  // 下面几个也会被 zod 的 inputSchema 与工具调用共用，先一次算好，保证口径一致。
  const searchMaxResults = limitOf(byok.limits, 'searchMaxResults');
  const fetchMaxUrls = limitOf(byok.limits, 'fetchMaxUrls');
  const fetchContentChars = limitOf(byok.limits, 'fetchContentChars');

  // explainError 放在 timeoutMs 计算之后，才能显示本次真正的超时秒数
  const explainError = (error: unknown) => explain(error, timedOut, timeoutMs);
  // 本次请求的工具预算。研究模式要查证更多要点，所以放宽一些。
  const toolCallBudget = research
    ? limitOf(byok.limits, 'researchToolCallBudget')
    : limitOf(byok.limits, 'chatToolCallBudget');
  // 本次请求允许模型走几步。原来这个三元式直接写在下面的 stopWhen 里，
  // 现在提成变量：证据账本要记「真正生效的值」，必须与 stopWhen 引用同一份，
  // 而不是在账本里再抄一遍字面量（抄一遍迟早会漂移到对不上）。
  const maxSteps = research ? limitOf(byok.limits, 'researchMaxSteps') : limitOf(byok.limits, 'chatMaxSteps');

  /**
   * 本次请求的「累计统计」。
   *
   * ⚠️ 关键：它必须定义在 POST 函数「里面」，不能提到文件顶层。
   * /api/chat 是无状态接口，每个请求都要有自己独立的一份统计；
   * 放到模块顶层的话，两个用户同时提问会互相把对方的次数加进去。
   * 这也是后面做多模型圆桌讨论时，能放心复用这个接口的前提。
   *
   *   toolCalls     已经真正执行的工具次数（被预算挡下的不计入）
   *   webSearch     其中搜索了几次
   *   webFetch      其中读取网页几次
   *   fetchedChars  累计读进模型上下文多少字符正文（成本主要来源）
   *   blocked       有多少次调用因为预算用尽被拒绝
   *
   * 为什么用对象而不是一堆 let 变量：字段集中，
   * 最后回写 metadata 时一次展开带走，以后加统计项只改这一处。
   */
  const stats = {
    toolCalls: 0,
    webSearch: 0,
    webFetch: 0,
    fetchedChars: 0,
    blocked: 0,
  };

  /**
   * takeBudget(kind)：工具执行前的「取号」动作。
   * 返回 true 表示还有额度，调用方才能真的去请求 Tavily；
   * 返回 false 表示预算用尽，调用方要把一句提示当成工具结果还给模型。
   *
   * 为什么计数必须写在 await 之前：JS 单线程里同步的 ++ 不会被其他 await 打断，
   * 即使模型并行发来多个工具调用，计数也不会算错。
   */
  function takeBudget(kind: 'webSearch' | 'webFetch') {
    if (stats.toolCalls >= toolCallBudget) {
      stats.blocked += 1;
      return false;
    }
    stats.toolCalls += 1;
    stats[kind] += 1;
    return true;
  }


  // ② 裁剪历史。context 为空说明历史全是 assistant（异常数据），
  //    继续发给模型只会拿到一个看不懂的 400，直接在这里挡住。
  //    「钉住历史」的标记就在每条消息的 metadata.pinned 里，
  //    由 lib/context.ts 的 truncate() 自己识别并按上限生效，
  //    所以本接口不需要新增请求体字段，也不必在这里做校验（防线在纯逻辑层）。
  // 把预算显式化再传进去：没带 byok 时 contextBudgetFor 返回的值就是 MAX_CONTEXT_CHARS，
  // 行为零变化；用户在设置页给这厂商单独设了上限，就用那个值。
  // 账本记的 config.contextBudget 引用的也是这个变量，所以「实际生效值」和账本永远一致。
  const contextBudget = contextBudgetFor(byok, model);
  const context = truncate(
    messages, contextBudget,
    limitOf(byok.limits, 'pinnedMessages'), limitOf(byok.limits, 'pinnedChars'),
  );
  if (context.length === 0) {
    recordBlocked('没有可发送的用户消息');
    return new Response('没有可发送的用户消息，请重新输入。', { status: 400 });
  }
  const dropped = messages.length - context.length;
  // 真正生效的钉住条数：只写进响应头，方便在 DevTools / 命令行核对裁剪结果。
  const pinnedKept = context.filter(isPinned).length;
  // v2 RAG ③：拿本轮问题去本地知识库检索，把命中的资料拼进系统指令。
  // 用 context 而不是原始 messages：context 已裁剪，末尾就是这一轮的问题。
  // loadChunks() 每次请求读一次小文件，成本可忽略；retrieve() 是纯计算，
  // 不联网、不花 token。hits 是本次请求的局部变量 —— 接口仍然无状态。
  const query = lastUserText(context);
  const hits = query ? retrieve(query, loadChunks()) : [];

  // 没有命中就是空字符串：完全不加料，模型照常回答，
  // 避免用「（暂无资料）」这类占位文字污染提示词。
  // 每段带 [1] 编号和标题：模型可据此引用，第 4 步前端按同一编号展示来源。
  const ragBlock = hits.length
    ? [
        '# 本地知识库参考资料（仅供回答本轮问题）',
        '若资料与问题相关，优先依据资料回答；资料不足时如实说明，不要编造。',
        ...hits.map((h, i) => `[${i + 1}] ${h.chunk.title}\n${h.chunk.text}`),
      ].join('\n\n')
    : '';

  // 写成 Record<string, string> 而不是靠字面量推断，是为了后面发生降级时
  // 能补一个 X-Fallback-From 头；createUIMessageStreamResponse 接受这个类型。
  const headers: Record<string, string> = {
    'X-Context-Kept': String(context.length),
    'X-Context-Dropped': String(dropped),
    // 钉住：本次真正被保留下来的钉住消息条数，和预演面板显示的是同一套规则
    'X-Context-Pinned': String(pinnedKept),
    // 方便在 DevTools / 命令行里直接看到这次命中了几块资料
    'X-Rag-Hits': String(hits.length),
    // 限流：本次之后这个窗口还剩几次，方便 DevTools 观察名额递减
    'X-RateLimit-Remaining': String(limit.remaining),
    // 证据账本：本次请求的短 id，和 finish metadata 里的 evidence.id 一致。
    // 有了它就能在 DevTools 里把「这条 HTTP 响应」和「消息上那条账本」对上号。
    'X-Evidence-Id': evidenceId,
  };

  // ③ 造模型对象 + 自动降级。这一步在「开始流之前」，抛错不会进流，
  //    必须自己兜住 —— 切到没配 key 的厂商走的就是这里。
  //
  // 【降级怎么工作】
  // available() 只给「服务端配了 key」的厂商；mergeProviderOptions 再把
  // 用户在设置页自己加/覆盖的厂商合并进来（结果仍只有 id/label/configured，不含 key）。
  // pickModel 先试用户选的那家，失败就按清单顺序试下一家（最多 3 家，见 lib/fallback.ts）。
  // 它本身是纯逻辑，真正创建模型对象由下面的回调完成；
  // providerOverride 只取「这一家」的覆盖配置传进去，绝不把整包 byok 交给 resolveModel，
  // 回调再把 resolveModel 抛的错翻成中文，失败时能直接回给用户。
  const usable = mergeProviderOptions(available(), byok.providers).filter(m => m.configured);
  const picked = pickModel(model, usable, id => {
    try {
      return { ok: true, value: resolveModel(id, providerOverride(byok, id)) };
    } catch (error) {
      return { ok: false, error: explainError(error) };
    }
  }, limitOf(byok.limits, 'fallbackTries'));

  if (!picked.ok) {
    // 全挂：记 error 而不是 blocked（确实尝试过创建模型对象）。
    recordRequest({
      at: Date.now(), route: 'chat', outcome: 'error',
      durationMs: Date.now() - startedAt, note: '降级链全部失败',
    });
    logEvent({ event: 'chat_failed', stage: 'resolve', attempts: picked.attempts });
    return new Response(picked.error, { status: 400, headers });
  }

  const modelInstance = picked.value;
  // 之后所有「用的是哪家」都以实际成功的这家为准：
  // metadata 写它、指标记它，否则降级后界面会显示错厂商。
  const actualModel = picked.id;
  const fallbackFrom = picked.fallbackFrom;
  if (fallbackFrom) {
    bumpCounter('fallbacks');
    headers['X-Fallback-From'] = fallbackFrom;
    logEvent({ event: 'fallback', from: fallbackFrom, to: actualModel, attempts: picked.attempts });
  }

  // ④ 超时信号。AbortSignal.any = 两个信号任意一个触发就中止：
  //    浏览器断开（req.signal）或超时（timeout）都能取消模型请求。
  const timeout = AbortSignal.timeout(timeoutMs);
  timeout.addEventListener('abort', () => { timedOut = true; }, { once: true });

  // ⑤ 发起流式调用
    const result = streamText({
    model: modelInstance,
    // 用户在设置页给这家设了最大输出 token 才传；没设时 outputTokensFor 返回 undefined，
    // 与「不写这一行」完全等价，老链路行为一字不差（undefined 不会变成 0 或默认值）。
    maxOutputTokens: outputTokensFor(byok, model) ?? (limitOf(byok.limits, 'chatOutputTokens') || undefined),
    // 系统指令按顺序拼三段，用 filter(Boolean) 丢掉空段再 join：
    //   ① 角色预设（一定有） ② 研究模式指令（仅 research） ③ 知识库资料（仅命中时）
    // 写成数组拼接而不是嵌套三元，以后再加第四段不用重写整行。
    // 后两段缺席时，结果和原来的 instructionsOf(preset) 完全一致 ——
    // 所以这一步不会改变普通聊天、研究模式的既有行为。
    instructions: [
      instructionsOf(preset),
      research ? RESEARCH_INSTRUCTIONS : '',
      ragBlock,
    ].filter(Boolean).join('\n\n'),
    messages: await convertToModelMessages(context),
    abortSignal: AbortSignal.any([req.signal, timeout]),

    // tools：给模型一张「可用工具清单」。
    // 模型读到每个工具的 description 后，会自己判断这次该调用哪个。
    tools: {
      webSearch: tool({
        // 这段描述是模型的「使用说明书」：告诉它何时该搜索，
        // 而不是读取网页。工具名和描述必须对应，否则模型可能用错工具。
        description:
          '联网搜索最新信息。当用户询问新闻、最新版本、实时价格、近期事件，或任何需要当前互联网信息的问题时使用。返回多条结果的标题、网址和摘要，供模型筛选后续要阅读的页面。不要用于纯翻译、纯写作或常识问题。',

        // inputSchema：模型调用工具时必须提供 query，maxResults 可选
        inputSchema: z.object({
          query: z.string().describe('要搜索的关键词，尽量简短、具体'),
          maxResults: z.number().min(1).max(searchMaxResults).optional()
            .describe(`需要几条结果，默认 5 条，最多 ${searchMaxResults} 条`),
        }),

        // execute：模型决定调用后，真正执行的函数
        execute: async ({ query, maxResults }) => {
          // 先取号。预算用尽时不再请求 Tavily，把提示当成工具结果还给模型。
          // 为什么返回 { error } 而不是 throw：本项目的约定是「工具失败不中断聊天」，
          // 模型收到这段中文后会改用已有资料回答；如果 throw，错误会冒泡到
          // 流的 onError，可能把整条回答打断。
          // 文案明确要求「立即回答、不要再调工具」，避免模型反复空转重试。
          if (!takeBudget('webSearch')) {
            return {
              error:
                `本次工具调用预算已用尽（上限 ${toolCallBudget} 次）。请立即基于已收集的资料给出最终回答，不要再调用任何工具；资料不足的部分明确说明未查到。`,
            };
          }

          try {
            // 第三个参数是 BYOK 的 Tavily key（可能为空串，工具内部会回退环境变量）。
            // 只在调用时传，不写进 stats / 账本 / 日志。
            const results = await webSearch(
              query, maxResults, tavilyKey,
              limitOf(byok.limits, 'searchTimeoutMs'),
              limitOf(byok.limits, 'searchContentChars'),
              searchMaxResults,
            );
            // 搜索摘要也会进模型上下文，把它累计进去，前端才能展示成本来源
            stats.fetchedChars += results.reduce((sum, item) => sum + item.content.length, 0);
            return results;
          } catch (error) {
            // 工具失败不应该让整个聊天崩掉。
            // 把错误作为「工具结果」还给模型，让它能告诉用户搜索失败，
            // 或者换一个关键词再试。
            return {
              error: error instanceof Error ? error.message : '联网搜索失败，请稍后重试。',
            };
          }
        },

      }),
      webFetch: tool({
        // 这个描述必须强调「按段读取」：模型不能假设一次会拿到完整长文。
        description:
          `读取一个或多个网页的正文。每次对每个网页最多返回 ${fetchContentChars} 字符，并附带 totalChars、truncated 和 nextStart。先传 start=0；若 truncated=true，用返回的 nextStart 继续读取下一段。适合确认搜索摘要细节、阅读官方长文档或引用原文。不要抓取用户没要求访问的私人网址。`,

        inputSchema: z.object({
          urls: z
            .array(z.string())
            .min(1)
            .max(fetchMaxUrls)
            .describe(`要读取的网页地址，最多 ${fetchMaxUrls} 个，优先选择官方或高可信来源`),
          start: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe('正文起始字符位置，默认 0。返回 truncated=true 时，用 nextStart 继续读取下一段'),
        }),

        execute: async ({ urls, start }) => {
          // 和 webSearch 共用同一个预算与计数器：两个工具加起来不能超过上限
          if (!takeBudget('webFetch')) {
            return {
              error:
                `本次工具调用预算已用尽（上限 ${toolCallBudget} 次）。请立即基于已收集的资料给出最终回答，不要再调用任何工具；资料不足的部分明确说明未查到。`,
            };
          }

          try {
            // 和 webSearch 用同一把 BYOK key；缓存命中时工具内部不会再请求 Tavily。
            const pages = await webFetch(
              urls, start, tavilyKey,
              limitOf(byok.limits, 'fetchTimeoutMs'),
              fetchContentChars,
              fetchMaxUrls,
            );
            // 每段最多 6000 字符，多次续读会累加；这里是成本的主要来源
            stats.fetchedChars += pages.reduce((sum, page) => sum + page.content.length, 0);
            return pages;
          } catch (error) {
            // 和 webSearch 一样：工具失败不中断整个聊天，
            // 把中文原因作为结果交给模型，让它换链接或如实说明。
            return {
              error: error instanceof Error ? error.message : '网页正文抓取失败，请稍后重试。',
            };
          }
        },

      }),
    },
    /**
     * prepareStep：每一步（一次模型调用）开始前，AI SDK 都会先问这里
     * 「本步要不要改设置」。返回 {} 表示完全沿用外层配置。
     *
     * 为什么需要它：实测里模型一次发来 8 个工具调用，预算只放行 6 个，
     * 剩下 2 个虽被 execute 挡下、没花 Tavily 额度，但模型仍「生成」了
     * 这 2 次调用，白耗输出 token。
     * 预算用尽后把本步可用工具清空，模型就再也发不出工具调用，
     * 只能基于已有资料直接写回答。
     *
     * 为什么用 activeTools: [] 而不是 toolChoice: 'none'：
     * activeTools 决定「本步把哪些工具定义发给模型」，给空数组等于
     * 模型压根看不到工具，比「允许看但禁止调」更彻底，
     * 也不依赖具体厂商是否支持 tool_choice: none。
     * 类型上 ActiveTools 是 ReadonlyArray<工具名>，空数组合法。
     *
     * ⚠️ 它只在「新步骤开始前」生效，拦不住同一步里已经发出的调用，
     * 所以第 1 步 execute 里的取号检查必须保留，两道防线缺一不可。
     */
    prepareStep: () =>
      stats.toolCalls >= toolCallBudget ? { activeTools: [] } : {},

    // stopWhen：允许「调工具 → 读取结果 → 继续回答」这个循环。
    // 不写这个参数，AI SDK 默认在工具调用后就停下，不会生成最终回答。
    // 普通模式最多 5 步：足够搜索、读取网页、失败后换链接，再生成回答。
    // 研究模式最多 8 步：额外留给拆解问题、补充搜索和 start/nextStart 分段续读。
    // 这个上限必须有，否则模型可能反复调用工具，无限消耗额度。
    // 注意：这里限制的是「步骤」，不是工具调用总次数；
    // 同一步里模型可以并行调用多个工具，因此它不是严格的费用预算。
    // 上面的 maxSteps 同时被证据账本记录，两处永远引用同一个变量。
    stopWhen: stepCountIs(maxSteps),

  });


  // ⑥ 流式错误靠 onError 处理：它返回的字符串会成为前端 error.message。
  //    这一步之后 HTTP 状态码已经发出去了，改不了，只能把错误塞进流里。
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      // messageMetadata：生成结束（finish 事件）时，把「这条消息的附加信息」
      // 拼进流里发给前端，前端会把它存到 message.metadata 上。
      // 现在一共带回七类字段：
      //   usage        token 用量（输入 / 输出 / 合计）
      //   model        实际用的是哪家厂商（降级后是换过去的那家）
      //   fallbackFrom 若发生自动降级，记下原本选的是谁
      //   preset       用的是哪个角色（如 translate）
      //   toolStats    本次请求累计调了几次工具、读了多少正文、预算是否触顶
      //   citations    本次检索命中的知识块清单，供界面展示「引用资料」
      //   evidence     ③ 证据账本：配置 + 统计 + 输入内容指纹 + 可校验的 replayKey
      //
      // 为什么 model / preset 现在就要存：以后做「多模型并排」和「圆桌讨论」时，
      // 需要靠这两个字段区分「这句话是谁、用什么身份说的」。
      // 为什么 toolStats / citations 能在这里读到最终值：finish 事件发生在整条流结束时，
      // 此时所有 execute 都早已执行完，闭包里的 stats 与 hits 都已是最终结果。
      // {...stats} 是展开成一份快照，避免之后对象再被改动影响已发出的数据。
      messageMetadata: ({ part }) => {
        // 只有 finish 事件才带 metadata，其余片段返回 undefined。
        if (part.type !== 'finish') return undefined;

        // 这份原样回给前端：字段可能是 undefined（厂商没返回用量时前端显示「—」），
        // 故意不补 0，保持既有展示行为不变。
        const usage = {
          inputTokens: part.totalUsage.inputTokens,
          outputTokens: part.totalUsage.outputTokens,
          totalTokens: part.totalUsage.totalTokens,
        };
        // 指标里要求确定的数字，所以单独做一份 ?? 0 的版本，绝不改上面的 usage。
        const metricsUsage = {
          inputTokens: usage.inputTokens ?? 0,
          outputTokens: usage.outputTokens ?? 0,
          totalTokens: usage.totalTokens ?? 0,
        };

        // ③ 证据账本：把「这次链路是怎么跑出来的」记成一条不含正文的运行记录。
        // 为什么放在 finish 而不是请求开头：此刻 stats（工具账单）、hits（检索命中）、
        // usage（真实用量）才全部定稿，账本不会记到半成品。
        // config 里各项都是上面真正生效的变量而不是重新抄的字面量，
        // 这样照着账本回填配置才能复现同一条链路。
        // contextLines 只是原料：buildLedgerEntry 算完指纹就丢弃它，
        // 所以 SSE 和浏览器 localStorage 里都不会多出一份对话正文。
        const evidence = buildLedgerEntry({
          id: evidenceId,
          at: Date.now(),
          config: {
            model: actualModel,   // 降级后是真正成功的那家，不是用户原本选的
            preset,
            research,
            contextBudget,
            toolBudget: toolCallBudget,
            maxSteps,
            timeoutMs,
          },
          contextLines: context.map(m => ({ role: m.role, text: textOf(m) })),
          dropped,
          pinned: pinnedKept,
          citations: hits.map(h => ({
            id: h.chunk.id,
            title: h.chunk.title,
            score: h.score,
            matched: h.matched,
          })),
          tools: { ...stats, budget: toolCallBudget, research },
          usage,
          fallbackFrom,
        });

        // finish 发生在整条流结束时：此刻用量、工具统计都已定稿，
        // 正好把这一笔请求记进指标与结构化日志（可观测性）。
        // 只记数字和英文代号，绝不记请求正文、更不记 key。
        recordRequest({
          at: Date.now(), route: 'chat', model: actualModel, outcome: 'ok',
          durationMs: Date.now() - startedAt, usage: metricsUsage,
          note: fallbackFrom ? `降级自 ${fallbackFrom}` : undefined,
        });
        logEvent({
          event: 'chat_finish', model: actualModel, preset, research,
          tokens: metricsUsage.totalTokens, toolCalls: stats.toolCalls,
          durationMs: Date.now() - startedAt,
          // 账本 id 与复现指纹也进结构化日志：终端里能直接和消息上的账本对上号。
          // 只记短 id 与 16 位指纹，不记任何正文或 key。
          evidence: evidenceId, replayKey: evidence.replayKey,
          ...(fallbackFrom ? { fallbackFrom } : {}),
        });

        return {
          usage,
          // 写「实际用的」厂商：发生自动降级时不能还显示用户原来选的那家。
          model: actualModel,
          // 降级来源。没降级时是 undefined，前端据此整块不显示；
          // 带问号的可选字段也让老消息（存 localStorage 的）继续兼容。
          fallbackFrom,
          preset,
          toolStats: {
            ...stats,
            budget: toolCallBudget,
            research,
          },
          // v2 RAG ④：把本次检索命中的资料清单一起回传，供界面展示「引用资料」。
          // 只带 4 个轻字段，不带正文 text —— 正文已经进过 instructions，
          // 再传一遍纯属浪费 SSE 流量，而且界面也用不上。
          // 数组顺序必须和 ragBlock 里注入的 [1] [2] 编号一致：
          // 两边用的是同一个 hits，前端按下标 +1 显示就能对上号。
          // 没命中时 hits 是空数组，这里就是 []，前端据此整块不显示。
          // ⚠️ 必须和 usage / model / preset / toolStats 同级（最外层对象里），
          //    塞进 toolStats 内部会变成 toolStats.citations，前端读不到。
          citations: hits.map(h => ({
            id: h.chunk.id,
            title: h.chunk.title,
            score: h.score,
            matched: h.matched,
          })),
          // ③ 证据账本：整份挂在助手消息的 metadata.evidence 上，
          // 随消息一起存 localStorage、一起导出；界面用 verifyLedger() 校验它。
          // 老消息没有这个字段，前端靠可选问号兼容（见 ChatMetadata）。
          evidence,
        };
      },

      // 流进行中的错误：除了翻成中文，也记一笔失败指标与结构化日志。
      // 这一步之后状态码已经发出，只能把错误塞进流里（见文件头说明）。
      onError: error => {
        const text = explainError(error);
        recordRequest({
          at: Date.now(), route: 'chat', model: actualModel, outcome: 'error',
          durationMs: Date.now() - startedAt, note: text.slice(0, 120),
        });
        logEvent({ event: 'chat_stream_error', model: actualModel, reason: text.slice(0, 120) });
        return text;
      },
    }),
    headers,
  });
}
