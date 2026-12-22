/**
 * 文件：lib/rate-limit.ts —— 服务端「速率限制」的纯逻辑（限流第 ① 步）
 *
 * 【这个文件是干什么的】
 * 同一个调用者（比如同一个 IP）在短时间内不能无限次打 /api/chat。
 * 每次请求前调一次 checkRateLimit()，它回答三件事：
 *   能不能放行（allowed）、还剩几次（remaining）、被挡要等几秒（retryAfter）。
 *
 * 【为什么先写成纯逻辑，不直接改 route.ts】
 * 判断规则最容易写错，单独放一个文件、不碰网络请求和环境变量，
 * 就能用 npm test 喂假的 now 反复跑，先把规则验对，下一步再接线。
 *
 * 【重要边界：这只是「进程内」限流】
 * buckets 是当前 Node 进程内存里的模块级变量：
 *   - 重启 dev server / 重新部署 → 计数清零；
 *   - Vercel serverless 多实例各算各的；
 *   - 没有登录，只能按 IP 粗略区分调用者。
 * 正式产品要换共享 KV / Redis（留到 L4 和鉴权一起做），
 * 和 lib/tools/web-fetch.ts 里那个短期缓存是同一类限制。
 */

/** 一次检查的结果。type 只是给编辑器看的形状说明，运行时不存在 */
export type RateLimitResult = {
  allowed: boolean;    // true = 放行；false = 该返回 429
  remaining: number;   // 本次之后，这个窗口里还剩几次
  retryAfter: number;  // 被挡时告诉对方至少等几秒；放行时为 0
};

const WINDOW_MS = 60_000;   // 窗口长度 60 秒；下划线只让数字好读，等于 60000
const MAX_REQUESTS = 10;    // 每窗口最多 10 次；聊天接口比普通读接口贵，别给太大

/** 每个 key 对应一个时间戳数组，记着窗口内已放行的请求时刻 */
const buckets = new Map<string, number[]>();

/**
 * checkRateLimit(key, now)：核心判断。
 *
 * 【参数】key 是调用者标识（下一步从请求头取 IP 传入）；
 *   now 是当前毫秒时间，默认 Date.now() 方便调用；
 *   测试时传假时间，就能不 sleep 直接模拟「过了 60 秒」。
 *   windowMs / maxRequests 是设置页可调的两项（服务端全局、由环境变量传入）。
 *   默认值仍是上面两个常量，所以老调用、老测试行为一字不差。
 *
 * 【算法：滑动窗口】
 *   ① 丢掉所有距 now 已满一个窗口的旧时间戳
 *   ② 剩下 >= maxRequests 条 → 挡下，且不记本次（否则会越等越久）
 *   ③ 否则记下本次，放行
 */
export function checkRateLimit(
  key: string,
  now = Date.now(),
  windowMs = WINDOW_MS,
  maxRequests = MAX_REQUESTS,
): RateLimitResult {
  const timestamps = (buckets.get(key) ?? []).filter(t => now - t < windowMs);

  if (timestamps.length >= maxRequests) {
    // 最早那条满一个窗口时才空出一个名额，所以按它算等待时间
    const oldest = timestamps[0] ?? now;
    const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    buckets.set(key, timestamps);   // 只存清理后的数组，不让内存一直涨
    return { allowed: false, remaining: 0, retryAfter };
  }

  timestamps.push(now);
  buckets.set(key, timestamps);
  return { allowed: true, remaining: maxRequests - timestamps.length, retryAfter: 0 };
}

/** 给测试用：让每个用例从干净状态开始，互不污染 */
export function resetRateLimit(): void {
  buckets.clear();
}
