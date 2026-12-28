# StardustChat

一个可部署的**多厂商流式 AI 对话应用（BYOK 的 AI 壳）**，用来完整走一遍「AI 应用工程师」的实践链路：
从最简流式对话，到工具调用、本地知识库检索、产品化界面、多模型协作，再到制作图片。
模型调用、联网搜索与出图的费用都由使用者在 `/settings` 里自己提供密钥，服务端只转发与编排。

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
| 限制与预算 | 项目里所有写死的数值上限集中登记在 `lib/limits.ts`（48 项），`/settings` 按分组自动生成表单：默认值一字未改，区间内随意调、越界自动夹回；圆桌单次发言输出、上下文预算、超时、工具预算、步数、限流、缓存、草稿/目录/事件条数、图片提示词与张数等都能改 |
| BYOK 壳 | **设置页 `/settings`**：自己添加 / 修改不同厂家的 API key 与 Tavily 搜索 key、每家单独的上下文上限与输出上限、内置 6 家覆盖与停用；自定义厂商自动同步进模型下拉与圆桌候选；密钥只存本机、界面只显后四位，导出默认脱敏 |
| 设置接口层 | 三页读写统一走 `lib/settings-store.ts` 的 `settingsClient`（`get` / `put` / `delete` 全异步，返回值仿 HTTP：`ok / status / settings / source / error`），本机实现存带 `version` 的信封并兼容老数据；**将来接云端只换接口层那一行实现，页面不动**。当前密钥仍只存本机；按用户口径「后面有后端也要上传密钥」，上传形状已做实：`buildUploadEnvelope()` 带 `keyPolicy` 与时间戳且保留完整 key，`keyPresence()` 只报数量不回显内容，HTTP 客户端的 PUT 已接好，但**未启用** |
| 安静模式 | 设置页开关或聊天页右上角按钮：一键收起预算预演 / 证据账本 / 分歧矩阵 / 发送前一眼等分析卡与用量、工具统计、首字、运行统计、事件时间线等徽章，界面退回纯聊天。**只改渲染**：数据照常收集、请求与存储一行未动，关掉即原样回来；偏好存同一份设置、走同一条接口层 |
| 制作图片 | **图片工作台 `/image`**：自己添加多家出图厂商（OpenAI 兼容 `/images/generations` 端点 + 模型名 + key，也可从聊天厂商复制）；写提示词、选尺寸（白名单 + 自定义）/ 质量 / 风格 / 张数 → 生成 → 预览 / 下载 / 打开原图；最近结果存本机、刷新不丢。聊天主链路零改动，出图参数与上限同样在设置页可调 |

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
- **谁用谁付钱（BYOK）**：项目现在是个壳，付费服务都由用户自带密钥。
  `lib/byok.ts` 是一份零依赖纯函数，前后端共用同一套白名单清洗：
  `/settings` 把厂商（名称 / baseURL / 模型名 / key / 上下文上限 / 输出上限）与 Tavily key
  经 `lib/settings-store.ts` 的接口层存本机 localStorage（带版本信封）；
  聊天页按 `byokForRequest()` 只带「本次可能用到的几家」进请求体；
  服务端 `cleanByokPayload()` 再洗一遍，`resolveModel(id, override)` 优先用用户配置、
  找不到注册表项时按 OpenAI 兼容端点创建，环境变量仅作兜底。
  新厂商通过 `mergeProviderOptions()` 并入同一份清单，所以下拉框、圆桌白名单、
  会话配置校验会**自动同步**，无需改注册表或重新构建。
  新红线：用户自己的 key 允许存本机并随请求发送，但服务端绝不写日志、不进账本、
  不进响应头、不回显、不进导出文件，只在本次 POST 的局部变量里存在；
  `/api/models` 与合并后的清单仍只回 `id / label / configured`。
- **出图能力独立成台，不塞进聊天流**：`/image` 页面负责参数、预览、下载与本机历史，
  `/api/image` 负责限流、清洗、转发与中文错误，`lib/image.ts` 是前后端共用的纯逻辑层。
  出图是「用户主动发起的重操作」（参数多、可能等几十秒、一次好几张），
  走 OpenAI 兼容的 `/images/generations`；厂商返回 `url` 或 `b64_json` 都能显示。
  之所以不做成聊天里的一个工具：几 MB 的图片数据混进模型上下文、SSE 流和会话存档
  会拖慢并撑爆原有的聊天，属于典型的弄巧成拙。现在 `/api/chat` 一行未改，
  聊天页只多一个入口链接，想要图时点进工作台即可。
- **两套厂商清单互不干扰**：聊天厂商用 `custom-` 前缀、图片厂商用 `image-` 前缀，
  `imageForRequest()` 只带选中的那一家出图厂商，`byokForRequest()` 则完全不带图片厂商，
  绝不会把聊天 key 发到出图端点。脱敏导出会把两套 key 一起抹掉，只留可分享的骨架。
- **限制集中登记、按请求生效**：所有数值上限（默认值、允许区间、中文说明、作用位置）
  都写在 `lib/limits.ts` 一张表里，设置页按它自动生成表单，界面与服务端用同一份
  `cleanLimits()` / `limitOf()` 清洗取值。分级很重要：成本与质量类参数随 `byok.limits`
  走、只影响本次请求；界面类只在本机生效；限流窗口与缓存容量是服务端全局，
  **不随请求体走**（否则访客能构造请求把自己的限流放大），改为在设置页生成
  环境变量文本由部署者填写。各纯逻辑模块用「可选参数 + 默认值」接入，
  不传参数时行为与改造前逐行一致，因此老测试不必改写。
- **设置读写做成「仿接口」形状，为接云端留好替换点**：以前三个页面各自
  `localStorage.getItem/setItem`（共 7 处），现在统一 `await settingsClient.get()`
  / `put()` / `delete()`，返回 `SettingsResult` 仿 HTTP 响应（含 `status` 与中文 `error`）。
  本地实现写 `{ version: 1, data: ... }` 信封，读时兼容老版「裸设置」；
  `createHttpSettingsClient()` 已把 GET / PUT / DELETE 的形状摆好但**未启用**，
  将来接云端把模块底部 `settingsClient` 那一行换掉即可，页面、清洗、导出导入全不用改。
  用户明确「密钥目前仍只存本机，后面有后端也要上传」：因此 PUT 走
  `buildUploadEnvelope()`，提交带 `keyPolicy: 'cloud-upload'` 与 `meta.updatedAt`、
  **保留完整 key** 的信封；`keyPresence()` 提供只报数量、不回显内容的审计摘要。
  切换成云端实现时需同步补鉴权、HTTPS、服务端加密存储与不落日志（见 `lib/byok.ts` 头部）。
  安静模式偏好 `quietMode` 也在这份设置里，两个入口（设置页 / 聊天页右上角）
  都通过接口层写回，不存在第二份散落的布尔值。
  数字输入框改用本地草稿，允许清空与中间态，失焦才规范、保存才最终夹范围，
  修掉了「改限制时数字立刻弹回默认值」的体验问题。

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
  api/image/route.ts         制作图片接口（限流、清洗、转发 /images/generations、中文错误）
  api/models/route.ts        可用厂商清单（只返回 id/label/configured）
  api/metrics/route.ts       运行指标（只读，进程内累计）
  page.tsx                   聊天页面（全部界面与交互）
  image/page.tsx             图片工作台（参数、生成、预览、下载、本机历史）
  settings/page.tsx          设置页（BYOK：聊天厂商 / 图片厂商 / 密钥 / 参数 / 限制与预算 / 导入导出）
components/                  Markdown、工具卡片、圆桌视图、上下文预演、证据卡、收敛卡、发送前一眼、图片网格
lib/
  models.ts                  多厂商注册表（服务端读 key 与创建模型对象；支持 BYOK 覆盖）
  byok.ts                    用户自带密钥的配置清洗、清单合并与请求体最小化（纯函数）
  settings-store.ts          设置的仿接口层（get/put/delete、版本信封、本地实现、云端替换点）
  limits.ts                  全部数值限制的注册表、清洗、取值与分组（纯函数）
  model-env.ts               模型名环境变量解析（纯函数）
  fallback.ts                自动降级决策（纯函数）
  rate-limit.ts              滑动窗口限流（纯函数）
  observability.ts           结构化日志 + 进程内指标
  context.ts                 上下文裁剪 / 预演 / 钉住（纯函数，前后端共用）
  ledger.ts                  证据账本的生成、校验、解析与导出文本（纯函数）
  roundtable.ts              多模型协作的轮次 / 工序计划（纯函数）
  convergence.ts             收敛清单解析、分歧矩阵与导出文本（纯函数）
  session-io.ts              导入 / 每会话配置与草稿 / 锚点 / 响应头摘要 / 事件清洗（纯函数）
  image.ts                   制作图片的清洗、白名单、请求体与响应 / 历史清洗（纯函数，前后端共用）
  retrieve.ts / knowledge.ts 本地知识库检索与切块
  presets.ts / tools/        角色预设、联网工具、出图端点的 HTTP 调用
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
npm test            # 218 个用例，覆盖检索 / 预设 / 限流 / 模型名 / 降级 / 指标 / 两种编排 / 上下文 / 账本 / 收敛 / 会话 IO / 响应头摘要 / BYOK 清洗 / 图片制作 / 限制注册表与接线 / 设置接口层（含上传信封、审计摘要、安静模式偏好）
npx tsc --noEmit    # 类型检查
npm run lint        # ESLint
git diff --check    # 提交前查尾随空白
npm run build       # 生产构建
```

---

## 环境变量

模板见 `.env.example`，实际值写在 `.env.local`（已被 `.gitignore` 的 `.env*` 忽略）。

**BYOK 优先、环境变量兜底**：现在密钥主要在使用者手里，打开 `/settings` 自己填即可，
不必改 `.env.local`、不必重启。下面这些变量仍有两用：本机开发预置的兜底 key、
以及「设置页没填那一项」时的回退。部署后每位访客用自己浏览器里的配置。

**红线（BYOK 版）**：变量名绝不加 `NEXT_PUBLIC_` 前缀；服务端只在
`lib/models.ts` / 两个联网工具里读取 key；用户随请求带来的 key 只在本次 POST 局部变量里存在，
绝不写日志、账本、响应头或导出文件；`/api/models` 只返回 `id / label / configured`，
不回显密钥或环境变量名。设置页的密钥经接口层只存浏览器 localStorage，界面只显示后四位掩码，
导出设置默认脱敏。

| 变量 | 用途 |
|---|---|
| `DEEPSEEK_API_KEY` | DeepSeek 官方 |
| `COMPAT_API_KEY` + `COMPAT_BASE_URL` | 第一家 OpenAI 兼容端点（当前为硅基流动） |
| `TOKENHUB_API_KEY` + `TOKENHUB_BASE_URL` | 第二家兼容端点（腾讯云 TokenHub） |
| `COMPAT_MODEL` / `TOKENHUB_MODEL` | 可选。覆盖注册表里的保底模型名，**换厂商/换模型只改 `.env.local`** |
| `TAVILY_API_KEY` | 联网搜索与网页读取 |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` | 其余官方厂商，配了才出现在下拉框 |
| `IMAGE_API_KEY` + `IMAGE_BASE_URL` / `IMAGE_MODEL` | 可选。出图端点的兜底 key（默认仍由 `/settings` 里用户自己填）；地址默认 `https://api.openai.com/v1`，模型默认 `gpt-image-1` |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX_REQUESTS` | 可选。限流窗口（默认 60000 毫秒）与每窗口次数（默认 10） |
| `FETCH_CACHE_ENTRIES` / `FETCH_CACHE_CONTENT_CHARS` / `FETCH_CACHE_TTL_MS` | 可选。网页抓取缓存的条目数（20）/ 单页正文上限（50000 字符）/ 有效期（600000 毫秒） |

出图接口同样按 IP 限流，但用 `image:` 前缀与聊天 / 圆桌**分开计数**。
图片提示词字数、一次几张、超时、返回条数、单张 base64 上限都是「随请求生效」的
`request` 级项，在 `/settings` 的「图片制作」分组里调；本机历史条数与最多几家图片厂商
是 `client` 级，只影响这台浏览器。

最后五个是「服务端全局」项，不能随请求体带；在 `/settings` 的「服务端全局」分组里
调好后点「复制环境变量文本」，填到 `.env.local` 或托管平台的环境变量面板并重启即可。

`MODELS` 注册表支持可选 `baseURLEnv` / `modelEnv`：多家兼容端点共用同一段创建逻辑，
每家读自己的地址与模型名；官方厂商的 SDK 自带地址，不需要填。

**模型名必须和目标厂商清单里的调用名一致**（例如硅基流动用 `厂商/模型` 格式，
TokenHub 用控制台「模型广场」里的名字），不一致会返回 400。

---

## 架构与成本防线

- **接口无状态**：所有统计都是 `POST` 函数内的局部变量；历史由浏览器随请求发来。
  `/api/chat` 可被任意次复用，圆桌与分工都建立在这个前提上。
- **注册表模式 + BYOK 覆盖**：开发者加一家厂商 = 加一条环境变量 + `MODELS` 加一项 +
  `resolveModel` 加一个 case；**使用者**加一家厂商则只要去 `/settings` 填地址 / 模型名 / key，
  `resolveModel(id, override)` 会走 OpenAI 兼容适配器，不改代码、不重新构建。
  选中厂商创建模型对象失败时（key 没配 / 地址缺失 / 代号不认识），
  `lib/fallback.ts` 按合并后的清单顺序**自动降级**，最多试 3 家，并在 metadata 与
  `X-Fallback-From` 里标明。注意这是「流开始前」的降级，运行中 429 不在此列。
  请求体里的 `byok` 只带本次选中的厂商 + 降级候选 / 圆桌参与方，最多 6 家，
  由 `lib/byok.ts` 的纯函数在前后端各洗一次。
- **限流**：默认同一 IP 60 秒 10 次（圆桌、出图各用独立 key 分开计数），超限返回 429 + `Retry-After`；
  进程内、重启清零。窗口与次数可由部署者通过上面那两个环境变量调整，
  设置页只生成文本不随请求发送，避免访客自行放大额度。
- **单次请求成本（默认值，全部可在设置页改）**：普通 / 研究超时 25 / 55 秒，
  工具执行预算 6 / 12 次，`stepCountIs` 5 / 8 步；圆桌整体 90 秒、
  单次发言 1000 输出 token（思考模型需要给 `reasoning_content` 留余量）、默认不注册工具；
  出图提示词 4000 字符、一次 1 张、超时 60 秒、返回最多 10 张、单张 base64 上限 400 万字符。
- **上下文**：`truncate()` 从最新消息往回保留（默认 12000 字符，设置页可按厂商改到 2000~100000），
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
   `.env.local` 不会、也不应该被提交。BYOK 模式下这一步是可选的：
   不填任何 key 也能部署，访客打开 `/settings` 自己填各自的厂商与 Tavily key 即可使用。
3. `npm run build` 本地先过一遍。构建产物里 `/`、`/settings`、`/image` 是静态页，五个 API 均为 Dynamic；
   `content/knowledge.md` 已被 Turbopack 自动收进 `.nft.json`，
   **不需要**额外配置 `outputFileTracingIncludes`。
4. 接口用 `await connection()` 声明「必须在请求时执行」，以兼容 Cache Components；
   不要改回 `export const dynamic = 'force-dynamic'`，那会编译报错。

### serverless 上的已知边界

- 限流、Tavily 短期缓存、运行指标都是**进程内内存**：多实例各算各的，重启 / 重新部署清零。
  正式产品需要换成共享 KV / Redis。
- `/api/metrics` 与 `/api/models` 一样只读且未加鉴权；对外提供服务前应加一层认证。
- 会话历史、BYOK 设置与出图记录都只存浏览器 localStorage，换设备 / 清缓存会丢；没有账号体系与云端持久化。
  设置部分已通过 `settingsClient` 做好云端替换点（含上传密钥的信封形状），但**当前未启用**：
  用户口径是「密钥目前仍只存本机，后面要是有后端的话也要上传」，届时须一并补鉴权与加密存储。
  出图记录含图片本体，条数与单张大小可在「图片制作」分组里调，触到浏览器存储上限时会安静跳过写入。
  用户 key 随每次请求发给自己的服务端，服务端不持久化（详见 `lib/models.ts` 的新红线注释）；
  只有用户自己信任的端点才该填进 `baseURL`，因为服务端会真的去请求它。
- 自动降级只在流开始前生效；模型已开始输出后的 429 / 超时需要重试整条流，尚未实现。
- 目前只真机验证过 DeepSeek、硅基流动、TokenHub 三家端点。

---

## 后续可做

L4 之后的候选方向：影子对照（另一家便宜模型只在结论不一致时提示）、
工具调用复盘与预算重放、模型能力指纹、知识沉淀回流、注入/投毒演练台。
（上下文预算预演 / 钉住历史、辩论收敛 / 分歧矩阵、可复现会话 / 证据账本、
六项实用功能、BYOK 壳、限制注册表、制作图片、设置接口层与安静模式均已完成，见功能一览。）
需要外部基础设施的部分（云端持久化、鉴权、共享限流）应与账号体系一起设计。
