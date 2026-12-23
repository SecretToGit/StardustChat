/**
 * ============================================================
 * 文件：lib/observability.ts —— 轻量「可观测性」：结构化日志 + 进程内指标
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 以前想知道「这个项目被调用了几次、花了多少 token、失败了多少次」，
 * 只能翻终端里零散的输出。这里补两层：
 *   ① logEvent()：把一件事打成一行 JSON 日志，方便以后接日志平台 / grep；
 *   ② recordRequest() + snapshot()：进程内累计指标，/api/metrics 可只读查询。
 *
 * 【为什么是「进程内」而不是数据库】
 * 项目目前没有账号体系、没有 KV/Redis，也不想为了看个数引入外部服务。
 * 模块级变量最简单、零依赖、可单测。代价和 Tavily 缓存、限流一样：
 *   重启 dev server / 重新部署 → 清零；Vercel 多实例各算各的。
 * 正式产品要换成共享存储（留到接云端持久化时一起做）。
 *
 * 【红线：绝不记录密钥】
 * 本文件只接收调用方塞进来的字段，且刻意**不定义** apiKey / env 之类的键。
 * 调用方传 note 时也只能写中文简述，不许拼接环境变量的值。
 * 日志和 /api/metrics 的返回值里都不会出现任何 key。
 */

/** 一条请求记录。字段都是数字/短字符串，不含请求正文、不含密钥 */
export type RequestRecord = {
  at: number;                              // 完成时刻（毫秒时间戳）
  route: 'chat' | 'roundtable' | 'image'; // 哪个接口（image = 制作图片接口）
  model?: string;                          // 实际使用的厂商代号（英文，不是 key）
  outcome: 'ok' | 'error' | 'blocked';     // 成功 / 失败 / 被限流或校验挡下
  durationMs: number;                      // 从请求进来到记一笔的耗时
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  note?: string;                           // 中文简述，例如「降级自 deepseek」
};

/** /api/metrics 返回的形状 */
export type MetricsSnapshot = {
  startedAt: number;      // 进程启动（或上次 reset）的时刻
  uptimeMs: number;       // 到现在运行了多久
  requests: number;       // 累计记了多少笔
  ok: number;
  errors: number;
  blocked: number;
  chat: number;           // 按接口分：普通聊天
  roundtable: number;     // 圆桌
  image: number;          // 制作图片
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  turns: number;          // 圆桌累计完成多少次发言
  fallbacks: number;      // 累计发生多少次自动降级
  durationMs: number;     // 累计耗时，用来算平均值
  lastDurationMs: number; // 最近一笔耗时
  recent: RequestRecord[];// 最近若干条明细，方便看「刚刚发生了什么」
};

/** 明细最多留多少条。防止长时间运行后内存和接口响应无限膨胀 */
const RECENT_LIMIT = 20;

/** 模块级计数器：整个 Node 进程共用一份，重启清零 */
let state = freshState();

/** 造一份干净状态。抽成函数是为了 resetMetrics() 和测试复用 */
function freshState() {
  return {
    startedAt: Date.now(),
    requests: 0,
    ok: 0,
    errors: 0,
    blocked: 0,
    chat: 0,
    roundtable: 0,
    image: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    turns: 0,
    fallbacks: 0,
    durationMs: 0,
    lastDurationMs: 0,
    recent: [] as RequestRecord[],
  };
}

/**
 * logEvent(fields)：往终端打一行结构化日志。
 *
 * 前缀 [stardust] 是为了在 Next dev 的一堆请求日志里一眼筛出来：
 *   npm run dev | grep stardust
 * JSON.stringify 保证字段可被程序解析；try/catch 是防止某个字段带循环引用
 * 时把正常请求带崩 —— 观测代码绝不该影响业务。
 */
export function logEvent(fields: Record<string, unknown>): void {
  try {
    console.log('[stardust] ' + JSON.stringify({ t: Date.now(), ...fields }));
  } catch {
    // 日志写不出来就安静跳过，不影响聊天
  }
}

/**
 * recordRequest(record)：把一次请求的结果累加进指标。
 *
 * 为什么把 route / outcome 分开累加而不是只留 recent 再临时算：
 * 累计值是 O(1) 读取，/api/metrics 每次被调用都很轻；
 * 若靠遍历 recent 计算，明细被裁掉后历史数字就对不上了。
 */
export function recordRequest(record: RequestRecord): void {
  state.requests += 1;
  state.durationMs += record.durationMs;
  state.lastDurationMs = record.durationMs;

  if (record.outcome === 'ok') state.ok += 1;
  else if (record.outcome === 'error') state.errors += 1;
  else state.blocked += 1;

  // 三个接口分开计数：/api/metrics 里能一眼看出「图片生成花了几次」。
  // 出图没有 token 用量，所以 usage 留空，不会污染 token 合计。
  if (record.route === 'chat') state.chat += 1;
  else if (record.route === 'roundtable') state.roundtable += 1;
  else state.image += 1;

  if (record.usage) {
    state.inputTokens += record.usage.inputTokens;
    state.outputTokens += record.usage.outputTokens;
    state.totalTokens += record.usage.totalTokens;
  }

  // 明细放最新一条在开头，超过上限丢最旧的
  state.recent.unshift(record);
  if (state.recent.length > RECENT_LIMIT) state.recent.length = RECENT_LIMIT;
}

/** 单独累加「降级次数」「发言次数」，因为它们不属于某一笔固定请求记录 */
export function bumpCounter(kind: 'fallbacks' | 'turns', by = 1): void {
  state[kind] += by;
}

/**
 * snapshot(now)：返回一份**副本**。
 * 为什么要复制 recent：直接把内部数组交出去，调用方一改就会污染指标。
 * now 可传假时间，方便单测断言 uptimeMs 而不用 sleep。
 */
export function snapshot(now = Date.now()): MetricsSnapshot {
  return {
    ...state,
    uptimeMs: now - state.startedAt,
    recent: state.recent.map(r => ({ ...r })),
  };
}

/** 给测试用：让每个用例从干净状态开始 */
export function resetMetrics(): void {
  state = freshState();
}
