/**
 * ============================================================
 * 文件：lib/fallback.ts —— 自动厂商降级的「决策逻辑」
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 以前某家厂商出错（key 过期、地址没配、厂商代号写错），接口直接返回 400，
 * 用户得自己去下拉框换一家 —— 项目注释里把这叫「天然降级」，其实是手动的。
 * 现在把「按什么顺序试下一家」抽成纯函数：先试用户选的那家，
 * 不行就按注册表顺序试其他 configured 的厂商，成功即止。
 *
 * 【为什么写成纯函数】
 * 不读环境变量、不 import lib/models.ts（那个文件会碰 API key）、不发请求。
 * 「尝试创建模型对象」由调用方以 tryResolve 回调传进来，
 * 于是规则能用 npm test 喂假数据完整验证，接口文件只负责接线。
 *
 * 【边界，必须说清】
 * 这层只处理「开始流之前」就能发现的错误：key 没配、地址缺失、代号不认识。
 * 模型已经开始吐字之后再报 429 / 超时，SSE 状态码已经发出去了，
 * 不能在本层悄悄换一家 —— 那需要重试整条流，是另一个量级的功能。
 * 所以它是「请求级降级」，不是「运行中无缝切换」。
 */

/**
 * 一次请求里最多依次尝试几家厂商。
 * 3 家足够覆盖「主力挂了 → 备用 1 → 备用 2」，又不会让一次失败请求
 * 在服务端绕太久。刻意内联在本文件、不拆常量模块：
 * 本文件既被 Next 编译、又被 node --experimental-strip-types 直接跑，
 * 零 import 才能让两边都不用关心模块后缀的差异。
 */
export const MAX_FALLBACK_TRIES = 3;

/** 一个可尝试的厂商：只需要代号和显示名，不需要密钥 */
export type FallbackOption = { id: string; label: string };

/**
 * fallbackChain(requested, usable)：排出「依次尝试」的厂商顺序。
 *
 * 【规则】
 *   ① 先按 usable 原顺序去重（注册表顺序 = 优先级，前面的是官方主力）
 *   ② 用户选的那家排到第一位，其余保持原顺序跟在后面
 *   ③ 选的代号根本不在 usable 里（未配 key / 瞎传的 id）→ 从头开始试
 *   ④ 最多返回 maxTries 家：一次请求最多创建 3 次模型对象，
 *      避免「6 家全挂」时把错误排查拖成一长串无用尝试
 *
 * 全部在数组上做纯计算，不改动传进来的 usable。
 *
 * 【设置页可调】maxTries 默认就是 MAX_FALLBACK_TRIES，
 * /api/chat 会从限制注册表取用户设的值传进来；本文件依旧零 import。
 */
export function fallbackChain(
  requested: string,
  usable: FallbackOption[],
  maxTries = MAX_FALLBACK_TRIES,
): FallbackOption[] {
  const seen = new Set<string>();
  const order = usable.filter(u => {
    if (seen.has(u.id)) return false;
    seen.add(u.id);
    return true;
  });

  const idx = order.findIndex(u => u.id === requested);
  const chain = idx < 0
    ? order
    : [order[idx], ...order.slice(0, idx), ...order.slice(idx + 1)];

  return chain.slice(0, maxTries);
}

/** tryResolve 的结果：要么拿到模型对象（泛型 T），要么拿到一句中文错误 */
export type ResolveOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/** pickModel 的结果：成功时额外带回「实际用了谁」和「从谁降级过来的」 */
export type PickResult<T> =
  | { ok: true; value: T; id: string; fallbackFrom?: string; attempts: number }
  | { ok: false; error: string; attempts: number };

/**
 * pickModel(requested, usable, tryResolve)：按降级链真正去试。
 *
 * 【泛型 T 是什么】
 * 生产环境是 AI SDK 的 LanguageModel 对象；测试里可以传字符串。
 * 纯逻辑不关心 T 的形状，只负责「谁成功就返回谁的 value」。
 *
 * 【fallbackFrom 怎么定】
 * 实际用的 id 与 requested 不同就记下 requested，前端可据此提示
 * 「已自动切换到 XX」；一致则是 undefined，表示没发生降级。
 *
 * 【全失败时返回哪句错误】
 * 返回**第一家**的错误，而不是最后一家：第一家才是用户真正选的厂商，
 * 它的错误原因（例如「DeepSeek 未配置 API key」）对用户最有意义。
 */
export function pickModel<T>(
  requested: string,
  usable: FallbackOption[],
  tryResolve: (id: string) => ResolveOutcome<T>,
  maxTries = MAX_FALLBACK_TRIES,
): PickResult<T> {
  const chain = fallbackChain(requested, usable, maxTries);
  if (chain.length === 0) {
    return { ok: false, error: '没有任何已配置 API key 的厂商。', attempts: 0 };
  }

  let firstError = '';
  let attempts = 0;
  for (const option of chain) {
    attempts += 1;
    const outcome = tryResolve(option.id);
    if (outcome.ok) {
      return {
        ok: true,
        value: outcome.value,
        id: option.id,
        fallbackFrom: option.id === requested ? undefined : requested,
        attempts,
      };
    }
    if (!firstError) firstError = outcome.error;
  }
  return { ok: false, error: firstError || '所有厂商都不可用。', attempts };
}
