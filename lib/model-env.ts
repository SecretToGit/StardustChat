/**
 * ============================================================
 * 文件：lib/model-env.ts —— 从环境变量里取「模型名」的纯函数
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 以前每家厂商用哪个模型名是写死在 lib/models.ts 的 MODELS 表里的
 * （例如 'Qwen/Qwen3.8-27B'、'hy4-flash'）。想换个模型就得改代码、重新提交。
 * 现在改成：表里只留一个「保底名字」，真正用哪个模型优先读环境变量
 * （COMPAT_MODEL / TOKENHUB_MODEL），换厂商、换模型只动 .env.local。
 *
 * 【为什么单独放一个文件】
 * 这是个「纯函数」：不读 process、不 import 任何包、不发请求。
 * 环境变量由调用方当参数传进来，所以能用 npm test 喂假数据反复验，
 * 也不用担心测试时把 @ai-sdk/* 这类服务端依赖拉进来。
 *
 * 【红线】
 * 这里只处理「模型名」，不处理 API key。模型名不是机密，
 * 但密钥仍然只能由 lib/models.ts 在服务端读取，绝不经过本文件。
 */

/**
 * resolveModelName(modelEnv, fallback, env)：算出这次真正要用的模型名。
 *
 * 【参数】
 *   modelEnv：可选的环境变量名，例如 'TOKENHUB_MODEL'。
 *             不填（undefined）表示这家厂商不支持自定义，直接用保底名字。
 *   fallback：MODELS 表里的保底模型名，环境变量没配或配了空值时用它。
 *   env     ：环境变量表。生产环境由调用方传 process.env；
 *             测试里传一个自己造的普通对象即可，不碰真实密钥。
 *
 * 【为什么 trim】
 * 手填 .env.local 时很容易在行尾多带一个空格，直接发给上游会 400
 * 「模型名不存在」。去掉首尾空格能让这种低级失误不至于排查半天。
 *
 * 【返回】
 *   环境变量有非空值 → 那个值（去掉首尾空格）
 *   否则             → fallback
 */
export function resolveModelName(
  modelEnv: string | undefined,
  fallback: string,
  env: Record<string, string | undefined>,
): string {
  if (!modelEnv) return fallback;
  const value = env[modelEnv]?.trim();
  return value || fallback;
}
