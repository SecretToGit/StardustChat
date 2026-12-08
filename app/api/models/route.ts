/**
 * ============================================================
 * 文件：app/api/models/route.ts —— 「有哪些厂商可用」接口
 * ============================================================
 *
 * 【干什么】
 * 浏览器一打开页面就 GET /api/models，拿到可用厂商清单，用来渲染下拉框。
 * 返回值长这样：
 *   [{ id: 'deepseek', label: 'DeepSeek', configured: true }, ...]
 * 前端只把 configured 为 true 的项显示出来（没配 key 的厂商选了也用不了）。
 *
 * 【安全】
 * 绝不返回 API key 的值，也绝不返回环境变量名。
 * 数据来自 lib/models.ts 的 available()，它已经替我们只挑出
 * id / label / configured 三个字段 —— 这是多厂商方案的安全闸门。
 *
 * 【为什么需要 connection()】
 * 项目模板开启了 Cache Components（见 next.config.ts）。在这个模式下，
 * GET 接口默认会被「预渲染」：也就是构建时就把结果算好存起来。
 * 但我们的结果依赖环境变量，以后在 .env.local 里新加一家厂商，
 * 如果结果被缓存，下拉框读到的还是旧清单，得重新构建才刷新。
 *
 * await connection() 是 Next.js 官方给的写法，意思是
 * 「这段代码必须在每次真实请求时执行」，从而避免被预渲染固化。
 *
 * 【踩过的坑，别改回去】
 * 早期版本这里写过 export const dynamic = 'force-dynamic'，
 * 在 Cache Components 模式下会直接编译报错、接口返回 500：
 *   Route segment config "dynamic" is not compatible with
 *   nextConfig.cacheComponents. Please remove it.
 * 所以只能用 connection()，不能加 dynamic / revalidate / fetchCache。
 */

import { available } from '@/lib/models'; // 只返回 id / label / configured，不含密钥
import { connection } from 'next/server'; // 声明「这段代码要在请求时执行」

/**
 * GET()：处理浏览器的查询请求，返回 JSON 数组。
 * 写成 async 是因为要 await connection()。
 * Response.json(...) 会把数组序列化成 JSON 并设置好 Content-Type。
 */
export async function GET() {
  // 告诉 Next.js：下面读的是「每次请求才有的运行时信息」，不要预渲染/缓存本接口。
  await connection();
  return Response.json(available());
}
