/**
 * ============================================================
 * 文件：app/api/metrics/route.ts —— 「运行指标」只读接口
 * ============================================================
 *
 * 【干什么】
 * GET /api/metrics 返回一份进程内累计指标（请求数、成功/失败数、
 * token 用量、降级次数、最近 20 条明细）。用来在 DevTools 或命令行里
 * 快速确认「这阵子项目被怎么用了」，不用翻终端日志。
 *
 * 【为什么是只读、且不需要鉴权】
 * 返回的全是数字与英文厂商代号，没有请求正文、没有 API key、
 * 没有会话内容 —— 泄露风险与 /api/models 同级。
 * 但它毕竟暴露了运行信息：正式对外部署时应加一层鉴权，
 * 和「KV/DB + 账号体系」一起做，别在现在这个学习阶段引入服务端状态。
 *
 * 【进程内 means 什么】
 * 数据存在 Node 进程内存里（见 lib/observability.ts）：
 * 重启 dev server / 重新部署 → 清零；Vercel 多实例各算各的。
 * 所以这些数字是「本实例、本次启动以来」的，不是全局账单。
 *
 * 【为什么需要 connection()】
 * 与 /api/models 同理：项目开了 Cache Components，GET 接口默认会被预渲染。
 * 指标每次请求都在变，必须声明「只在真实请求时执行」。
 * 不能改用 export const dynamic = 'force-dynamic'，那会编译报错。
 */

import { connection } from 'next/server';
import { snapshot } from '@/lib/observability';

export async function GET() {
  await connection();
  return Response.json(snapshot());
}
