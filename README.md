# StardustChat

一个可部署的**多厂商流式 AI 对话应用**，用来完整走一遍「AI 应用工程师」的实践链路：
从最简流式对话，到工具调用、本地知识库检索、产品化界面，再到多模型协作。

同一个仓库逐版本迭代（v0 → v1 → v2 → v3 → L4），代码里每个模块、每个关键方法都带
面向零基础初学者的中文注释，注释与逻辑同步维护。

---

## 功能一览

| 阶段 | 能力 |
|---|---|
| v0 | 流式输出 / 主动停止 / 多会话与刷新不丢（localStorage）/ 上下文裁剪 / token 用量 / 首字延迟 / 中文失败提示与重试 |
| v0.5 | Markdown 渲染（标题、列表、代码块复制）/ 角色预设 / 重新生成 |
| v1 | Tavily 联网搜索、网页分段读取（6000 字符 + nextStart）、短期缓存、工具过程卡片、工具调用预算（普通 6 / 研究 12）、研究模式 |
| v2 | 本地 Markdown 知识库切块、中文 bigram + 英文词检索、注入系统指令、回答下方「引用资料」 |
| v3 | 首屏示例引导、响应式与 a11y、输入长度与错误健壮性、会话导出 .md / .json、消息级与会话级累计用量 |
| 工程化 | `node:test` 自动化测试、按 IP 进程内限流、自动厂商降级、结构化日志与运行指标 |
| L4-A | 多模型**圆桌讨论**：2~3 家、1~2 轮，逐轮交叉回应，最后汇总「共识 / 分歧 / 待确认」 |
| L4-B | 多模型**分工指派**：起草 → 审校 → 定稿，三阶段分给不同模型，后一阶段看得到前一阶段产出 |
| ① | **上下文预算预演**：发送前显示会保留 / 丢弃哪几条、预算占用与粗略 token；可把消息「钉住」让裁剪优先保留（上限 8 条 / 6000 字符） |
| ② | **辩论收敛 / 分歧矩阵**：圆桌汇总人按约定格式写明阵营，纯逻辑解析成「议题 × 模型」矩阵，附共识 / 待确认清单与第 2 轮收敛信号，可展开查看并随导出带走 |
| ③ | **可复现会话 / 证据账本**：每条回答附一份不含正文的运行记录（配置、上下文统计、检索命中、工具账单、输入指纹），带可校验的 `replayKey`，能展开查看、随导出带走、并「按此配置重放」 |
| 实用功能 | 导入 .json 恢复会话、配置随会话走、草稿按会话保存、长对话锚点目录、发送前一眼、事件时间线；全部是纯前端 / 零额外请求，不改服务端 |

### 几个设计上比较特别的点

- **一个流装下多家发言**：用 AI SDK 原生 `data-roundtable` 数据片段，同 id 重复写入会
  更新同一个 part，于是单条助手消息里几块内容各自实时变长，不需要第二个 `useChat`。
- **请求改道不靠状态**：`DefaultChatTransport.prepareSendMessagesRequest` 看到请求体里的
  `roundtable` 配置就改道 `/api/roundtable`，普通聊天路径一字不改。
- **身份放 metadata**：谁说的、第几轮、哪道工序、实际用了哪家、有没有降级，都放在
  `ChatMetadata` 里，不塞进正文；可选字段让旧会话继续兼容。
- **两种编排只换一份计划**：讨论与分工共用同一个 SSE 接口、同一个视图组件、
  同一套上下文构造，差异只在 `lib/roundtable.ts` 的 `planTurns` / `planPipelineTurns`。
- **前后端只认一份算法**：`lib/context.ts` 的 `truncate()` 同时供服务端裁剪、
  界面预算预演、单元测试使用，所以「将发送 N 条」不是前端猜的；钉住标记放在
  `message.metadata.pinned`，随消息一起存本地、一起发给服务端，无需新增请求体字段。
- **账本可校验、且不含正文**：`lib/ledger.ts` 生成一条 `evidence` 记录，
  只留配置、统计、检索命中与「输入内容指纹」，绝不复制对话正文或密钥。
  `replayKey` 只对「会影响复现」的字段计算（用量 / 时间 / id 是结果，不参与），
  界面用 `verifyLedger()` 重算校验；在相同上下文下重发会得到不同 id、相同指纹，
  而在会话末尾追加消息会因上下文变长得到不同指纹 —— 如实反映链路已变。
  圆桌接口自行组装提示词、不走这套链路，因此明确标注「不生成账本」而不是拼假数据。
- **立场由汇总人给，代码只验格式**：`lib/roundtable.ts` 的汇总指令除自然语言结论外，
  另要求输出一段半角竖线分隔的「结构化收敛清单」；`lib/convergence.ts` 解析时把
  参与模型当白名单，编造的模型名与「无明确反方」之类占位词直接丢弃，
  两阵营都空的行作废。判定权交给读过全部发言的汇总人，界面不从中文里猜立场。
  机器协议用 `stripConvergenceBlock()` 从正文剥掉，界面与导出各用
  `ConvergenceView` / `convergenceMarkdown()` 重新排版成人能读的矩阵。
  分工指派、老消息、汇总失败都明说「不适用 / 旧格式」，不凑假矩阵。
- **实用功能零额外请求**：导入清洗、每会话配置 / 草稿、锚点目录、事件时间线的
  规则集中在 `lib/session-io.ts`（纯函数），界面与单测 import 同一份。
  `DefaultChatTransport` 的 `fetch` 只包一层读**已有**响应头，不新建请求、不改请求体；
  读到的摘要一处给「发送前一眼」标「上次」，一处追加进事件时间线。
  折叠一律用原生 `<details>`，不往 `Home()` 里加显示状态。

---

## 技术栈

Next.js 16（App Router / Turbopack / Cache Components）、React 19、TypeScript、
Tailwind CSS 4、Vercel AI SDK 7（`streamText` / `useChat` / `tool`）、zod 4、
Tavily、react-markdown、`node:test`。

---

## 目录结构

```
app/
  api/chat/route.ts          普通聊天接口（工具、RAG、限流、降级、metadata）
  api/roundtable/route.ts    多模型协作接口（无状态 SSE 编排）
  api/models/route.ts        可用厂商清单（只返回 id/label/configured）
  api/metrics/route.ts       运行指标（只读，进程内累计）
  page.tsx                   聊天页面（全部界面与交互）
components/                  Markdown、工具卡片、圆桌视图、上下文预演、证据卡、收敛卡、发送前一眼
lib/
  models.ts                  多厂商注册表（唯一读取 API key 的地方）
  model-env.ts               模型名环境变量解析（纯函数）
  fallback.ts                自动降级决策（纯函数）
  rate-limit.ts              滑动窗口限流（纯函数）
  observability.ts           结构化日志 + 进程内指标
  context.ts                 上下文裁剪 / 预演 / 钉住（纯函数，前后端共用）
  ledger.ts                  证据账本的生成、校验、解析与导出文本（纯函数）
  roundtable.ts              多模型协作的轮次 / 工序计划（纯函数）
  convergence.ts             收敛清单解析、分歧矩阵与导出文本（纯函数）
  session-io.ts              导入 / 每会话配置与草稿 / 锚点 / 响应头摘要 / 事件清洗（纯函数）
  retrieve.ts / knowledge.ts 本地知识库检索与切块
  presets.ts / tools/        角色预设、联网工具
content/knowledge.md         v2 RAG 的本地知识库
tests/                       node:test 用例
```

---

## 快速开始

```bash
npm install
cp .env.example .env.local     # 然后填入自己的密钥
npm run dev
```

打开 <http://localhost:3000>。改完 `.env.local` 后 `next dev` 会自动重载环境变量；
若没生效，重启一次即可。

### 常用命令

```bash
npm test            # 134 个用例，覆盖检索 / 预设 / 限流 / 模型名 / 降级 / 指标 / 两种编排 / 上下文 / 账本 / 收敛 / 会话 IO / 响应头摘要
npx tsc --noEmit    # 类型检查
npm run lint        # ESLint
git diff --check    # 提交前查尾随空白
npm run build       # 生产构建
```

---

## 环境变量

模板见 `.env.example`，实际值写在 `.env.local`（已被 `.gitignore` 的 `.env*` 忽略）。

**三条红线**：变量名绝不加 `NEXT_PUBLIC_` 前缀；密钥只由 `lib/models.ts` 在服务端读取；
`/api/models` 只返回 `id / label / configured`，不回显密钥或环境变量名。

| 变量 | 用途 |
|---|---|
| `DEEPSEEK_API_KEY` | DeepSeek 官方 |
| `COMPAT_API_KEY` + `COMPAT_BASE_URL` | 第一家 OpenAI 兼容端点（当前为硅基流动） |
| `TOKENHUB_API_KEY` + `TOKENHUB_BASE_URL` | 第二家兼容端点（腾讯云 TokenHub） |
| `COMPAT_MODEL` / `TOKENHUB_MODEL` | 可选。覆盖注册表里的保底模型名，**换厂商/换模型只改 `.env.local`** |
| `TAVILY_API_KEY` | 联网搜索与网页读取 |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` | 其余官方厂商，配了才出现在下拉框 |

`MODELS` 注册表支持可选 `baseURLEnv` / `modelEnv`：多家兼容端点共用同一段创建逻辑，
每家读自己的地址与模型名；官方厂商的 SDK 自带地址，不需要填。

**模型名必须和目标厂商清单里的调用名一致**（例如硅基流动用 `厂商/模型` 格式，
TokenHub 用控制台「模型广场」里的名字），不一致会返回 400。

---

## 架构与成本防线

- **接口无状态**：所有统计都是 `POST` 函数内的局部变量；历史由浏览器随请求发来。
  `/api/chat` 可被任意次复用，圆桌与分工都建立在这个前提上。
- **注册表模式**：加一家厂商 = 加一条环境变量 + `MODELS` 加一项 + `resolveModel` 加一个 case。
  选中厂商创建模型对象失败时（key 没配 / 地址缺失 / 代号不认识），
  `lib/fallback.ts` 按注册表顺序**自动降级**，最多试 3 家，并在 metadata 与
  `X-Fallback-From` 里标明。注意这是「流开始前」的降级，运行中 429 不在此列。
- **限流**：同一 IP 60 秒 10 次（圆桌用独立 key 分开计数），超限返回 429 + `Retry-After`；
  进程内、重启清零。
- **单次请求成本**：普通 / 研究超时 25 / 55 秒，工具执行预算 6 / 12 次，
  `stepCountIs` 5 / 8 步；圆桌整体 90 秒、单次发言 1000 输出 token、默认不注册工具。
- **上下文**：`truncate()` 从最新消息往回保留（默认 12000 字符），
  钉住消息无视预算优先保留，但受 8 条 / 6000 字符两道上限约束（在纯逻辑层设防，
  请求体伪造也撑不爆）；圆桌 `buildPrompt` 另有单条 1200 / 整段 8000 字符两道截断。
- **收敛清单**：汇总指令限制「每类最多 4 条、每条 60 字」，`lib/convergence.ts`
  在解析层再设 12 条 / 单条 160 字符第二道防线，阵营名做参与模型白名单校验；
  清单只是汇总发言的正文，服务端接口无需改动，也不额外发请求。
- **账本**：`evidence` 放在 finish 的 `messageMetadata` 里，随消息存 localStorage；
  响应头 `X-Evidence-Id` 与 `[stardust]` 日志里的 `evidence` / `replayKey`
  可把「一次请求」与「一条消息上的账本」对上号。导出 .md 追加账本段，
  导出 .json 因保留 messages 原样而自带账本。
- **可观测性**：`logEvent()` 打 `[stardust]` 前缀的结构化 JSON 日志，
  `GET /api/metrics` 返回进程内累计指标与最近 20 条明细。
  日志与接口只含数字、英文代号与中文简述，**不含请求正文、不含密钥**。

---

## 部署到 Vercel

1. 把仓库推到 GitHub，在 Vercel 导入项目。
2. 在项目 **Settings → Environment Variables** 里按上表填同样的变量名，代码无需改动。
   `.env.local` 不会、也不应该被提交。
3. `npm run build` 本地先过一遍。构建产物里 `/` 是静态页，四个 API 均为 Dynamic；
   `content/knowledge.md` 已被 Turbopack 自动收进 `.nft.json`，
   **不需要**额外配置 `outputFileTracingIncludes`。
4. 接口用 `await connection()` 声明「必须在请求时执行」，以兼容 Cache Components；
   不要改回 `export const dynamic = 'force-dynamic'`，那会编译报错。

### serverless 上的已知边界

- 限流、Tavily 短期缓存、运行指标都是**进程内内存**：多实例各算各的，重启 / 重新部署清零。
  正式产品需要换成共享 KV / Redis。
- `/api/metrics` 与 `/api/models` 一样只读且未加鉴权；对外提供服务前应加一层认证。
- 会话历史只存浏览器 localStorage，换设备 / 清缓存会丢；没有账号体系与云端持久化。
- 自动降级只在流开始前生效；模型已开始输出后的 429 / 超时需要重试整条流，尚未实现。
- 目前只真机验证过 DeepSeek、硅基流动、TokenHub 三家端点。

---

## 后续可做

L4 之后的候选方向：影子对照（另一家便宜模型只在结论不一致时提示）、
工具调用复盘与预算重放、模型能力指纹、知识沉淀回流、注入/投毒演练台。
（上下文预算预演 / 钉住历史、辩论收敛 / 分歧矩阵、可复现会话 / 证据账本、
六项实用功能均已完成，见功能一览。）
需要外部基础设施的部分（云端持久化、鉴权、共享限流）应与账号体系一起设计。
