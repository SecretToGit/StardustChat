/**
 * ============================================================
 * 文件：lib/retry.ts —— 「流已经开始后又失败」的自动重试决策（纯逻辑）
 * ============================================================
 *
 * 【这个文件在补什么缺口】
 * 项目原来已经有两种「换一家 / 再试一次」的能力，但都只覆盖一半：
 *   ① lib/fallback.ts 的自动降级：只在**开始流之前**发现错误时换厂商
 *      （key 没配、地址没写、代号不认识）。
 *   ② 前端红色的「重试」按钮：流已经吐了一半字再报 429 / 超时时，
 *      需要用户自己动手点一下。
 * 中间缺的是「流进行中出瞬时故障，自动重发整条流」——README 的
 * 「serverless 上的已知边界」里一直写着「尚未实现」，这个文件就是补它。
 *
 * 【为什么必须放在前端做，而不是服务端】
 * SSE 流一旦开始，HTTP 状态码 200 已经发给浏览器了，服务端不能再改状态码，
 * 也不能把已经吐出去的字「收回来」。唯一干净的做法是：服务端通过
 * toUIMessageStream({ onError }) 把中文错误塞进流里 → 前端 useChat 拿到 error →
 * 由前端用 regenerate() 重新发一轮。所以决策逻辑放纯函数层、接线放页面层。
 *
 * 【为什么写成零依赖纯函数】
 * 不 import Next / AI SDK / 浏览器 API，于是 node --experimental-strip-types
 * 可以直接跑测试，npm test 不需要起服务。规则只认「一句中文错误文案」，
 * 和 AI SDK 的 Error 对象形状解耦，将来 SDK 升级也不会把这里带坏。
 *
 * 【安全边界：绝不无限重试】
 * 自动重试会真的再调一次模型、再花一次钱，所以有三道锁：
 *   ① 只重试「瞬时错误」（限流 429 / 超时 / 网络断开 / 上游 5xx），
 *      配置错误与参数错误（key 没配、非法 JSON、未知厂商）一律不重试；
 *   ② 次数上限由设置页的 autoRetryMax 决定，默认 1 次、可以调成 0 关闭；
 *   ③ 延时上限由 autoRetryMaxDelayMs 封顶，指数退避不会越等越久。
 * 用户主动点「停止」时 AI SDK 只把 status 置回 ready、**不设置 error**，
 * 所以这条链路天然不会被主动停止触发（这一点在 v0 失败态时已实测确认）。
 */

/** 一次自动重试所需的三个数，全部来自设置页的限制注册表 */
export type RetryPolicy = {
  /** 最多自动重试几次；0 表示关闭自动重试 */
  max: number;
  /** 第一次重试前的等待时间（毫秒） */
  delayMs: number;
  /** 退避延时封顶（毫秒），防止指数增长后越等越久 */
  maxDelayMs: number;
};

/**
 * 默认值，和 lib/limits.ts 里 autoRetry* 三项的 fallback 一字不差。
 * 这里再写一份不是为了「另立一套规则」，而是让纯函数在不传 policy 时
 * 也有一个可预期的行为（测试与将来其它调用方用得到）；
 * 页面接线时始终传设置页取到的值，以注册表为准。
 */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  max: 1,
  delayMs: 1_200,
  maxDelayMs: 6_000,
};

/**
 * 瞬时错误白名单：命中任意一条才「值得」自动重试。
 * 用正则而不是精确字符串，是因为错误文案可能带厂商名、秒数、URL 等变量。
 * 全部忽略大小写，中文文案来自 app/api/chat/route.ts 的 explain()，
 * 英文文案来自浏览器 / AI SDK 的原始报错。
 */
const RETRYABLE_PATTERNS: readonly RegExp[] = [
  /429/,                          // 厂商限流最常见的状态码
  /rate.?limit/i,                 // 英文 rate limit
  /请求太频繁/,                    // /api/chat 限流返回的中文
  /请求超时/,                     // explain() 里 timedOut 分支的中文
  /timed?\s?out|timeout/i,        // 英文超时
  /连不上模型服务/,                // explain() 里网络故障分支
  /failed to fetch|networkerror|load failed|network error/i, // 浏览器网络断开
  /服务暂时不可用|上游服务|5\d\d\s*(错误|error)?/, // 上游 5xx / 临时不可用
  /econnreset|econnrefused|socket hang up|fetch failed/i,
];

/**
 * 明确「不要重试」的黑名单，优先级高于白名单。
 * 为什么需要它：有些错误文案里会顺带出现「500」或「timeout」等字样，
 * 但本质是用户配置错了，重试一百次也不会好，只会白花钱、白等。
 * 黑名单一律是本项目自己生成的中文提示，所以能精确匹配。
 */
const NON_RETRYABLE_PATTERNS: readonly RegExp[] = [
  /未配置\s*API\s*key|api key/i,
  /不是合法的\s*JSON/,
  /没有可发送的用户消息/,
  /未知厂商|不支持的?厂商|未实现的厂商/,
  /请求体/,
  /请检查.*(配置|地址|baseURL)/i,
  /key|密钥/i,                   // 兜底：任何提到密钥的错误都不自动重试
];

/**
 * isRetryableError(message)：这句错误值不值得自动重发整条流。
 *
 * 【怎么跑】纯字符串判断，不抛异常。传空串 / undefined 都安全返回 false。
 * 【为什么先判黑名单】配置类错误可能夹带英文 500 / timeout 字样，
 *   先排除再判白名单，才不会出现「key 没配却自动重试」的蠢事。
 */
export function isRetryableError(message: unknown): boolean {
  if (typeof message !== 'string' || message.trim() === '') return false;
  const text = message.slice(0, 500);   // 只看前 500 字，避免超长错误文本拖慢正则
  if (NON_RETRYABLE_PATTERNS.some(re => re.test(text))) return false;
  return RETRYABLE_PATTERNS.some(re => re.test(text));
}

/**
 * canAutoRetry(attempt, policy)：还能不能再自动重试一次。
 * attempt 是「已经自动重试过的次数」，从 0 开始。
 * 三种情况都返回 false：功能关闭、次数用尽、policy 数据不合法。
 * Math.trunc + Number.isFinite 是防御：设置页夹过范围，但纯函数不该假设调用方一定干净。
 */
export function canAutoRetry(attempt: number, policy: RetryPolicy): boolean {
  const max = Number.isFinite(policy.max) ? Math.max(0, Math.trunc(policy.max)) : 0;
  if (max === 0) return false;
  if (!Number.isFinite(attempt) || attempt < 0) return false;
  return attempt < max;
}

/**
 * retryDelayMs(attempt, policy)：第 attempt+1 次重试前要等多少毫秒。
 *
 * 指数退避：第 1 次等 delayMs，第 2 次等 2×，第 3 次等 4×……
 * 为什么退避：429 通常是「请求太密」，立刻再打一次大概率还是 429；
 * 等一会儿给厂商额度窗口留出恢复时间，比猛敲更实用。
 * 最后用 maxDelayMs 封顶、并保证不小于 0，避免用户把设置调成负数或超大值。
 */
export function retryDelayMs(attempt: number, policy: RetryPolicy): number {
  const base = Number.isFinite(policy.delayMs) ? Math.max(0, Math.trunc(policy.delayMs)) : 0;
  const cap = Number.isFinite(policy.maxDelayMs) ? Math.max(0, Math.trunc(policy.maxDelayMs)) : 0;
  const step = Number.isFinite(attempt) ? Math.max(0, Math.trunc(attempt)) : 0;
  // 先给指数封顶（最多 2 的 20 次方），再乘 base，最后夹到 cap：
  // 顺序不能反，否则「先乘出一个巨大数再夹」在极端设置下仍是有限数，
  // 但读起来容易误以为会溢出；写成三步，每一道防线的用意都看得见。
  const factor = 2 ** Math.min(step, 20);
  return Math.min(base * factor, cap);
}

/**
 * retryHint(attempt, policy)：给界面的一句中文状态提示。
 * attempt 是「即将开始的第几次」（从 1 开始）。
 * 单独抽成函数，是为了让「什么情况下显示什么字」也能被测试覆盖，
 * 而不是把文案散在 JSX 里、将来改了没人发现。
 */
export function retryHint(attempt: number, policy: RetryPolicy): string {
  const max = Math.max(0, Math.trunc(policy.max));
  const n = Math.min(Math.max(1, Math.trunc(attempt)), Math.max(max, 1));
  const seconds = (retryDelayMs(n - 1, policy) / 1000).toFixed(1);
  return `正在自动重试（第 ${n}/${max} 次，${seconds} 秒后重发整条回答）…`;
}

/**
 * retryExhaustedHint(policy)：次数用尽后仍失败时的一句话。
 * 明确告诉用户「没有继续自动重试」，并指回手动重试按钮，
 * 避免界面看起来像卡住了。
 */
export function retryExhaustedHint(policy: RetryPolicy): string {
  const max = Math.max(0, Math.trunc(policy.max));
  return `已自动重试 ${max} 次仍失败，不再自动重发；可点下方「重试」或换一家模型。`;
}
