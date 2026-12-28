'use client';

/**
 * ============================================================
 * 文件：app/page.tsx —— 聊天页面（用户看到的整个界面）
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 左侧是会话列表（新建 / 切换 / 删除），右侧是消息区和输入框。
 * 它负责：选厂商、发消息、把模型一个字一个字蹦出来的过程显示出来、
 * 停止生成、把对话存到浏览器里（刷新不丢）、显示 token 用量和首字延迟，
 * 以及 v3 产品化补上的：首屏示例引导、窄屏适配、输入长度与失败提示边界、
 * 会话累计用量、把当前会话导出成 Markdown / JSON 文件。
 * L4 又加了「多模型协作」：勾选多家模型，可选圆桌讨论（轮流发言再汇总）
 * 或分工指派（起草 → 审校 → 定稿）；界面按「轮次 / 工序 / 发言者」分组展示
 * （详见 components/roundtable.tsx）。
 * 输入框上方还有「上下文预算预演」：发送前显示会保留 / 丢弃几条历史、
 * 预算占用和粗略 token 数（详见 components/context-preview.tsx）。
 * 它只做展示，不改 useChat 的 messages / status，也不新增请求。
 * 每条消息可「钉住」：标记写进 message.metadata.pinned，随消息一起存本地、
 * 一起发给服务端，裁剪时优先保留（上限见 lib/context.ts）。
 * 普通聊天的助手回答还带一份「证据账本」（metadata.evidence）：记录当时用的
 * 配置、上下文统计、检索命中、工具账单与可校验的复现指纹，界面可展开查看、
 * 导出时一起带走，并能「按此配置重放」同一问题（见 components/evidence.tsx）。
 * 圆桌接口自行组装提示词、不走这套裁剪 / RAG / 工具，因此不生成账本，
 * 界面会明确标「不适用」，而不是拼一份对不上的假记录。
 * 圆桌讨论的汇总发言末尾还附一段「结构化收敛清单」，界面把它画成
 * 「议题 × 模型」的分歧矩阵，并列出共识、待确认与收敛轨迹
 * （详见 components/convergence.tsx 与 lib/convergence.ts）；机器协议原文
 * 会从汇总正文剥掉，导出文档也不再带上它（第 3 小步改由结构化段落代替）。
 *
 * 【安静模式（当初清单里的「0 号元功能」）】
 * settings.quietMode 为 true 时，用条件渲染收起上面这些分析卡与统计徽章
 * （预算预演 / 证据账本 / 分歧矩阵 / 发送前一眼 / 用量 / 工具统计 / 首字延迟 /
 * 运行统计 / 事件时间线 / 模式标记），界面退回纯聊天。
 * 它**只改 JSX 长什么样**：数据照常收集、localStorage 照常写、请求与 useChat
 * 链路一行未动，关掉开关后界面与记录原样回来，所以不会「弄巧成拙」。
 * 钉住、复制、重新生成、目录、导入导出与图片 / 设置入口都保留。
 * 右上角按钮与 /settings 页的开关都走 settingsClient 写回同一份 UserSettings，
 * 不会出现两处各存一个布尔值、将来接云端还要翻两遍的情况。
 *
 * 【'use client' 是什么意思】
 * Next.js 默认把组件放在服务端渲染。但这里要用 useState、useEffect、
 * localStorage、事件点击，这些都只能在浏览器里跑，所以第一行必须写
 * 'use client'，把本文件标记成「客户端组件」。
 * 注意：父级 app/layout.tsx 仍是服务端组件，两者并不冲突。
 *
 * 【数据是怎么流动的】
 *   用户打字 → submit() → useChat 的 sendMessage()
 *     → DefaultChatTransport 发 POST 到 /api/chat（带上选中的 model / preset / mode）
 *     → 服务端边生成边用 SSE 把片段推回来
 *     → useChat 自动更新 messages，界面随之重渲染
 *     → 一轮结束（status 变 ready）后把消息写进 localStorage
 *
 * 【多模型协作怎么复用这条链路，而没有第二个 useChat】
 *   transport 上的 prepareSendMessagesRequest 会在发请求前看一眼 body：
 *   带 roundtable 配置就把 api 换成 /api/roundtable，并把配置摊平进请求体；
 *   没带就原样走 /api/chat。所以 messages / status / error / stop / regenerate
 *   仍然是同一套，Home() 里只多了三个「界面配置」状态（开关、勾选、轮数），
 *   不与 useChat 的内部状态耦合 —— 这正是当初为 L4 留的纪律。
 *
 * 【几个新手名词】
 * - hook：useXxx 开头的函数，是 React 提供的「能力」，只能在组件里调用。
 * - useState：一个「值变了就自动刷新界面」的变量，返回 [当前值, 修改函数]。
 * - useRef：一个「改了不会刷新界面」的小盒子，适合记时间戳、记标记位。
 * - useEffect：界面渲染完之后要做的「副作用」，比如发请求、读写本地存储。
 *   末尾的 [...] 是依赖数组：只有里面的值变了，这个 effect 才重新执行。
 * - localStorage：浏览器自带的小仓库，只能存字符串，刷新页面也不会丢。
 *   JSON.stringify 把对象变成字符串，JSON.parse 把字符串变回对象。
 * - 泛型 <ChatUIMessage>：给「消息」这个类型附加我们自定义的字段类型，
 *   写错字段时编辑器会提醒。
 *
 * 【为什么好几个 setState 都包在 queueMicrotask 里】
 * 本项目打开的 ESLint 规则禁止「在 useEffect 里同步调用 setState」
 * （会造成多余的连续渲染）。把更新放进回调里就合规了。
 * 这不是业务需求，是工具链要求，别随手删掉。
 */

// ── 依赖 ──────────────────────────────────────────────────
// react：界面基础能力。SyntheticEvent 是表单提交事件的类型，
//        用来替代已被标记为弃用的 FormEvent（用法一样，都是 e.preventDefault()）。
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
// @ai-sdk/react：useChat 是 AI SDK 提供的「聊天状态管理器」。
// 注意 7.x 里它不再管输入框，也不再提供 append()/handleSubmit，
// 发消息要用 sendMessage({ text })，消息内容要读 message.parts。
import { useChat } from '@ai-sdk/react';
// ai：DefaultChatTransport 负责「把请求发到哪个接口」；UIMessage 是一条消息的类型。
import { DefaultChatTransport, type UIMessage } from 'ai';
// 自己写的 Markdown 渲染组件：把模型返回的 Markdown 源码变成带样式的标题/列表/代码块。
// 路径里的 @/ 指向项目根目录（tsconfig.json 的 paths 已配置）。
import { Markdown } from '@/components/markdown';
// 工具调用卡片：把流式返回的 webSearch 片段显示成「搜索中 / 完成 / 来源」
import { ToolCards } from '@/components/tool-card';
// L4 圆桌视图：把一条助手消息里的多块「发言」按轮次 / 发言者分组显示。
// 它和 ToolCards 一样只接收 parts，不碰 useChat 的状态。
import { RoundtableView, extractTurns } from '@/components/roundtable';
// 发送前的「上下文预算预演」面板：告诉用户哪几条历史会被丢掉。
// 它和服务端共用 lib/context.ts 的同一份 truncate()，所以数字不是猜的。
import { ContextPreview } from '@/components/context-preview';

// 预设角色清单：PRESETS 是下拉框的选项，DEFAULT_PRESET_ID 是初始值。
// route.ts 用的是同一份文件，保证前后端认的是同一批 id，不会写岔。
import { PRESETS, DEFAULT_PRESET_ID } from '@/lib/presets';
// L4 圆桌的「至少 2 家」下限。为什么客户端能 import 服务端也在用的文件：
// lib/roundtable.ts 是纯逻辑，不读环境变量、不碰 API key，
// 前后端共用同一份下限，界面提示才不会和后端的校验对不上。
// 家数「上限」如今由设置页决定，在 Home() 里用 limitOf 取，不再是写死的常量。
import { MIN_MODELS } from '@/lib/roundtable';
// ③ 证据账本的纯函数：界面负责「清洗校验 / 导出成文 / 复现配置」，
// 服务端负责「生成」，两边 import 同一份 lib/ledger.ts，口径永远一致。
// 它不读环境变量、不碰 key、不发请求，浏览器打包进来是安全的。
import { parseLedgerEvidence, ledgerMarkdown, replayConfigOf } from '@/lib/ledger';
// 只借类型的那部分仍写成 import type：编译后整行擦掉。
import type { LedgerEntry } from '@/lib/ledger';
// 证据卡：显示账本、当场校验指纹、提供「按此配置重放」入口。
// 和 ContextPreview 一样是纯展示组件，不碰 useChat 的状态。
import { EvidenceView } from '@/components/evidence';
// ② 分歧矩阵：把圆桌汇总发言里的「结构化收敛清单」解析成议题 × 模型的表格。
// 汇总正文与导出用的剥离函数也来自同一份纯逻辑，界面 / 导出不会出现两套口径。
import { ConvergenceView } from '@/components/convergence';
// ② 收敛纯逻辑：界面卡、导出文档、单元测试共用同一份，矩阵口径只有一处。
// stripConvergenceBlock 把机器协议从「给人读的正文」里剥掉，
// convergenceFromTurns + convergenceMarkdown 再把同一份内容排版成人能读的表。
import { stripConvergenceBlock, convergenceFromTurns, convergenceMarkdown } from '@/lib/convergence';
// 「导入 .json」的白名单解析器：纯函数，不碰 key、不发请求，坏文件返回 null。
// 界面只负责读文件与写 localStorage，数据清洗规则全部在 lib/session-io.ts。
import {
  parseSessionImport, cleanSessionConfig, cleanDraft, buildAnchors, anchorDomId,
  parseResponseMeta, apiPathOf, cleanTimeline, appendEvent, eventLine,
  type SessionConfig, type RequestMeta, type TimelineEvent,
} from '@/lib/session-io';
// 「发送前一眼」：不展开的一行总览，纯展示组件，零状态、零请求。
// 放在上下文预算明细上方：先扫一眼关键数字，想看丢弃了哪几条再点开明细。
import { SendGlance } from '@/components/send-glance';
// BYOK（用户自带密钥）的纯逻辑层：合并厂商清单、生成最小请求体、算上下文预算。
// 它是零依赖纯函数，浏览器 import 安全；清洗规则与服务端 /api/* 用的是同一份，
// 不会出现前后端口径不一致。
import {
  cleanSettings, mergeProviderOptions, byokForRequest, budgetOfSettings,
  type UserSettings,
} from '@/lib/byok';
// 设置的统一接口层：本页不再直接 getItem('stardust-chat:settings')，
// 而是 await settingsClient.get()；将来接云端只换接口层的实现。
// settingsStorageKey() 只用于比对 storage 事件的键名。
import { settingsClient, settingsStorageKey } from '@/lib/settings-store';
// 限制注册表：前端那些写死的数（输入字数、草稿长度、锚点条数、圆桌家数……）
// 统一改成 limitOf(settings.limits, '...') 现取，没改过就得到注册表里的默认值。
import { limitOf } from '@/lib/limits';
// 「流已开始后失败」的自动重试决策：哪些错误值得重发、等多少毫秒、还能重试几次，
// 全部是零依赖纯函数（见 lib/retry.ts），页面只负责接线与显示一句中文状态。
import {
  isRetryableError, canAutoRetry, retryDelayMs, retryHint, retryExhaustedHint,
  type RetryPolicy,
} from '@/lib/retry';


// ── 类型定义：只是给编辑器看的「形状说明」，运行不存在 ──────

/** 下拉框里的一项：内部代号、显示名、这家有没有配好 key */
type ModelOption = { id: string; label: string; configured: boolean };

/**
 * 左侧会话列表里的一项：唯一 id、标题、最后更新时间（毫秒时间戳）。
 * config 是可选的「这个会话各自的配置」（模型 / 角色 / 模式 / 圆桌设置）：
 * 升级前存下的老会话、导入的会话都没有它，切过去时保持当前配置不变。
 * 用可选字段而不是必填，就是为了不改坏已有的 localStorage 数据。
 */
type ChatSession = { id: string; title: string; updatedAt: number; config?: SessionConfig };

/**
 * /api/metrics 返回里「界面要显示」的那几个数字。
 * 只声明用到的字段：服务端以后加统计项，前端不用跟着改类型。
 * 数字都是「本实例本次启动以来」的累计，重启 dev server 会清零。
 */
type MetricsView = {
  requests: number; ok: number; errors: number; blocked: number;
  totalTokens: number; fallbacks: number; turns: number;
};

/**
 * 挂在「一条助手消息」上的额外信息（metadata）。
 * 服务端在生成结束时把这些塞进流里，随消息传回前端并一起存进 localStorage。
 *
 * 【为什么每个字段都带问号（可选）】
 *   ① 有些厂商不返回 token 用量，那就是 undefined；
 *   ② 更重要：这里在给以后的多模型功能预留位置。
 *      你现在浏览器里存着的旧会话，消息里压根没有 model/round/preset/toolStats/citations，
 *      加了问号才不会一读历史就报错（缺了就是 undefined）。
 *
 * 【每个字段各自干什么】
 *   usage     这条回答花了多少 token（输入 / 输出 / 合计）
 *   model     这条回答是哪个厂商生成的 —— 以后「多模型并排」靠它区分谁是谁
 *   fallbackFrom 若发生自动降级，记下原本选的是哪家（英文代号）
 *   round     第几轮发言 —— 以后「圆桌讨论」靠它把同一轮的话归到一起
 *   preset    生成这条回答时用的哪个角色 —— 切角色不回溯历史，
 *             留着它才能在界面上标出「这条是翻译模式答的」
 *   toolStats 这条回答背后的工具调用账单（调了几次、读了多少正文、有没有被预算挡下、
 *            是不是用「深度研究」模式生成的）
 *   citations 这条回答引用了哪些本地知识块 —— 界面上的「引用资料」区块读它，
 *            老消息没有这个字段就不显示，同样靠可选问号兼容
 */
type ChatMetadata = {
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  model?: string;
  // 自动降级：服务端发现选中的厂商不可用（key 没配 / 地址缺失）时，
  // 会按注册表顺序换一家，并在 finish 的 metadata 里记下「原本选的是谁」。
  // 老消息没有这个字段，靠可选问号继续兼容。
  fallbackFrom?: string;
  /**
   * 钉住历史：用户把这条消息标记为「裁剪时优先保留」。
   * 为什么放在 metadata 而不是单独的请求体字段：它会随消息一起存进
   * localStorage、一起发给服务端，切换会话和刷新都不会丢；
   * 服务端 lib/context.ts 的 truncate() 直接读它，无需新增接口参数。
   * 老消息没有这个字段即视为「未钉住」，带问号是为了兼容历史会话。
   */
  pinned?: boolean;
  round?: number;
  preset?: string;
  toolStats?: {
    toolCalls?: number;
    webSearch?: number;
    webFetch?: number;
    fetchedChars?: number;
    blocked?: number;
    budget?: number;
    research?: boolean;
  };
  // v2 RAG：这条回答引用了哪些本地知识块。
  // 带问号是必须的 —— 升级前存下的老消息没有这个字段，
  // 不加问号一读历史会话就会报错。
  citations?: {
    id: string;        // 知识块编号，如 "c1"
    title: string;     // 块标题，界面上显示它
    score: number;     // 相关度 0~1，显示时保留两位小数
    matched: string[]; // 命中了哪些词，用来解释「为什么引用它」
  }[];
  /**
   * L4 圆桌：这条助手消息是「一场圆桌讨论」时的规模信息。
   * 服务端在流的 start / finish 时写进 messageMetadata，客户端合并到这里。
   * 普通聊天消息没有这个字段，界面据此不显示圆桌标记、导出也不拼发言块。
   * 身份信息依旧放 metadata，不塞正文 —— 沿用当初为多模型留的约定。
   */
  roundtable?: {
    models?: string[];   // 参与了哪几家
    rounds?: number;     // 讨论了几轮
    turns?: number;      // 一共几次发言（含最后的汇总）
    completed?: number;  // 成功完成的发言数
    calls?: number;      // 实际模型调用次数
    mode?: string;       // L4-B：'discuss' | 'pipeline'，老消息没有就是讨论模式
    phases?: string[];   // 分工指派的阶段名（起草 / 审校 / 定稿）
  };
  /** L4 预留的「阶段」字段，和 model / round 是一组；老消息没有就是 undefined */
  stage?: string;
  /**
   * ③ 证据账本：这条回答当时用的配置、上下文统计、检索命中、
   * 工具账单与可校验的复现指纹。服务端在 finish 的 messageMetadata 里生成，
   * 随消息存进 localStorage。只记统计与指纹，不含对话正文与 key。
   * 老消息和圆桌消息都没有这个字段，界面据此不显示账本区块。
   */
  evidence?: LedgerEntry;
};


/** 把上面的 metadata 类型「贴」到标准消息类型上，这样写 message.metadata.usage 才有提示 */
type ChatUIMessage = UIMessage<ChatMetadata>;

// ── localStorage 的键 ─────────────────────────────────────
// 为什么要分开存：会话目录、当前选中哪个会话、每个会话的消息、每个会话的草稿，
// 各存各的，互不覆盖。带会话 id 的那两个键让「一个会话一份数据」成为自然结果。
const INDEX_KEY = 'stardust-chat:sessions';   // 存「所有会话的目录」（ChatSession[]）
const ACTIVE_KEY = 'stardust-chat:active';    // 存「当前会话的 id」这个字符串
/** 每个会话的消息单独一个键：stardust-chat:messages:<会话id> */
const msgKey = (id: string) => `stardust-chat:messages:${id}`;
/** 每个会话「还没发出去的输入框文字」单独一个键，切会话/刷新/误关标签后能找回来 */
const draftKey = (id: string) => `stardust-chat:draft:${id}`;
/** 排障用的事件时间线：整个应用共用一份，只存最近若干条统计摘要（上限由设置页定，无正文、无 key） */
const EVENTS_KEY = 'stardust-chat:events';
/** 生成一个短随机 id：Math.random 转 36 进制后取一小段，够本地使用 */
const newId = () => Math.random().toString(36).slice(2, 10);
/** 用第一条用户消息的前 20 个字当会话标题；内容为空就回退成「新会话」 */
const titleOf = (text: string) => text.trim().slice(0, 20) || '新会话';
/**
 * freshSession(title)：造一个新的会话目录项，统一「新建 / 导入 / 迁移」三处的写法。
 * 抽成顶层函数还有个实际原因：Date.now() 是不纯函数，直接写在组件函数体的
 * 事件处理路径里会被 react-hooks/purity 规则报错（之前 performance.now 也遇到过）。
 */
function freshSession(title = '新会话'): ChatSession {
  return { id: newId(), title, updatedAt: Date.now() };
}

/**
 * makeMetaFetch(onResponse)：包装浏览器原生 fetch，顺手记下这轮响应的头。
 *
 * 【为什么不新增请求】这只是把 useChat 本来就发出去的那个请求接一下，
 * 拿到 Response 后读几个头再原样返回，SDK 收不到任何差别，也不会多一次网络往返。
 * 默认 transport 内部就是调 fetch；我们传自己的版本覆盖它，其余行为一字不改。
 * 查过 SDK 源码，它就是这样调的：fetch(api, { method, headers, body, ... })。
 *
 * 【为什么抽成顶层工厂】transport 用 useMemo([]) 只创建一次，
 * 把副作用（setState）留在事件回调里、不出现在渲染路径上，
 * 既满足 react-hooks/purity，也不会因为依赖变化把 transport 重建、打断流式输出。
 * onResponse 里只用到稳定的 setState setter 和顶层纯函数，闭包不会过期。
 *
 * 一轮响应会同时喂给两处：lastMeta（「发送前一眼」的「上次」）
 * 和 events（事件时间线）。apiPathOf 记下改道 /api/roundtable 的情况，
 * 那条记录没有 X- 头时才能解释得通。
 */
/**
 * formatEventTime(at)：把毫秒时间戳转成本地时间文字，给事件时间线显示。
 * 抽成顶层函数是为了不在 JSX 渲染路径里直接 new Date，
 * 规避 react-hooks/purity（之前 performance.now 也这么处理过）。
 */
const formatEventTime = (at: number) => new Date(at).toLocaleTimeString();

function makeMetaFetch(onResponse: (meta: TimelineEvent) => void) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await globalThis.fetch(input, init);
    onResponse(parseResponseMeta(response, Date.now(), apiPathOf(input)));
    return response;
  };
}

/**
 * 首屏示例问题（v3 产品化第 ① 步）。
 *
 * 【这是什么】
 * 一份写死的「示例问题」清单。用户第一次打开页面、或刚点了「新建会话」时，
 * 消息区会显示 4 个按钮，点一下就把对应文字填进输入框（不直接发送）。
 *
 * 【为什么放在所有函数外面（模块顶层）】
 * 它是一份永远不变的静态配置，不是「状态」—— 不需要 useState，
 * 也没必要每次界面重渲染都重新创建一份。放在 Home() 外面还顺带守住一条
 * 长期约定：以后做多模型圆桌会重构 Home()，顶层常量不会跟着受影响。
 *
 * 【四条分别对应什么】
 * 特意挑了项目里已经真实做出来的四种能力，不是随便凑的例子：
 *   问答   = v0 基础聊天          联网   = v1 的 webSearch / webFetch
 *   知识库 = v2 的本地 RAG        角色   = v0.5 的 preset 预设
 * 这样新用户看一眼就知道这个应用能干什么。
 */
const STARTER_PROMPTS = [
  { label: '问答', text: '用一句话解释什么是 RAG，再说说它和微调的区别' },
  { label: '联网', text: '联网查一下 Next.js 16 的 Cache Components 是什么，并给出依据' },
  { label: '知识库', text: '根据知识库说明这个项目的 API key 约束' },
  { label: '角色', text: '把下面这句润色成正式邮件：明天下午的会我可能晚到十分钟' },
];

/**
 * MAX_INPUT_CHARS（v3 产品化第 ③ 步）：单条消息允许输入的最大字符数。
 *
 * 【为什么需要它】
 * 服务端 app/api/chat/route.ts 有个 MAX_CONTEXT_CHARS = 12000 的「上下文预算」，
 * truncate() 会把装不下的旧消息丢掉。如果用户一次粘贴了超过 12000 字的长文，
 * 连这一条本身都装不下，上下文会被裁成空数组，服务端只能回一句
 * 「没有可发送的用户消息」—— 用户完全看不懂发生了什么。
 * 所以前端提前拦住：定一个比 12000 小的数，留出余量给历史消息、工具说明和回答。
 *
 * 【为什么是「软上限」而不是给输入框加 maxLength 属性】
 * maxLength 会静默截断粘贴进来的内容：用户粘了一篇文章，只看到前半段，
 * 后半段凭空消失，还不知道为什么。这里改用「允许输入 + 实时显示字数 +
 * 超限时禁用发送并说明原因」，信息不丢、原因可见，体验更可控。
 *
 * 现在它只是「没改设置时」的默认值：真正生效的值在 Home() 里用
 * limitOf(settings.limits, 'maxInputChars') 取，登记的默认值同样是 8000。
 */
const MAX_INPUT_CHARS = 8000;

/**
 * presetLabel(id)：把预设 id 翻译成中文名，用来在消息下方标「这条是哪个角色答的」。
 * 找不到就返回空字符串 —— 早期存下来的消息没有 preset 字段，界面上自然不显示。
 * 写成一个纯函数放组件外面，因为它不需要任何状态，每次重新创建反而浪费。
 */
const presetLabel = (id?: string) => PRESETS.find(p => p.id === id)?.label ?? '';
/**
 * toolSummary(stats)：把服务端的工具统计拼成一句短文字。
 * 没有统计、或一次工具都没调时返回空字符串 —— 普通聊天不显示这一行。
 * 写成纯函数放组件外，不需要任何状态，也不会参与重新渲染的计算。
 */
function toolSummary(stats?: ChatMetadata['toolStats']) {
  if (!stats || !stats.toolCalls) return '';
  const parts = [`工具 ${stats.toolCalls}/${stats.budget ?? '—'} 次`];
  // 只有真的读过网页才显示字符数，纯搜索时这行更短
  if (stats.webFetch) parts.push(`读取 ${stats.fetchedChars ?? 0} 字符`);
  // 被预算挡下时明确写出来，避免用户以为「工具 6/6 次」是正常完成
  if (stats.blocked) parts.push(`${stats.blocked} 次因预算未执行`);
  return parts.join(' · ');
}


/**
 * textOf(message)：把一条消息里所有文本片段拼成一个字符串。
 * AI SDK 7.x 的一条消息由多个 part 组成（文本、图片、工具调用……），
 * 聊天场景下我们暂时只关心文本，所以过滤掉其他类型。
 * 渲染 Markdown 时传整段文本比分段渲染更准确（代码块不会被切断）。
 */
const textOf = (message: ChatUIMessage) =>
  message.parts.map(part => (part.type === 'text' ? part.text : '')).join('');

/**
 * questionBefore(messages, index)：找「第 index 条助手消息之前」最近的用户问题。
 *
 * ③ 「按此配置重放」要靠它拿到「同一问题」。为什么倒序找：
 * 一轮问答之间可能夹着工具卡片、圆桌发言块等助手消息，往回遇到的
 * 第一条 role === 'user' 才是这一轮真正的问题。
 * 找不到、或问题超过本次生效的单条字数上限（发不出去）就返回空串，
 * 界面据此禁用重放按钮，不给出点了没反应的死按钮。
 */
/**
 * markRequestStart(ref)：记下一轮请求的开始时刻，供首字延迟计算。
 * 放在组件外的顶层：react-hooks/purity 规则禁止「组件体内直接调用
 * performance.now() 这类不纯函数」，而重放是通过内联箭头传给子组件的，
 * 规则无法像 onSubmit={submit} 那样把它识别成事件处理器。
 * 抽成顶层辅助函数后计时逻辑仍只有一处，语义与 submit / retry 完全一致。
 */
function markRequestStart(ref: { current: number | null }) {
  ref.current = performance.now();
}

function questionBefore(messages: ChatUIMessage[], index: number, maxChars = MAX_INPUT_CHARS): string {
  for (let k = index - 1; k >= 0; k--) {
    if (messages[k].role === 'user') {
      const text = textOf(messages[k]).trim();
      return text.length > maxChars ? '' : text;
    }
  }
  return '';
}

/**
 * errorText(error)：前端侧的最后一层兜底（v3 产品化第 ③ 步）。
 *
 * 【分工】服务端 app/api/chat/route.ts 的 explain() 已经把 401 / 429 /
 * 超时 / 厂商网络错误都翻成了中文，这里原样显示，绝不重复翻译 ——
 * 否则「API key 无效」可能被改写成含糊的「出错了」，反而丢信息。
 *
 * 【前端只管两种服务端管不到的情况】
 *   ① 请求根本发不出去（dev server 没启动 / 断网）：浏览器给的是英文
 *      "Failed to fetch" / "Load failed"，换成人话并给出可操作的检查项。
 *   ② error.message 是空的：流式中断时偶尔会拿到一个没有文案的 Error，
 *      直接显示会是一片空白，补一句兜底提示。
 */
const errorText = (error: Error) => {
  const msg = error?.message?.trim() ?? '';
  // ② 空文案兜底放最前面：没有文字就无从判断是不是网络错误
  if (!msg) return '请求失败，但没有返回具体原因；可以点下方「重试」再试一次。';
  // ① 浏览器原生的网络失败提示，统一成一句能照着做的话
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return '连不上服务器：请确认 npm run dev 仍在运行、网络是否正常。';
  }
  // 其余一律原样：服务端已经翻译好了
  return msg;
};

/**
 * ── 会话导出与累计用量（v3 产品化第 ④ 步）────────────────────────
 *
 * 【为什么这几个函数都放在组件外面】
 * 它们只做「把 messages 变成一段文本 / 一个数字」，不读状态、不碰界面，
 * 是纯函数。放顶层既方便单独理解，也不会往 Home() 里堆与 useChat 耦合的
 * 代码（这是为以后做多模型圆桌留的纪律）。
 */

/** 一个会话的累计用量：输入 / 输出 / 合计 token，以及有账单的轮数 */
type SessionUsage = { input: number; output: number; total: number; rounds: number };

/**
 * sessionUsage(messages)：算「整个会话」一共花了多少 token。
 *
 * 为什么可以直接相加：每条助手消息上的 usage 是「那一轮请求」的账单，
 * 输入 token 包含当时送进去的整段上下文。多轮对话里上下文会重复出现，
 * 但那是真实发生过的多次请求，累加起来就是这轮会话的实际消耗 ——
 * 不是算重了，账单本来就是按次计的。
 *
 * rounds 单独记「有几轮带用量」：老消息或没返回用量的厂商用 ?? 0 跳过，
 * 不让界面显示 NaN；一条都没有时界面改显示「暂无用量记录」。
 */
function sessionUsage(messages: ChatUIMessage[]): SessionUsage {
  const acc: SessionUsage = { input: 0, output: 0, total: 0, rounds: 0 };
  for (const m of messages) {
    if (m.role !== 'assistant') continue;   // 用户消息不产生账单
    const u = m.metadata?.usage;
    if (!u) continue;                        // 老消息 / 厂商没返回，跳过
    acc.input += u.inputTokens ?? 0;
    acc.output += u.outputTokens ?? 0;
    acc.total += u.totalTokens ?? ((u.inputTokens ?? 0) + (u.outputTokens ?? 0));
    acc.rounds += 1;
  }
  return acc;
}

/** sessionTitle(...)：找当前会话标题，用于导出文件名和文档标题；找不到就退回「新会话」 */
const sessionTitle = (sessions: ChatSession[], activeId: string) =>
  sessions.find(s => s.id === activeId)?.title ?? '新会话';

/**
 * roundtableMarkdown(message)：把一条圆桌消息的「发言块」拼成导出用的 Markdown。
 *
 * 【为什么需要它】
 * 圆桌助手消息的 parts 里没有 text 片段，只有 data-roundtable 数据片段。
 * 如果照旧用 textOf() 取正文，导出的 .md 会变成一句「（无文本内容）」，
 * 屏幕上明明看得见讨论，文件里却什么都没有 —— 属于「看得见但导不出」的 bug。
 * 这里复用 components/roundtable.tsx 导出的 extractTurns()，
 * 保证清洗与排序规则和界面完全一致。
 *
 * 【排版】轮次用 ### 小标题，每块发言用加粗的模型名开头，
 * 失败块写中文原因，成功块写原始 Markdown 正文（不渲染、不改写）。
 */
function roundtableMarkdown(message: ChatUIMessage): string {
  const turns = extractTurns(message.parts);
  if (turns.length === 0) return '';
  const lines: string[] = [];
  let currentRound = -1;
  for (const t of turns) {
    // 换轮时插一个小标题；同一轮的多家发言连续排列
    if (t.round !== currentRound) {
      currentRound = t.round;
      // 分工指派用「工序」标题，讨论用「轮次」标题，和界面组件同一套判断
      const heading = t.phase
        ? `${t.phase} · 第 ${t.round} 道工序`
        : t.stage === 'summary' ? '汇总' : `第 ${t.round} 轮`;
      lines.push('', `### ${heading}`, '');
    }
    const badge = t.phase ? ` · ${t.phase}` : t.stage === 'summary' ? ' · 汇总' : '';
    const failed = t.status === 'failed';
    lines.push(`**${t.modelLabel}${badge}**${failed ? '（发言失败）' : ''}`, '');
    // ② 汇总块末尾的「结构化收敛清单」是给程序解析的机器协议，不该出现在
    // 给人读的导出正文里。stripConvergenceBlock 没找到标记时原样返回，
    // 所以其它发言块调用它完全无害；剥掉的内容由 buildMarkdown() 末尾
    // 用 convergenceMarkdown() 重新排版成人能读的矩阵表补上。
    lines.push(
      failed ? (t.error ?? '发言失败') : (stripConvergenceBlock(t.text).trim() || '（无文本内容）'),
      '',
    );
    if (t.usage) lines.push(`> 用量：${t.usage.totalTokens ?? '—'} tokens`, '');
  }
  return lines.join('\n').trim();
}

/**
 * buildMarkdown(title, messages)：把会话拼成一份能直接读的 Markdown 文档。
 * 每条消息用「## 你 / ## 助手」分段，正文用 textOf() 取原文；
 * 助手消息再附上用量、工具统计、引用资料、证据账本（③），
 * 圆桌消息还会补一段「辩论收敛 / 分歧矩阵」（②），方便离线回看「依据是什么」。
 * 刻意不改动正文 —— 导出的是原始 Markdown 源码，不是渲染后的样子；
 * 给机器读的协议原文会先剥掉、再由纯函数排版成人能读的段落。
 */
function buildMarkdown(
  title: string,
  messages: ChatUIMessage[],
  conv: { maxItems?: number; claimChars?: number } = {},
): string {
  const usage = sessionUsage(messages);
  const lines: string[] = [
    `# ${title}`,
    '',
    `> 导出自 StardustChat · ${new Date().toISOString().slice(0, 10)} · 共 ${messages.length} 条消息 · 累计 ${usage.total} tokens`,
    '',
  ];
  for (const m of messages) {
    // 圆桌消息用发言块当正文；普通消息仍用 textOf() 取原始 Markdown。
    const body = m.role === 'assistant' ? (roundtableMarkdown(m) || textOf(m).trim()) : textOf(m).trim();
    lines.push(`## ${m.role === 'user' ? '你' : '助手'}`, '', body || '（无文本内容）', '');
    if (m.role === 'assistant') {
      const u = m.metadata?.usage;
      if (u) lines.push(`> 用量：${u.totalTokens ?? '—'} tokens（输入 ${u.inputTokens ?? '—'} / 输出 ${u.outputTokens ?? '—'}）`, '');
      const ts = toolSummary(m.metadata?.toolStats);
      if (ts) lines.push(`> 工具：${ts}`, '');
      const cs = m.metadata?.citations;
      if (cs?.length) {
        lines.push('> 引用资料：', '');
        cs.forEach((c, i) => lines.push(`> [${i + 1}] ${c.title} · 相关度 ${c.score.toFixed(2)} · 命中 ${c.matched.join(' / ')}`));
        lines.push('');
      }
      // ③ 证据账本：用同一份纯函数生成，和界面折叠卡、服务端记录三处口径一致。
      // parseLedgerEvidence 先清洗（老消息 / 坏数据返回 null），顺便挡住伪造字段。
      // ledgerMarkdown 自带 ### 小标题与校验状态，直接作为一段拼进文档即可。
      const ev = parseLedgerEvidence(m.metadata?.evidence);
      if (ev) lines.push(ledgerMarkdown(ev), '');
      // ② 辩论收敛：汇总发言里的「结构化收敛清单」是给程序读的机器协议，
      // 上面 roundtableMarkdown() 已经用 stripConvergenceBlock 把它从正文剥掉；
      // 这里再用同一份纯逻辑把清单排版成「议题 × 模型」矩阵表 + 共识 /
      // 待确认 / 收敛轨迹，追加到这条消息末尾，导出文件才不会丢掉这部分信息。
      // convergenceFromTurns 对普通聊天、分工指派、老消息、汇总失败都返回 null，
      // 所以只有真的解析出清单的消息才会多这一段，绝不拼一份假矩阵。
      const report = convergenceFromTurns(extractTurns(m.parts), undefined, conv.maxItems, conv.claimChars);
      if (report) lines.push(convergenceMarkdown(report), '');
    }
  }
  return lines.join('\n');
}

/**
 * buildJson(title, messages)：导出结构化 JSON，保留 messages 原样。
 * 和 Markdown 的区别：这里连 parts、metadata 都完整留下，便于以后做
 * 「导入恢复」或拿去分析。messages 原样保留，所以每条助手消息的
 * metadata.evidence（证据账本）也在里面，导入后仍可用 verifyLedger() 校验。
 * JSON.stringify 第三个参数 2 是缩进空格数，让人直接打开文件时也能读。
 */
function buildJson(title: string, messages: ChatUIMessage[]): string {
  return JSON.stringify({
    app: 'StardustChat',
    title,
    exportedAt: new Date().toISOString(),
    usage: sessionUsage(messages),
    messages,
  }, null, 2);
}

/**
 * safeFileName(text)：把会话标题里的文件系统非法字符换成下划线。
 * Windows 不允许 \ / : * ? " < > | 出现在文件名里，不换的话下载会失败。
 * 再截到 40 字，避免标题过长让文件名 unusable；空标题退回 'chat'。
 */
const safeFileName = (text: string) => text.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'chat';

/**
 * downloadText(filename, content, mime)：纯前端下载，不需要服务端接口。
 * 步骤：字符串 → Blob（内存里的文件）→ createObjectURL 生成临时地址 →
 * 造一个隐藏的 <a download> 点一下 → 立刻 revokeObjectURL 释放内存。
 * 全程只用浏览器 API，所以这一步归 v3 产品化、不碰 /api/*。
 */
function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * loadSettings()：通过统一接口层取设置（get ≈ HTTP GET）。
 * 只在副作用 / 事件回调里调用（不出现在渲染期，符合 react-hooks/purity）。
 * 它是**异步**的：现在背后是本机 localStorage，将来接云端可能是真实网络请求，
 * 调用方一律 `await` / `.then()`，写法不用改。
 * 接口层保证 SettingsResult.settings 永远是一份洗过的合法设置，
 * 读不到、格式坏了都给空设置，绝不抛异常、绝不让页面白屏。
 * 当前仍是纯前端动作：不新增任何网络请求，也不会把密钥发到别处。
 */
async function loadSettings(): Promise<UserSettings> {
  const res = await settingsClient.get();
  return res.settings;
}

/**
 * Home()：整个页面组件。Next.js 会把 app/page.tsx 的默认导出渲染成首页 "/"。
 * 下面先声明一堆状态和副作用，最后 return 一段 JSX（长得像 HTML 的界面描述）。
 */
export default function Home() {
  // ── 状态（值一变，界面就重新渲染）──────────────────────
  const [input, setInput] = useState('');                    // 输入框里当前的文字
  const [options, setOptions] = useState<ModelOption[]>([]); // 可用的厂商列表（服务端清单 + 用户自定义厂商）
  // BYOK：设置页存在本机的厂商 / Tavily 配置。初始值给一份干净的空设置，
  // 真正读 localStorage 放在下面的 useEffect 里（浏览器 API 不能出现在渲染期）。
  const [settings, setSettings] = useState<UserSettings>(() => cleanSettings(null));
  /**
   * 本次界面真正生效的一组「限制值」。
   * settings.limits 里只存和默认值不同的项，limitOf 负责补默认值 + 再夹一次范围，
   * 所以下面每一个都是可直接用的数字，且和设置页、服务端看到的是同一套规则。
   * 全部是从 state 算出来的派生值，不新增 useState。
   */
  const lim = settings.limits;
  // 安静模式：从同一份设置里读出来的界面偏好（不是新的 state，所以不会和设置页漂移）。
  // true 时下面那一批「分析卡 / 统计徽章」整块不渲染，界面退回纯聊天；
  // 数据收集、localStorage 写入、请求逻辑一行都不改，关掉就原样回来。
  const quiet = settings.quietMode;
  const maxInputChars = limitOf(lim, 'maxInputChars');
  const maxDraftChars = limitOf(lim, 'maxDraftChars');
  const maxAnchors = limitOf(lim, 'maxAnchors');
  const anchorLabelChars = limitOf(lim, 'anchorLabelChars');
  const maxEvents = limitOf(lim, 'maxEvents');
  const maxPinned = limitOf(lim, 'pinnedMessages');
  const pinnedChars = limitOf(lim, 'pinnedChars');
  const maxModels = limitOf(lim, 'roundtableMaxModels');
  const maxRounds = limitOf(lim, 'roundtableMaxRounds');
  const convergenceItems = limitOf(lim, 'convergenceItems');
  const convergenceClaimChars = limitOf(lim, 'convergenceClaimChars');
  // 自动重试策略：三个数都从同一张注册表取，设置页调过就立刻生效。
  // 故意不建 useMemo 对象，下面的 effect 依赖这三个标量即可，避免对象每次渲染换身份。
  const autoRetryMax = limitOf(lim, 'autoRetryMax');
  const autoRetryDelayMs = limitOf(lim, 'autoRetryDelayMs');
  const autoRetryMaxDelayMs = limitOf(lim, 'autoRetryMaxDelayMs');
  const importLimits = {
    messages: limitOf(lim, 'maxImportMessages'),
    textChars: limitOf(lim, 'maxImportTextChars'),
    parts: limitOf(lim, 'maxImportParts'),
    titleChars: limitOf(lim, 'maxImportTitleChars'),
  };
  const [selected, setSelected] = useState('deepseek');       // 下拉框当前选中的厂商
  const [preset, setPreset] = useState(DEFAULT_PRESET_ID);     // 选中的角色（只影响之后新发的消息）
  // 运行模式：'chat' = 普通聊天，'research' = 深度研究（后端会先查证再回答）。
  // 用字符串字面量类型，写错值 TypeScript 会直接报错，比 boolean 更容易扩展第三种模式。
  // 和 preset 一样是「只影响之后新发的消息」，不改历史，所以不需要存进 localStorage。
  const [mode, setMode] = useState<'chat' | 'research'>('chat');
  // ── L4 多模型协作的「界面配置」状态 ────────────────────────
  // 它们只是用户勾选了什么，不读写 useChat 的 messages / status，
  // 所以不算往 Home() 里堆与单个 useChat 耦合的状态（当初为 L4 定的纪律③）。
  const [roundtableOn, setRoundtableOn] = useState(false);   // 是否开启多模型模式
  const [rtModels, setRtModels] = useState<string[]>([]);      // 勾选参与的模型代号
  // 讨论轮数上限由设置页定（默认 2，和 lib/roundtable.ts 的 MAX_ROUNDS 一致）。
  // 用 number 而不是 1|2 字面量联合，才能把设置页调大的值存进 SessionConfig。
  const [rtRounds, setRtRounds] = useState<number>(1);          // 仅 discuss 用；上限由设置页决定
  // L4-B：编排模式。discuss=圆桌讨论，pipeline=起草/审校/定稿分工指派。
  // 用字面量联合类型，写错模式名编辑器会直接标红。
  const [rtMode, setRtMode] = useState<'discuss' | 'pipeline'>('discuss');

  const [sessions, setSessions] = useState<ChatSession[]>([]); // 左侧会话列表
  const [activeId, setActiveId] = useState('');               // 当前正在看的会话 id
  const [ttft, setTtft] = useState<number | null>(null);     // 首字延迟（毫秒），null = 还没测到
  const [copiedId, setCopiedId] = useState('');                // 刚复制过的那条消息 id，用来把按钮临时变成「已复制」
  // 导入结果的一句话提示（成功 / 失败原因）。这是本功能唯一新增的 state：
  // 文件读完了总得告诉用户成没成，不能只写 console；3 秒后自动清空。
  const [importHint, setImportHint] = useState('');
  // 安静模式快捷开关的失败提示：成功不需要提示（界面自己会变），
  // 失败才说一句中文，并且 3 秒后消失，不常驻占地方。
  const [quietHint, setQuietHint] = useState('');
  // 自动重试的状态提示：「正在自动重试（第 1/1 次…）」或「已自动重试 1 次仍失败」。
  // 单独一个 state，不去改 useChat 的 error 对象，也不动 errorText() 那层兜底翻译。
  const [autoRetryHint, setAutoRetryHint] = useState('');
  // 上一次请求从响应头读回来的统计（限流剩余、RAG 命中、裁剪条数……）。
  // 只在「发送前一眼」和事件时间线里展示，不参与发送逻辑，也不写进请求体。
  // null = 这次打开页面还没发过请求，界面要显示「上次：—」而不是编个 0。
  const [lastMeta, setLastMeta] = useState<RequestMeta | null>(null);
  // 事件时间线：最近若干次请求的响应头摘要，刷新后仍在，供排障时回看。
  // 由 ① 恢复 effect 从 localStorage 读回并清洗；写入由下面的副作用 ③-c 负责。
  const [events, setEvents] = useState<TimelineEvent[]>([]);

  // ── ref（改了不会触发渲染，只用来「记住」某件事）────────
  const restoredRef = useRef(false);              // 标记「历史是否已经恢复过」，防止重复执行
  const fileRef = useRef<HTMLInputElement>(null); // 隐藏的「选择文件」输入框，由侧栏按钮触发
  // 记住「上一次的配置签名」，用来区分「用户真的改了下拉框」和「切会话时回填」。
  // 空串表示还没记基线：第一次只记录、不写回，避免首屏把默认值硬塞进老会话。
  const configSigRef = useRef('');
  const startedAtRef = useRef<number | null>(null); // 记下这一轮点「发送」的时刻，用来算首字延迟
  const listRef = useRef<HTMLDivElement>(null);    // 消息滚动容器，自动滚到底部要用它
  const stickRef = useRef(true);                   // 用户是否「贴着底部」看（往上翻历史时不要强行拉回去）
  // transport 由 useMemo([]) 只创建一次，闭包里拿不到后来变化的 maxEvents。
  // 用一个 ref 把「当前生效的事件上限」递进去，改设置后下一次响应就按新值截断。
  const eventMaxRef = useRef(20);
  // 自动重试的三个 ref：
  //   autoRetryRef  这一轮「已经自动重发过几次」，从 0 开始；发新消息 / 手动重试时清零。
  //                 必须用 ref 而不是 state：改它不应触发重新渲染，也不该让 effect 自己触发自己。
  //   retryTimerRef 延时重发的计时器 id，组件卸载或错误被清掉时要取消，避免「页面都走了还在发请求」。
  //   retryFnRef    指向最新的 retry(false)。effect 依赖数组里放函数会被每次渲染换新身份而反复跑，
  //                 用 ref 存回调是项目里 eventMaxRef 那套同样的办法。
  const autoRetryRef = useRef(0);
  // 用 number 而不是 ReturnType<typeof setTimeout>：浏览器里 window.setTimeout 返回 number，
  // 而 Node 的 @types/node 把它推成 Timeout 对象，两者混用会编译报错。
  const retryTimerRef = useRef<number | null>(null);
  const retryFnRef = useRef<() => void>(() => {});

  // 设置页保存后（或本页读到设置后）把新上限同步给 ref；只写 ref、不 setState。
  useEffect(() => { eventMaxRef.current = maxEvents; }, [maxEvents]);

  /**
   * 副作用 ①：页面一打开，读本机设置 + 去 /api/models 问「哪些厂商能用」，再合并成一份清单。
   * 依赖数组是 []，表示只在组件第一次挂载时跑一次。
   * .then / .catch 里的 setState 在回调中，符合 lint 规则。
   *
   * 【BYOK 的关键】mergeProviderOptions 把设置页里「用户自己加的 / 覆盖的厂商」并进服务端清单，
   * 结果仍然只有 id / label / configured 三个字段，不含密钥。
   * 下拉框、圆桌候选、功能 2 的会话配置白名单都吃这份 options，
   * 所以新加的厂商会自动「同步加入圆桌」，不需要任何额外接口。
   *
   * storage 事件：设置页在另一个标签保存时，本页也重新读一次并合并，
   * 不用手动刷新。只在「设置真的被改动」时触发，不会增加常规请求。
   */
  useEffect(() => {
    // 接口层是异步的：设置要等 get() 回来才能拿去合并厂商清单，
    // 所以把原来 effect 顶层那段整体挪进 .then 回调；行为不变，只是延后一拍。
    // cancelled 是卸载标记：组件已经被销毁时，迟到的结果不要再 setState。
    let cancelled = false;
    void loadSettings().then(local => {
      if (cancelled) return;
      // 和项目里其它恢复类副作用一样，把 setState 包进 queueMicrotask：
      // ESLint 禁止在 effect 同步体里 setState（会造成级联渲染），
      // 放到微任务回调里既符合规则，也仍然是「挂载后立刻」发生。
      queueMicrotask(() => setSettings(local));
      // 合并逻辑只写一遍，首屏和 storage 事件共用，避免两边规则漂移。
      const mergeList = (list: ModelOption[]) =>
        mergeProviderOptions(list, local.providers).filter(m => m.configured);

      fetch('/api/models')
        .then(r => r.json())
        .then((list: ModelOption[]) => {
          const usable = mergeList(list);
          setOptions(usable);
          if (usable.length > 0) setSelected(usable[0].id); // 默认选中第一个
          // 圆桌默认勾选前两家：一打开开关就能用，不用先手动点两下。
          // 不足两家时是空数组，界面会提示「至少需要 2 家」并禁用发送。
          setRtModels(usable.slice(0, 2).map(m => m.id));
        })
        .catch(() => setOptions(mergeList([{ id: 'deepseek', label: 'DeepSeek（默认）', configured: true }])));
    });

    const onStorage = (e: StorageEvent) => {
      // 键名从接口层取，避免页面自己抄一遍 'stardust-chat:settings'
      if (e.key !== settingsStorageKey()) return;
      void loadSettings().then(fresh => {
        setSettings(fresh);
        fetch('/api/models')
          .then(r => r.json())
          .then((list: ModelOption[]) => {
            setOptions(mergeProviderOptions(list, fresh.providers).filter(m => m.configured));
          })
          .catch(() => { /* 接口暂不可用就先保留现有清单 */ });
      });
    };
    window.addEventListener('storage', onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  /**
   * transport：告诉 useChat「把消息发到哪个接口」。
   * useMemo 让它只创建一次；如果每次渲染都 new 一个新的，
   * 会打断正在进行的流式请求。
   *
   * 【L4：同一个 transport 怎么把圆桌请求送到另一个接口】
   * prepareSendMessagesRequest 会在每次发请求前被调用，能在这一刻
   * 改 api、改 body。它从参数 body 里读「本次」的圆桌配置：
   *   带 roundtable → api 改 /api/roundtable，配置摊平进请求体
   *   没带         → 原样走 /api/chat（body 与 SDK 默认结构一致）
   * 所以不需要第二个 useChat、不需要第二个 transport。
   *
   * ⚠️ 配置绝不能从组件闭包里读：transport 用 useMemo([]) 只创建一次，
   * 闭包会锁死第一次渲染的 roundtableOn=false，之后再切开关也没用。
   * 读参数 body 就没有这个问题 —— 每次 sendMessage 传的都是当前值。
   * （这和 submit() 里 mode 必须每次传进 body 是同一个坑。）
   *
   * 另一个容易漏的点：一旦提供了这个函数，SDK 就**不再**自动往 body 里
   * 放 messages / id / trigger / messageId，必须自己补齐，
   * 否则服务端收到空 messages 会回 400。下面 base 就是补齐后的结果。
   *
   * fetch 这一项是本功能加的「响应头旁路」：makeMetaFetch 包一层原生 fetch，
   * 只多读几个白名单头，不新建请求、不改请求体（详见 makeMetaFetch 注释）。
   * 读回来的 lastMeta 供「发送前一眼」显示上一轮的限流剩余与 RAG 命中。
   */
  const transport = useMemo(
    () => new DefaultChatTransport<ChatUIMessage>({
      api: '/api/chat',
      // 一轮响应同时喂两处：lastMeta 给「发送前一眼」，events 追加到排障时间线。
      // 内联写法让 useMemo([]) 的闭包里只出现稳定 setter 与顶层纯函数，
      // 不会因为依赖变化重建 transport、打断正在进行的流式输出。
      fetch: makeMetaFetch(meta => {
        setLastMeta(meta);
        setEvents(prev => appendEvent(prev, meta, eventMaxRef.current));
      }),
      prepareSendMessagesRequest: ({ body, messages, id, trigger, messageId }) => {
        const b = (body ?? {}) as Record<string, unknown>;
        // 还原 SDK 默认会带的四个字段，保证普通聊天路径一字不差
        const base = { ...b, id, messages, trigger, messageId };
        const cfg = b.roundtable;
        if (!cfg || typeof cfg !== 'object') return { body: base };
        // ...cfg 把 { models, rounds, mode } 摊到顶层，正好是 /api/roundtable 期待的字段名；
        // 同时保留 model / preset / mode，服务端只取自己需要的几个。
        return { api: '/api/roundtable', body: { ...base, ...(cfg as object) } };
      },
    }),
    [],
  );

  /**
   * useChat 是聊天的大脑，一次帮我们管好：
   *   messages    当前会话的全部消息
   *   setMessages 手动替换消息（切换/恢复会话时用）
   *   sendMessage 发一条新消息
   *   stop        中断生成
   *   status      当前状态：submitted(已提交) / streaming(流式输出中) / ready(空闲) / error(出错)
   *   error       最近一次错误
   */
    const { messages, setMessages, sendMessage, stop, regenerate, clearError, status, error } =
    useChat<ChatUIMessage>({ transport });

  /** 只要还在提交或输出中，就禁用发送、新建、切换、删除，避免消息写错会话 */
  const busy = status === 'submitted' || status === 'streaming';

  /**
   * tooLong（v3 ③）：输入是否超过软上限。
   * 直接由 input 算出来，不需要 useState —— 派生值永远和输入框一致，
   * 不会出现「状态忘了同步」的 bug。它同时控制字数提示和发送按钮。
   */
  const tooLong = input.length > maxInputChars;

  /**
   * pinCount：当前会话里被标记「钉住」的消息条数。
   * 和 tooLong 一样是由已有状态算出来的派生值，不需要 useState，
   * 所以绝不会出现「标记改了、计数没同步」的 bug。
   * 用途：达到「设置页定的钉住条数」时禁用新增钉住（取消永远可用）。
   */
  const pinCount = messages.filter(m => m.metadata?.pinned).length;

  /**
   * anchors：长对话的目录项，由 messages 直接算出来的派生值。
   * 和 pinCount 一样不需要 useState：消息一变目录自动跟着变，
   * 切会话 / 导入 / 删除后也不会残留上一个会话的目录。
   * 生成规则全部在 lib/session-io.ts 的 buildAnchors 里（纯函数、有单测）。
   */
  const anchors = buildAnchors(messages, maxAnchors, anchorLabelChars);

  /**
   * sessionTotal（v3 ④）：整个会话的累计用量。
   * useMemo 让「消息没变」时复用上次结果；messages 每个字都在变（流式输出），
   * 所以依赖数组写 [messages]。消费它的地方只有侧栏那一小块，
   * 不是新建的全局状态，符合「别往 Home() 堆耦合 useChat 的状态」这条纪律。
   */
  const sessionTotal = useMemo(() => sessionUsage(messages), [messages]);

  /**
   * 运行统计（可观测性）。和 sessionTotal 是两回事：
   *   sessionTotal 只算「当前会话」的消息用量；
   *   metrics 是「本实例、本次启动以来」所有请求的累计，来自 /api/metrics。
   * 只取界面要显示的几个数字，不把整个指标对象搬进前端。
   */
  const [metrics, setMetrics] = useState<MetricsView | null>(null);
  const [metricsError, setMetricsError] = useState(false);

  /**
   * loadMetrics()：拉一次指标。只在首屏和用户点「刷新」时调用，不做轮询 ——
   * 这些数字是累计值，几秒变一次没有意义，别给接口添无谓请求。
   * setState 发生在 await 之后（微任务），符合「不在 useEffect 同步体里 setState」的 lint 规则。
   */
  async function loadMetrics() {
    try {
      const res = await fetch('/api/metrics');
      if (!res.ok) throw new Error('metrics unavailable');
      const data = await res.json() as MetricsView;
      setMetrics(data);
      setMetricsError(false);
    } catch {
      setMetricsError(true);
    }
  }

  // 首屏拉一次。包在 queueMicrotask 里是为了满足 lint 规则
  // 「不在 useEffect 同步体里 setState」（见文件顶部说明）；
  // loadMetrics 不读任何组件状态，所以 [] 依赖不会锁死旧值。
  useEffect(() => {
    queueMicrotask(() => { void loadMetrics(); });
  }, []);

  /**
   * 副作用 ②：挂载时从 localStorage 恢复「会话列表 + 当前会话的消息」。
   *
   * 为什么整段包在 queueMicrotask 里：ESLint 禁止在 useEffect 同步体里 setState，
   * 放进回调就合规了（见文件顶部说明）。
   * 为什么用 restoredRef：这个 effect 可能被执行多次，只恢复一次，
   * 否则用户刚发的新消息会被旧数据覆盖回去。
   *
   * 兼容处理：如果找到了早期版本用的单键 'stardust-chat:messages'，
   * 就把它迁移成一个叫「历史会话」的会话，避免升级后旧对话凭空消失。
   *
   * 草稿恢复也放在这里：读完当前会话的消息，顺手从 draftKey(valid) 读回
   * 上次没发出去的文字。用 cleanDraft 洗一遍，坏数据只当没有草稿。
   */
  // ① 恢复
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    // 恢复阶段发生在 effect 里（依赖数组为空），拿不到组件里那组派生值，
    // 所以就地通过接口层再读一次设置，用同一份 limitOf 取上限，口径与界面一致。
    // .then 本身是异步回调，天然符合 ESLint 的 set-state-in-effect 规则。
    void loadSettings().then(saved => {
      const savedLimits = saved.limits;
      // 事件时间线单独 try：它只是排障记录，坏数据绝不能拖垮会话/消息的恢复。
      // cleanTimeline 会白名单清洗、按时间排序、截最近「设置页定的」条数。
      try {
        setEvents(cleanTimeline(
          JSON.parse(localStorage.getItem(EVENTS_KEY) ?? '[]'),
          limitOf(savedLimits, 'maxEvents'),
        ));
      }
      catch { /* 事件记录坏了就当没有 */ }
      try {
        const list = JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]') as ChatSession[];
        if (list.length > 0) {
          const id = localStorage.getItem(ACTIVE_KEY) ?? '';
          const valid = list.find(s => s.id === id)?.id ?? list[0].id; // id 失效就退回第一个
          setSessions(list);
          setActiveId(valid);
          const raw = localStorage.getItem(msgKey(valid));
          if (raw) setMessages(JSON.parse(raw) as ChatUIMessage[]);
          setInput(cleanDraft(localStorage.getItem(draftKey(valid)), limitOf(savedLimits, 'maxDraftChars')));
          return;
        }
        const legacy = localStorage.getItem('stardust-chat:messages');
        const first = freshSession(legacy ? '历史会话' : '新会话');
        if (legacy) {
          localStorage.setItem(msgKey(first.id), legacy);
          localStorage.removeItem('stardust-chat:messages');
          setMessages(JSON.parse(legacy) as ChatUIMessage[]);
        }
        setSessions([first]);
        setActiveId(first.id);
      } catch {
        // 存储里的 JSON 坏了、或浏览器禁用了 localStorage：当成全新会话，别让页面崩
        const first = freshSession();
        setSessions([first]);
        setActiveId(first.id);
      }
    });
  }, [setMessages]);

  /**
   * 副作用 ③：把当前会话的消息写回 localStorage。
   *
   * 三个守卫条件：
   *   !restoredRef.current → 还没恢复完，别写（否则空数组会把历史清空）
   *   !activeId            → 还没选中会话
   *   status !== 'ready'   → 只在「一轮生成结束」时写一次。
   *                          流式过程中 messages 每个字都变，逐帧写会卡。
   *
   * messages 为空时改成 removeItem：这样「新建会话 / 删除会话」后
   * 旧历史不会残留、刷新也不会又冒出来（这是早期版本的已知遗留，已修）。
   *
   * 注意：本 effect 里只有 localStorage 操作，没有任何 setState —— 这是刻意的，
   * 为了不触发 set-state-in-effect 那条 lint 规则。
   */
  // ② 保存消息
  useEffect(() => {
    if (!restoredRef.current || !activeId || status !== 'ready') return;
    try {
      if (messages.length === 0) localStorage.removeItem(msgKey(activeId));
      else localStorage.setItem(msgKey(activeId), JSON.stringify(messages));
      localStorage.setItem(ACTIVE_KEY, activeId);
    } catch { /* ignore */ }
  }, [messages, status, activeId]);

  /**
   * 副作用 ②-b：把「当前会话输入框里还没发出去的文字」写进 localStorage。
   *
   * 【解决什么痛点】写到一半去切会话、刷新页面、或误关标签，文字就白打了。
   * 现在每敲一个字都存当前会话专属的 draftKey，恢复时按会话读回来。
   *
   * 【为什么按会话分键】draftKey(会话id) 与 msgKey(会话id) 一一对应，
   * A 会话的草稿不会跑到 B 会话里；删会话时顺手删键，不留垃圾。
   *
   * 空字符串用 removeItem 而不是存个空串：既省空间，也让「这个会话没有草稿」
   * 在存储里一目了然。发送成功后的 setInput('') 会自动走到这个分支。
   *
   * 和结构相同的 ② 一样：effect 里只有 localStorage 操作、没有 setState，
   * 避免触发 set-state-in-effect 那条 lint 规则；也不发任何网络请求。
   */
  useEffect(() => {
    if (!restoredRef.current || !activeId) return;
    try {
      if (input) localStorage.setItem(draftKey(activeId), input);
      else localStorage.removeItem(draftKey(activeId));
    } catch { /* ignore */ }
  }, [input, activeId]);

  /**
   * 副作用 ④：会话列表本身也要持久化（标题、新建、删除都靠它）。
   * 同样只写 localStorage、不 setState，理由同上。
   */
  // ③ 会话索引
  useEffect(() => {
    if (!restoredRef.current || sessions.length === 0) return;
    try { localStorage.setItem(INDEX_KEY, JSON.stringify(sessions)); } catch { /* ignore */ }
  }, [sessions]);

  /**
   * 副作用 ③-c：事件时间线写回 localStorage。
   *
   * 和 ③ 会话索引一样只写存储、不 setState，避免 set-state-in-effect 规则。
   * 首屏会出现「先写空数组、随后被 ① 恢复出来的数据写回」的极短中间态，
   * 两者在同一个微任务批次里完成，用户看不到，最终数据一致。
   * 清空按钮走的是「setEvents([]) → 这里写入空数组」，刷新后不会复活旧事件。
   */
  useEffect(() => {
    if (!restoredRef.current) return;
    try { localStorage.setItem(EVENTS_KEY, JSON.stringify(events)); } catch { /* ignore */ }
  }, [events]);

  /**
   * 副作用 ③-b：把「当前这套界面配置」写回当前会话。
   *
   * 【解决什么痛点】配置以前是全局一份：在 A 会话选了腾讯 / 翻译 / 圆桌，
   * 切到 B 会话还是这一套，再切回 A 也回不来了。现在配置跟会话走。
   *
   * 【为什么用签名而不是直接写】
   * 依赖里有一堆 state，任何一次渲染都可能触发；用 JSON.stringify 比内容，
   * 只有值真的变了才写一次 sessions，避免多余的渲染与 localStorage 写入。
   * 第一次只记基线不写：老会话没有 config 字段，不该在首屏被硬塞一份。
   * （/api/models 返回后设置默认厂商/参与模型，会算作一次「值变了」，
   *   于是记录下当时的默认配置 —— 这本来就是该会话真实使用的配置。）
   *
   * setSessions 用函数式更新，且依赖里不含 sessions，所以不会形成循环。
   */
  useEffect(() => {
    if (!restoredRef.current || !activeId) return;
    const cfg: SessionConfig = {
      model: selected, preset, mode, roundtableOn, rtModels, rtRounds, rtMode,
    };
    const sig = JSON.stringify(cfg);
    if (!configSigRef.current) { configSigRef.current = sig; return; }
    if (sig === configSigRef.current) return;
    configSigRef.current = sig;
    setSessions(prev => prev.map(s => s.id === activeId ? { ...s, config: cfg } : s));
  }, [selected, preset, mode, roundtableOn, rtModels, rtRounds, rtMode, activeId]);

  /**
   * 副作用 ⑤：测「首字延迟」——从点发送到第一个字出现过了多久。
   * status 变成 streaming，就说明服务端第一个片段已经到了。
   * 用 performance.now()（高精度计时，单位毫秒）减去发送时刻。
   * setTtft 放进 queueMicrotask 回调，同样是为了满足 lint 规则。
   * ttft !== null 的判断保证一轮只测一次；下一轮 submit 会把它重置为 null。
   */
  // ④ 首字延迟：status 变 streaming 即首个 chunk 到达；setState 放进回调
  useEffect(() => {
    if (status !== 'streaming' || startedAtRef.current === null || ttft !== null) return;
    const ms = Math.round(performance.now() - startedAtRef.current);
    queueMicrotask(() => setTtft(ms));
  }, [status, ttft]);

  /**
   * 副作用 ⑥：消息一变就把滚动条移到底部。
   *
   * 为什么依赖 messages：流式输出时每来一个字 messages 都会变，
   * 它天然就是「有新内容」的信号，不需要额外监听事件。
   *
   * 为什么先看 stickRef：如果用户正往上翻看历史，强行拉到底会让他读不下去。
   * 只有他本来就在底部附近（120px 内）才自动跟随。
   * 本 effect 只改 DOM 的 scrollTop，不 setState，符合 lint 规则。
   */
  useEffect(() => {
    const el = listRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  /**
   * handleScroll()：用户手动滚动时，更新「是否贴着底部」这个标记。
   * scrollHeight = 内容总高度，scrollTop = 已滚动的距离，clientHeight = 可视高度，
   * 三者相减就是「距底部还有多少像素」。改的是 ref，不会触发重新渲染。
   */
  function handleScroll() {
    const el = listRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  /**
   * jumpToAnchor(id)：点目录里的某一轮时，滚到那条消息。
   *
   * 【为什么先把 stickRef 设成 false】副作用 ⑥ 在 messages 变化时会把滚动条
   * 拉回底部；用户正往上翻看历史时点目录，若 stickRef 还是 true，
   * 下一次流式输出就会把他拽回底部，看不成历史。置 false 表示「暂时别跟随」，
   * 之后 handleScroll 会根据用户实际滚到哪儿重新计算，不需要手动恢复。
   *
   * scrollIntoView 是浏览器原生 API：不发请求、不改状态，只动滚动条。
   * block:'start' 让目标贴在可视区顶部；容器上的 scroll-mt-4 留出一点边距。
   */
  function jumpToAnchor(id: string) {
    stickRef.current = false;
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /**
   * submit(e)：点「发送」或按回车时触发。
   * e.preventDefault() 阻止表单默认的整页刷新（否则单页应用会重载）。
   * 守卫：空内容、超过本次生效的单条字数上限、正在生成、还没选中会话，都直接返回。
   *      超长这条是 v3 ③ 加的第二道防线：界面上按钮已禁用，但用户仍可能
   *      按回车提交表单，所以函数里必须再挡一次，且不清空输入（留着让用户删减）。
   * 然后记开始时间、重置上一轮的首字延迟、把消息交给 useChat，清空输入框。
   * body 里要带三个「当前选中的值」：model（厂商）、preset（角色）、mode（模式），
   * 它们会原样进 POST 的请求体；不传服务端就收不到。
   * L4 圆桌开启时再多带一个 roundtable 配置对象，
   * transport 看到它就改道 /api/roundtable（见上面 transport 的说明）。
   * 最后更新会话标题：只有还叫「新会话」时才用第一句话覆盖，之后不再改。
   */
  function submit(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = input.trim();
    if (!text || tooLong || busy || !activeId) return;
    // 圆桌开关打开但不足 2 家时，界面已禁用发送，这里再挡一次（回车提交绕不过去）
    if (roundtableOn && rtModels.length < 2) return;
    clearError();   // 清掉上一轮残留的错误，否则旧提示会一直挂在界面上
    // 用户发了新的一轮，自动重试次数从头算；顺手取消上一轮还没执行的延时重发，
    // 否则「上次失败的自动重试」会在新回答进行到一半时突然插进来再发一条。
    autoRetryRef.current = 0;
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    startedAtRef.current = performance.now();
    setTtft(null);
    // body 里的字段会原样进 POST /api/chat 的请求体。
    // model / preset / mode 都必须在每次 sendMessage 时传 ——
    // 它们不属于 transport 的固定配置，不传服务端就收不到。
    // ⚠️ 不能把 mode 写进上面的 transport：它用 useMemo([]) 只创建一次，
    // 闭包会锁死第一次渲染的 'chat'，之后切换下拉发出去的还是旧值。
    // 圆桌配置只在「开关打开且至少 2 家」时才带：
    // transport 的 prepareSendMessagesRequest 看到 body.roundtable 就改道 /api/roundtable。
    // 不把它写进 transport 的构造参数，是为了避开 useMemo([]) 的闭包陷阱。
    const rtBody = roundtableOn && rtModels.length >= 2
      ? { roundtable: { models: rtModels, rounds: rtRounds, mode: rtMode } }
      : {};
    // byok 随 body 一起走：transport 的 prepareSendMessagesRequest 会把 body 原样带上
    // （普通聊天）或摊平后带上（圆桌改道），服务端再按同一份纯函数清洗。
    void sendMessage({ text }, { body: {
      model: selected, preset, mode,
      byok: byokForRequest(settings, byokIds()),
      ...rtBody,
    } });

    setInput('');
    setSessions(prev => prev.map(s => s.id === activeId
      ? { ...s, title: s.title === '新会话' ? titleOf(text) : s.title, updatedAt: Date.now() }
      : s));
  }
  /**
   * byokIds()：本次请求「可能用到」的厂商代号，用来生成最小 BYOK 请求体。
   * 普通聊天 = 选中的这家 + 清单前 3 家（服务端降级最多试 3 家，见 lib/fallback.ts）；
   * 圆桌     = 选中的这家 + 参与讨论的几家。
   * 只是从已有状态算出来的派生值，不需要 useState；Set 去重避免同一家带两遍。
   * 目的是「只带用得到的 key」，不把设置页里所有密钥一股脑发到服务端。
   */
  function byokIds(): string[] {
    const ids = roundtableOn && rtModels.length >= MIN_MODELS
      ? [selected, ...rtModels]
      : [selected, ...options.slice(0, limitOf(lim, 'fallbackTries')).map(o => o.id)];
    return [...new Set(ids)];
  }

  /**
   * retry(fromAuto)：重新发上一轮。
   * regenerate() 会丢掉最后一条助手消息（如果失败时压根没生成出助手消息，
   * 就保留最后一条用户消息），带当前选中的厂商 / 角色 / 模式重新请求一次。
   * 必须传 { body: { model, preset, mode } } —— 不传 model 的话服务端收到的是
   * undefined，会被 resolveModel 判成「未知厂商」。
   *
   * 【fromAuto 是干什么的】
   * false（默认）= 用户点红色卡片里的「重试」按钮，属于「新的一轮」，
   *   所以把 autoRetryRef 清零、并取消还没执行的自动重发计时器。
   * true = 下面的自动重试 effect 调的，此时**不能清零**，否则次数永远用不尽、
   *   429 会被无限重发。两种入口共用同一段重发代码，避免规则漂移。
   * 注意 JSX 里要写 onClick={() => retry()}，不能直接 onClick={retry}：
   * 后者会把鼠标事件当成 fromAuto 传进来（真值），被误判成自动重试。
   */
  function retry(fromAuto = false) {
    if (busy) return;
    if (!fromAuto) {
      autoRetryRef.current = 0;
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    }
    clearError();
    startedAtRef.current = performance.now();
    setTtft(null);
    // ⚠️ 这里最容易漏：regenerate 是「重发上一轮」。
    // 只传 model 不传 preset，用户选了「翻译」重试出来的却是通用助手；
    // 只传 model 不传 mode，用户选了「深度研究」重试却退回普通聊天。
    // sendMessage 和 regenerate 两个调用点必须同时改，
    // 否则会出现「同样的消息，重试前后风格 / 查证流程不一样」。
    // 圆桌消息重试时也要带配置，否则 regenerate 会退回普通聊天接口，
    // 变成「同样的消息，重试后却只有一家回答」。和 submit() 保持同一份写法。
    const rtBody = roundtableOn && rtModels.length >= 2
      ? { roundtable: { models: rtModels, rounds: rtRounds, mode: rtMode } }
      : {};
    // 和 submit() 完全同一份写法：重发也必须带 byok，
    // 否则「同一条消息，重试后变成没配 key 的厂商」这种错位就会出现。
    void regenerate({ body: {
      model: selected, preset, mode,
      byok: byokForRequest(settings, byokIds()),
      ...rtBody,
    } });
  }

  /**
   * 副作用：把「最新版的 retry(false)」存进 ref。
   * 不写依赖数组 = 每次渲染后都同步一次；只写 ref、不 setState，不会引起额外渲染。
   * 目的和 eventMaxRef 一样：让下面那个依赖数组很干净的 effect
   * 始终调到最新的 selected / preset / settings，而不用把整个 retry 函数列进依赖。
   */
  useEffect(() => {
    retryFnRef.current = () => retry(false);
  });

  /**
   * 副作用：流已经开始后出错时，按设置自动重发整条流。
   *
   * 【为什么补这个】lib/fallback.ts 只能处理「开始流之前」的错误；
   * SSE 200 发出去之后服务端不能改状态码，只能在 onError 里给一句中文。
   * 以前要用户自己点「重试」，现在瞬时故障（429 / 超时 / 网络断开）
   * 由前端延时后 regenerate() 自动重发，补上 README 里那条「尚未实现」。
   *
   * 【三道防线，绝不无限重试】
   *   ① isRetryableError() 只放行瞬时错误，key 没配 / JSON 非法 / 未知厂商一律不重试；
   *   ② canAutoRetry() 用设置页的 autoRetryMax 卡次数（默认 1，可设 0 关闭）；
   *   ③ 延时由 retryDelayMs() 指数退避、autoRetryMaxDelayMs 封顶。
   * 用户主动点「停止」时 AI SDK 不设置 error，所以不会误触发（v0 已实测）。
   *
   * 【为什么先占名额再排队】autoRetryRef.current 在调度计时器之前就 +1，
   * 这样即使 error 对象因别的原因又变了一次、effect 重跑，也不会重复排队。
   * cleanup 里清计时器：错误被清掉 / 组件卸载时，不要留下一个迟到的请求。
   */
  useEffect(() => {
    // error 为空（成功、手动清错、切会话）：只清提示，不做别的事。
    // setState 包进 queueMicrotask 是项目统一的 lint 写法（不在 effect 同步体里 setState）。
    if (!error) {
      queueMicrotask(() => setAutoRetryHint(''));
      return;
    }
    const policy: RetryPolicy = {
      max: autoRetryMax,
      delayMs: autoRetryDelayMs,
      maxDelayMs: autoRetryMaxDelayMs,
    };
    const message = errorText(error);
    const retryable = isRetryableError(message);
    if (!retryable || !canAutoRetry(autoRetryRef.current, policy)) {
      // 只有「本来可重试、但次数用尽」才提示一句，别在配置错误旁边说已重试。
      queueMicrotask(() => setAutoRetryHint(
        retryable && policy.max > 0 ? retryExhaustedHint(policy) : '',
      ));
      return;
    }
    const next = autoRetryRef.current + 1;
    autoRetryRef.current = next;
    queueMicrotask(() => setAutoRetryHint(retryHint(next, policy)));
    const timer = window.setTimeout(() => {
      retryTimerRef.current = null;
      retryFnRef.current();   // clearError + regenerate，会再触发本 effect 重新判断
    }, retryDelayMs(next - 1, policy));
    retryTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (retryTimerRef.current === timer) retryTimerRef.current = null;
    };
  }, [error, autoRetryMax, autoRetryDelayMs, autoRetryMaxDelayMs]);

  /**
   * copyMessage(message)：把一条助手消息的纯文本复制到剪贴板。
   *
   * 复制的是「Markdown 原文」而不是屏幕上的样子：
   * textOf() 只是把 parts 里的 text 拼起来，所以 # 标题、``` 代码块这些符号都在。
   * 这样粘到笔记软件或 GitHub 里还能保留结构，比复制一堆纯字更有用。
   *
   * navigator.clipboard 只在「安全上下文」可用（https 或 localhost）。
   * 如果用户是用 http://192.168.x.x 这种地址打开的，会走进 catch，
   * 这时不弹窗打扰，只在控制台留一条，按钮文字保持原样。
   */
  async function copyMessage(message: ChatUIMessage) {
    try {
      await navigator.clipboard.writeText(textOf(message));
      setCopiedId(message.id);
      // 1.5 秒后恢复成「复制全文」，给用户一个「点到了」的反馈
      setTimeout(() => setCopiedId(''), 1500);
    } catch {
      console.warn('复制失败：当前页面不在安全上下文，浏览器不允许访问剪贴板。');
    }
  }

  /**
   * toggleQuiet()：聊天页右上角的「安静模式」快捷开关。
   *
   * 【为什么走设置接口层】安静模式和厂商 / 密钥 / 限制一样属于「设置」，
   * 存同一份 UserSettings。若在这里另开一个 localStorage 布尔值，
   * 就会重新出现「读写散落各处、将来接云端要翻好几处」的老问题，
   * 也和刚做的「仿接口形式」相冲突。所以一律 settingsClient.put() 写回，
   * /settings 页读的是同一份，两边永远一致，将来启用云端实现也自动跟着走。
   *
   * 【只改一个字段】用展开写法保留其余设置，put 内部会再 cleanSettings 洗一遍；
   * 失败给中文提示且**不改界面状态**，避免「看着切换了其实没存下」的错觉。
   */
  async function toggleQuiet() {
    const res = await settingsClient.put({ ...settings, quietMode: !settings.quietMode });
    if (!res.ok) {
      setQuietHint(res.error || '切换安静模式失败，请到设置页重试。');
      window.setTimeout(() => setQuietHint(''), 3000);
      return;
    }
    setQuietHint('');
    setSettings(res.settings);   // 用接口层返回的「真正存下」的那份
  }

  /**
   * togglePin(message)：点消息上方的「钉住 / 取消钉住」时触发。
   *
   * 【为什么改 metadata 而不是另开一个 state 数组】
   * 标记挂在消息自己身上，就会随 useChat 的 messages 一起：
   *   ① 被现有「保存消息」副作用写进 localStorage（刷新不丢、切会话跟随）；
   *   ② 被 DefaultChatTransport 原样发给服务端（不用新增请求体字段）。
   * 若单独维护一个 pinnedIds 数组，这两件事都得自己再做一遍。
   *
   * setMessages 用函数式更新（prev => ...），避免拿到过期的 messages。
   * metadata 用展开写法保留 usage / model / citations 等已有字段，
   * 否则一点钉住就把这条回答的用量和引用资料抹掉了。
   */
  function togglePin(message: ChatUIMessage) {
    if (busy) return;
    setMessages(prev => prev.map(m => m.id === message.id
      ? { ...m, metadata: { ...m.metadata, pinned: !m.metadata?.pinned } }
      : m));
  }

  /**
   * replayEvidence(raw, index)：点证据卡里的「按此配置重放」时触发。
   *
   * 【复现到底复现了什么】
   * 把账本里的模型 / 角色 / 模式填回界面，再拿 questionBefore() 找到的原问题
   * 在**当前会话末尾**重新发一次（不是覆盖旧回答）。新回答会带自己的账本。
   * 因为多出上一轮问答、发送上下文变长，两次 replayKey 通常不同 ——
   * replayKey 是「链路指纹」而非「问题指纹」，这正是它如实可信的地方。
   *
   * 【为什么不靠 setState 的结果去发消息】
   * React 的 setState 是异步的，紧接着调 sendMessage 读到的还是旧配置。
   * 所以这里显式把 { model, preset, mode } 传进 body（与 submit() 同一个坑），
   * 上面的几个 setXxx 只是为了让下拉框同步显示「配置已被还原」。
   *
   * 【两个刻意的小差异】
   *   ① preset 为空串表示「通用助手」，下拉框没有这个选项，
   *      界面回退显示 DEFAULT_PRESET_ID，但 body 仍发空串（与账本一致）。
   *   ② 厂商若已下线 / 未配 key，界面保持当前选择，body 照发账本里的 id，
   *      服务端按降级链处理，并把「实际用的那家」写进新账本 —— 如实反映，
   *      而不是悄悄改成别家假装复现成功。
   * 另外关掉圆桌开关：圆桌消息本来就没有账本，重放必须走 /api/chat。
   * transport 只看 body 里有没有 roundtable，本次不带，就不会改道。
   */
  function replayEvidence(raw: unknown, index: number) {
    if (busy) return;
    // 先清洗：坏数据 / 老消息直接不动作，和界面显示用的是同一个解析器
    const entry = parseLedgerEvidence(raw);
    if (!entry) return;
    const question = questionBefore(messages, index, maxInputChars);
    if (!question) return;
    const cfg = replayConfigOf(entry);
    const nextMode = cfg.mode === 'research' ? 'research' : 'chat';

    if (options.some(o => o.id === cfg.model && o.configured)) setSelected(cfg.model);
    setPreset(cfg.preset || DEFAULT_PRESET_ID);
    setMode(nextMode);
    setRoundtableOn(false);
    clearError();
    markRequestStart(startedAtRef);
    setTtft(null);
    void sendMessage({ text: question }, {
      body: { model: cfg.model, preset: cfg.preset, mode: nextMode },
    });
  }

  /**
   * exportSession(format)：点侧栏「导出 .md / .json」时触发（v3 产品化第 ④ 步）。
   *
   * 只做三件事：拼文件名 → 生成内容 → 交给 downloadText() 下载。
   * 内容来自 useChat 手上的 messages（当前会话），标题从 sessions 里按 activeId 找，
   * 全部是已有状态，没有为导出新增任何 state —— 这也是它归 v3 而不动服务端的原因。
   *
   * 文件名形如 stardust-会话标题-2026-12-09.md：
   *   带日期是为了同一会话多次导出不会互相覆盖；标题经 safeFileName() 清洗过非法字符。
   * 正文生成交给顶层的 buildMarkdown() / buildJson() 纯函数，这里不重复实现。
   */
  function exportSession(format: 'md' | 'json') {
    const title = sessionTitle(sessions, activeId);
    const day = new Date().toISOString().slice(0, 10);   // 取 YYYY-MM-DD，运行时生成
    const base = `stardust-${safeFileName(title)}-${day}`;
    if (format === 'md') {
      downloadText(`${base}.md`, buildMarkdown(title, messages, {
        maxItems: convergenceItems, claimChars: convergenceClaimChars,
      }), 'text/markdown;charset=utf-8');
    } else {
      downloadText(`${base}.json`, buildJson(title, messages), 'application/json;charset=utf-8');
    }
  }

  /**
   * importSession(file)：点侧栏「导入 .json」并选好文件后触发。
   *
   * 【为什么是「导出 .json」的对称操作】
   * buildJson() 把 { title, messages } 原样写进文件；这里读回来，
   * 用 parseSessionImport() 白名单清洗后新建一个会话，绝不覆盖现有会话。
   * 清洗放在纯函数里：文件内容不可信（可能被手改、也可能是别的应用导出的），
   * 直接塞给 setMessages 轻则白屏、重则把奇怪结构发回服务端。
   *
   * 【三点和已有会话逻辑保持一致】
   *   ① 用 newId() 生成新 id，插到列表最前面（与 createSession 相同）；
   *   ② 消息既 setMessages 也写进 msgKey，刷新后不会丢（副作用 ② 也会再写一次）；
   *   ③ 生成中禁用，避免正在流出的字被导入的消息覆盖。
   *
   * 文件读取失败 / 格式不对时给一句中文提示，不弹窗打断；输入框的 value
   * 每次都清空，这样连选同一个文件也能再次触发 onChange。
   * setInput('') 同时让这个新导入的会话从空草稿开始（②-b 会清掉对应键）。
   */
  async function importSession(file: File) {
    if (busy) return;
    try {
      const parsed = parseSessionImport(await file.text(), importLimits);
      if (!parsed) {
        setImportHint('导入失败：不是有效的 StardustChat 会话 .json');
        return;
      }
      const fresh = freshSession(parsed.title);
      setSessions(prev => [fresh, ...prev]);
      setActiveId(fresh.id);
      setMessages(parsed.messages as ChatUIMessage[]);
      setInput('');
      clearError();
      try {
        localStorage.setItem(msgKey(fresh.id), JSON.stringify(parsed.messages));
        localStorage.setItem(ACTIVE_KEY, fresh.id);
      } catch { /* ignore */ }
      setImportHint(`已导入 ${parsed.messages.length} 条消息`);
    } catch {
      setImportHint('导入失败：文件读取出错');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
      setTimeout(() => setImportHint(''), 3000);
    }
  }

  /**
   * switchTo(id)：点左侧某个会话时切换过去。
   * 先记新的 activeId，再从 localStorage 读出那个会话的消息并整批替换。
   * busy 时禁止切换：否则正在流出的字可能写进另一个会话的键里。
   * 读不到或数据坏了就当成空会话，保证不会崩。
   *
   * clearError()：error 是 useChat 的全局状态，不会随会话切换自动清空。
   * 不主动清的话，切到一个正常的会话里还会挂着上一个会话的错误提示，
   * 看起来像「这个会话也坏了」。
   *
   * 草稿随会话走：和配置回填同一批处理里 setInput(目标会话草稿)。
   * setActiveId 与 setInput 一起更新，上面的 ②-b 看到的就是「新会话 + 新草稿」，
   * 不会把上一个会话的文字误写进新会话的键里。
   */
  function switchTo(id: string) {
    if (id === activeId || busy) return;
    clearError();
    setActiveId(id);
    // 配置随会话走：先清洗这个会话存过的 config，通过才整套回填。
    // allowed 用 /api/models 的清单，某家 key 删了之后旧配置会整体作废，
    // 界面保持当前配置（老会话 / 导入会话没有 config 时正是这个分支）。
    // 同时把签名同步成回填后的值，避免上面的 ③-b 把它误判成「用户改了配置」。
    const target = sessions.find(s => s.id === id);
    const cfg = cleanSessionConfig(target?.config, options.map(o => o.id), maxRounds, maxModels);
    if (cfg) {
      setSelected(cfg.model);
      setPreset(cfg.preset);
      setMode(cfg.mode);
      setRoundtableOn(cfg.roundtableOn);
      setRtModels(cfg.rtModels);
      setRtRounds(cfg.rtRounds);
      setRtMode(cfg.rtMode);
      configSigRef.current = JSON.stringify(cfg);
    }
    try {
      const raw = localStorage.getItem(msgKey(id));
      setMessages(raw ? (JSON.parse(raw) as ChatUIMessage[]) : []);
      setInput(cleanDraft(localStorage.getItem(draftKey(id)), maxDraftChars));
      localStorage.setItem(ACTIVE_KEY, id);
    } catch { setMessages([]); setInput(''); }
  }

  /**
   * createSession()：新建一个空会话，插到列表最前面，并切换过去。
   * 用 setMessages([]) 清空当前显示的消息；副作用 ③ 会顺带把旧键删掉，
   * 所以刷新后不会「复活」旧对话。
   *
   * setSessions(prev => [fresh, ...prev]) 用的是「函数式更新」：
   * 它拿到的是 React 手上最新的列表，而不是本次渲染时闭包里的旧 sessions。
   * 如果写成 [fresh, ...sessions]，极快连点两次「新建」时，
   * 第二次会基于旧列表覆盖第一次的结果，凭空丢掉一个会话。
   *
   * setInput('')：新会话从空输入框开始，草稿不跟着上一个会话串过来；
   * 和 setActiveId 同一批处理，②-b 会顺手把新会话那个不存在的草稿键清掉。
   */
  function createSession() {
    if (busy) return;
    clearError();
    const fresh = freshSession();
    setSessions(prev => [fresh, ...prev]);
    setActiveId(fresh.id);
    setMessages([]);
    setInput('');
    try { localStorage.setItem(ACTIVE_KEY, fresh.id); } catch { /* ignore */ }
  }

  /**
   * removeSession(id)：删除一个会话。
   * 先删掉它单独存的消息键和草稿键，再从目录里移除（草稿键不删会变成存储垃圾）。
   * 如果删光了，就直接补一个全新的空会话（列表不能是空的）。
   * 如果删的正是当前会话，就自动切到剩下的第一个。
   * 同样先 clearError()：删掉的如果是出过错的那个会话，
   * 错误提示不该留在一个已经不存在的会话上。
   */
  function removeSession(id: string) {
    if (busy) return;
    clearError();
    try {
      localStorage.removeItem(msgKey(id));
      localStorage.removeItem(draftKey(id));
    } catch { /* ignore */ }
    const next = sessions.filter(s => s.id !== id);
    if (next.length === 0) {
      const fresh = freshSession();
      setSessions([fresh]);
      setActiveId(fresh.id);
      setMessages([]);
      setInput('');
      try { localStorage.setItem(ACTIVE_KEY, fresh.id); } catch { /* ignore */ }
      return;
    }
    setSessions(next);
    if (id === activeId) switchTo(next[0].id);
  }

  /**
   * ── 下面是界面（JSX）：窄屏上下排列，宽屏左右两栏 ────────────
   *
   * <main>   最外层。flex-col 让窄屏（手机）把侧栏放在顶部、聊天区在下面；
   *          lg:flex-row 让宽屏恢复左右两栏。h-dvh 是「动态视口高度」，
   *          比 h-screen 更准：手机地址栏收起时不会多出一截空白。
   * <aside>  窄屏占满宽度，且整体限高 45vh、超出可滚动，
   *          避免会话一多就把聊天区挤没；宽屏恢复 w-48 固定侧栏。
   *          内容：「＋ 新建会话」→ 会话列表 → 角色 / 模型 / 模式三个下拉
   *          → L4 多模型协作配置（开关 + 编排模式 + 多选 + 轮数）→ 会话统计与导出
   *          → 运行统计（本实例累计指标，来自 /api/metrics）。
   * <section> 占剩余宽度与高度；min-h-0 是关键 —— 没有它，里面消息区的
   *           overflow-y-auto 在 flex 容器里不会生效，长对话会把整页撑长。
   *
   * 无障碍（a11y）标注（v3 第 ② 步）：
   *   role="log" + aria-live="polite"  消息区：新回答到来时读屏软件会播报，
   *                                   polite 表示不打断用户正在做的事
   *   role="alert"                    错误提示：出错时立即播报
   *   aria-label                      输入框、删除会话按钮：给控件取一个名字
   *   <html lang="zh-CN">             见 layout.tsx：告诉读屏这是简体中文
   *
   * className 里那些短词是 Tailwind CSS 的样式类，例如：
   *   flex = 弹性布局、gap-4 = 间距、rounded = 圆角、
   *   text-sm = 小字号、dark:bg-zinc-800 = 深色模式下的背景色、
   *   disabled:opacity-40 = 禁用时变半透明、overflow-y-auto = 内容多了可滚动。
   *
   * 消息渲染的三个关键点：
   *   - 文本要遍历 message.parts，只显示 type === 'text' 的片段（7.x 没有 message.content）
   *   - 助手消息若带 metadata.usage，就在气泡下方显示输入/输出/合计 token；
   *     厂商没返回时显示「—」，不会出现 undefined
   *   - L4 圆桌消息没有 text 片段、只有 data-roundtable 片段，
   *     改由 components/roundtable.tsx 按轮次分组展示（导出也走同一份提取逻辑）
   * 生成中（busy）把「发送」按钮换成「停止」，点击 stop() 会连带取消服务端请求
   * （因为两个接口里都传了 abortSignal: req.signal）。
   */
  return (
    <main className="mx-auto flex h-dvh max-w-5xl flex-col gap-4 p-4 sm:p-6 lg:flex-row">
      <aside className="flex max-h-[45vh] w-full shrink-0 flex-col gap-2 overflow-y-auto lg:max-h-none lg:w-48 lg:overflow-visible">
        <button type="button" onClick={createSession} disabled={busy}
          className="rounded border px-3 py-2 text-sm disabled:opacity-40">＋ 新建会话</button>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {sessions.map(s => (
            <div key={s.id}
              className={`flex items-center gap-1 rounded border px-2 py-1 text-sm ${s.id === activeId ? 'bg-zinc-200 dark:bg-zinc-700' : ''}`}>
              <button type="button" onClick={() => switchTo(s.id)} disabled={busy}
                className="flex-1 truncate text-left disabled:opacity-40" title={s.title}>{s.title}</button>
              <button type="button" onClick={() => removeSession(s.id)} disabled={busy}
                className="text-zinc-400 hover:text-red-600 disabled:opacity-40" aria-label="删除会话">×</button>
            </div>
          ))}
        </div>
          {/* 角色：决定「用哪种身份回答」，只影响之后新发的消息 */}
        <div className="flex flex-col gap-1">
          <label htmlFor="preset-select" className="text-xs text-zinc-500">角色</label>
          <select id="preset-select" value={preset} onChange={e => setPreset(e.target.value)}
            className="rounded border px-2 py-1 text-sm">
            {PRESETS.map(p => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </div>

        {/* 模型：决定「用哪家厂商答」 */}
        <div className="flex flex-col gap-1">
          <label htmlFor="model-select" className="text-xs text-zinc-500">模型</label>
          <select id="model-select" value={selected} onChange={e => setSelected(e.target.value)}
            className="rounded border px-2 py-1 text-sm">
            {options.length === 0 && <option value={selected}>加载中…</option>}
            {options.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div>
        {/* 模式：决定「这一轮要不要先查证再回答」。
            普通聊天 = 直接答；深度研究 = 后端叠加查证指令，并放宽超时与工具预算。
            选中的值由 submit() / retry() 放进请求体的 mode 字段发给 /api/chat。 */}
        <div className="flex flex-col gap-1">
          <label htmlFor="mode-select" className="text-xs text-zinc-500">模式</label>
          <select id="mode-select" value={mode}
            onChange={e => setMode(e.target.value as 'chat' | 'research')}
            className="rounded border px-2 py-1 text-sm">
            <option value="chat">普通聊天</option>
            <option value="research">深度研究</option>
          </select>
        </div>

        {/* ── L4 多模型协作配置 ────────────────────────────────
            开关 + 编排模式 + 模型多选 + 轮数（仅讨论模式），
            属于「这一轮怎么生成」的设置，所以放在模式下面、会话统计上面。
            生成中全部禁用：中途改勾选会让正在跑的那场协作和界面不一致。 */}
        <div className="mt-1 flex flex-col gap-1 border-t pt-2 text-xs">
          <label className="flex items-start gap-2">
            {/* 用原生 checkbox：a11y 上自带可聚焦、可用空格切换，比自绘按钮省事 */}
            <input type="checkbox" checked={roundtableOn} disabled={busy}
              onChange={e => setRoundtableOn(e.target.checked)} className="mt-0.5" />
            <span>多模型协作（圆桌讨论 / 分工指派）</span>
          </label>

          {roundtableOn && (
            <div className="mt-1 flex flex-col gap-1">
              {/* L4-B 编排模式：两种模式共用下面同一批模型勾选，
                  只是把 mode 一起摊进请求体，由后端换一份发言计划。 */}
              <div className="flex items-center gap-2">
                <label htmlFor="rt-mode" className="text-zinc-500">编排</label>
                <select id="rt-mode" value={rtMode} disabled={busy}
                  onChange={e => setRtMode(e.target.value as 'discuss' | 'pipeline')}
                  className="rounded border px-2 py-1 text-xs">
                  <option value="discuss">圆桌讨论（轮流发言 + 汇总）</option>
                  <option value="pipeline">分工指派（起草 → 审校 → 定稿）</option>
                </select>
              </div>

              <div className="text-zinc-500">
                参与模型（至少 {MIN_MODELS} 家，最多 {maxModels} 家）
              </div>
              {/* 选项直接来自 /api/models 返回的 options：只有配好 key 的才出现，
                  和后端 parseRoundtable 的白名单用的是同一批数据。 */}
              <div className="flex flex-col gap-1">
                {options.map(m => (
                  <label key={m.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={rtModels.includes(m.id)}
                      onChange={e => setRtModels(prev => {
                        if (e.target.checked) {
                          // 到上限就不再加：界面上未勾选的自然保持灰着，
                          // 后端 parseRoundtable 也有同样的数量校验，两道防线。
                          if (prev.length >= maxModels) return prev;
                          return [...prev, m.id];
                        }
                        return prev.filter(id => id !== m.id);
                      })}
                    />
                    <span>{m.label}</span>
                  </label>
                ))}
              </div>

              {/* 轮数只有讨论模式用得上；分工指派是固定三道工序，没有轮数概念。 */}
              {rtMode === 'discuss' && (
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-zinc-500">轮数</span>
                  <select value={rtRounds} disabled={busy}
                    onChange={e => setRtRounds(
                      Math.min(maxRounds, Math.max(1, Number(e.target.value) || 1)),
                    )}
                    className="rounded border px-2 py-1 text-xs">
                    {/* 选项按设置页定的上限生成，后端 parseRoundtable 用同一份上限校验 */}
                    {Array.from({ length: maxRounds }, (_, i) => i + 1).map(n => (
                      <option key={n} value={n}>{n} 轮{n === 1 ? '' : '（交叉回应）'}</option>
                    ))}
                  </select>
                </div>
              )}

              {/* 不足 2 家时给出明确原因，同时 submit() 里也有一道守卫 */}
              {rtModels.length < MIN_MODELS && (
                <div className="text-red-600 dark:text-red-400">
                  至少选择 {MIN_MODELS} 家模型才能开始协作
                </div>
              )}
              <div className="text-zinc-400 opacity-80">
                {rtMode === 'pipeline'
                  ? '起草 / 审校 / 定稿分给不同模型，后一阶段看得到前一阶段产出'
                  : '圆桌不联网、不调用工具；按发言次数计费'}
              </div>
            </div>
          )}
        </div>

        {/* 本会话统计与导出（v3 产品化第 ④ 步）。
            放在侧栏底部而不是消息操作栏：它描述的是「整个会话」，
            不是某一条消息。border-t 只是一条视觉分隔线。 */}
        <div className="mt-1 flex flex-col gap-1 border-t pt-2 text-xs">
          {/* 安静模式收起「累计统计」这一小段，但下面的导出 / 导入按钮照常保留：
              它们是功能入口不是分析卡，界面退回纯聊天也不能把备份能力藏掉。 */}
          {!quiet && (
            <>
              <div className="text-zinc-500">本会话累计</div>
              {/* 一轮有账单都没记到（新会话 / 老消息 / 厂商不返回用量）时，
                  显示一句说明而不是刺眼的 0，比留一片空白清楚。 */}
              {sessionTotal.rounds > 0 ? (
                <div className="text-zinc-400">
                  {sessionTotal.total} tokens · {sessionTotal.rounds} 轮
                  <span className="opacity-70">（输入 {sessionTotal.input} / 输出 {sessionTotal.output}）</span>
                </div>
              ) : (
                <div className="text-zinc-400 opacity-70">暂无用量记录</div>
              )}
            </>
          )}
          {/* 两个导出按钮：空会话时禁用（导出一份空文件没有意义），
              生成中也禁用，避免导出到一半的流式消息。 */}
          <div className="mt-1 flex gap-1">
            <button type="button" onClick={() => exportSession('md')}
              disabled={messages.length === 0 || busy}
              className="flex-1 rounded border px-2 py-1 disabled:opacity-40">导出 .md</button>
            <button type="button" onClick={() => exportSession('json')}
              disabled={messages.length === 0 || busy}
              className="flex-1 rounded border px-2 py-1 disabled:opacity-40">导出 .json</button>
          </div>
          {/* 导入是导出的对称操作：新建一个会话，不覆盖任何现有会话。
              真正的 <input type="file"> 隐藏起来，由按钮调用 .click() 触发，
              这样按钮能和其它控件保持一样的样式与禁用规则。 */}
          <button type="button" onClick={() => fileRef.current?.click()} disabled={busy}
            className="mt-1 rounded border px-2 py-1 disabled:opacity-40">导入 .json</button>
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) void importSession(f);
            }} />
          {importHint && <div className="text-zinc-400">{importHint}</div>}
        </div>

        {/* 运行统计（可观测性）：数据来自 /api/metrics，是「本实例本次启动以来」的累计值。
            和上面「本会话累计」的区别：一个只算当前会话，一个算整个服务进程。
            只做「首屏 + 手动刷新」，不轮询，避免无谓请求。 */}
        {/* 运行统计整块属于「统计徽章」，安静模式收起。
            注意只是不渲染：loadMetrics() 的读取副作用照旧，退出安静模式立刻有数。 */}
        {!quiet && (
          <div className="mt-1 flex flex-col gap-1 border-t pt-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">运行统计（本实例）</span>
              <button type="button" onClick={() => void loadMetrics()}
                className="rounded border px-2 py-0.5 hover:text-zinc-600 dark:hover:text-zinc-200">刷新</button>
            </div>
            {metricsError ? (
              <div className="text-zinc-400 opacity-70">指标接口暂不可用</div>
            ) : metrics ? (
              <div className="text-zinc-400">
                <div>请求 {metrics.requests} · 成功 {metrics.ok} · 失败 {metrics.errors} · 挡下 {metrics.blocked}</div>
                <div className="opacity-80">{metrics.totalTokens} tokens · 降级 {metrics.fallbacks} 次 · 发言 {metrics.turns} 块</div>
              </div>
            ) : (
              <div className="text-zinc-400 opacity-70">读取中…</div>
            )}
          </div>
        )}

        {/* 事件时间线：排障用，折叠展示最近若干次请求的响应头摘要。
            用原生 <details> 折叠（零新增 state），倒序显示让最新一条在最上面。
            每条只有时间、接口、状态码与统计数字，不含对话正文与 API key。
            安静模式下整块收起（它也是统计类卡片），但 events 仍在收集与写回，
            退出安静模式后「最近 N 条」原样还在。 */}
        {!quiet && (
        <details className="mt-1 rounded border px-2 py-1.5 text-xs text-zinc-500">
          <summary className="cursor-pointer">事件时间线 · 最近 {events.length} 条</summary>
          <div className="mt-2 flex max-h-40 flex-col gap-1 overflow-y-auto">
            {events.length === 0 ? (
              <div className="text-zinc-400">还没有请求记录</div>
            ) : (
              // [...events].reverse() 复制一份再倒序：不改 state 本身，
              // 也保证 appendEvent 维护的「时间升序」不被界面显示顺序污染。
              [...events].reverse().map((e, i) => (
                <div key={`${e.at}-${i}`} className="border-b pb-1 last:border-0">
                  <div className="text-zinc-400">{formatEventTime(e.at)}</div>
                  <div className="break-words">{eventLine(e)}</div>
                </div>
              ))
            )}
          </div>
          {events.length > 0 && (
            <button type="button" onClick={() => setEvents([])}
              className="mt-2 rounded border px-2 py-0.5 hover:text-zinc-600 dark:hover:text-zinc-200">
              清空记录
            </button>
          )}
          <p className="mt-2 leading-relaxed text-zinc-400 opacity-80">
            只记响应头里的统计，最多 {maxEvents} 条，刷新后仍在；不含对话正文与 API key。
            圆桌接口不写裁剪头，那几项显示破折号属正常改道，不是出错。
          </p>
        </details>
        )}

        {/* 图片工作台入口：出图是独立的重操作（选尺寸 / 质量 / 张数、可能等几十秒），
            做成单独页面 /image，不往 Home() 里堆表单状态，主聊天链路一行都不用改。
            和下面的设置页一样用整页导航，回来时会重新读一次本机设置。 */}
        <a href="/image"
          className="mt-1 rounded border px-2 py-1 text-center text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800">
          制作图片 · 图片工作台
        </a>

        {/* 设置页入口：BYOK 的密钥与厂商配置全在 /settings，做成单独页面，
            不往 Home() 里堆一堆表单状态。整页导航回来时会重新读一次本机设置。 */}
        <a href="/settings"
          className="mt-1 rounded border px-2 py-1 text-center text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800">
          设置 · 密钥与模型
        </a>

      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
        <header className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">StardustChat</h1>
          <div className="flex items-center gap-3">
            {/* 首字延迟属于「统计徽章」，安静模式下收起 */}
            {!quiet && ttft !== null && <span className="text-xs text-zinc-500">首字 {ttft} ms</span>}
            {/* 安静模式开关自己必须留着：安静模式下它就是「退出」的唯一入口。
                文案随状态变化，不额外加第二个按钮；aria-pressed 让读屏知道当前开关状态。 */}
            <button type="button" onClick={() => void toggleQuiet()}
              aria-pressed={quiet}
              className="rounded border px-2 py-1 text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800">
              {quiet ? '退出安静模式' : '安静模式'}
            </button>
          </div>
        </header>
        {/* 切换失败的中文提示：放在 header 下方一行，安静模式下也能看见 */}
        {quietHint && <div role="status" className="text-xs text-red-600 dark:text-red-400">{quietHint}</div>}
        {/* 锚点目录：长对话里按「第几轮提问」快速回看。
            用原生 <details> 折叠，展开状态由浏览器自己管，Home() 里不用加 state；
            anchors 为空（新会话 / 只有助手消息）时整块不渲染，不占地方。
            目录区限高并自己滚动，最多 100 项也不会把下面的消息区挤没。 */}
        {anchors.length > 0 && (
          <details className="rounded border px-3 py-2 text-xs">
            <summary className="cursor-pointer text-zinc-500">
              目录 · {anchors.length} 轮提问（点这里展开，点条目跳转）
            </summary>
            <div className="mt-2 flex max-h-28 flex-wrap gap-1 overflow-y-auto">
              {anchors.map(a => (
                <button key={a.id} type="button" onClick={() => jumpToAnchor(a.id)}
                  title={a.label}
                  className="rounded border px-2 py-1 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800">
                  {a.round}. {a.label}
                </button>
              ))}
            </div>
          </details>
        )}
        <div ref={listRef} onScroll={handleScroll} role="log" aria-label="对话消息" aria-live="polite" className="min-h-0 flex-1 space-y-4 overflow-y-auto rounded border p-4">
          {/* 首屏引导（v3 产品化第 ① 步）。
              messages.length === 0 表示这个会话一条消息都没有，
              也就是「第一次打开」或「刚点了新建会话」。
              原来只有一句「还没有消息」，新用户看不出这应用能干什么；
              现在换成欢迎语 + 几个可点的问题，把 v0~v2 做出来的能力摆出来。 */}
          {messages.length === 0 && (
            <div className="mx-auto max-w-xl py-4 text-center sm:py-8">
              <h2 className="text-lg font-semibold">你好，我是 StardustChat</h2>
              <p className="mt-2 text-sm text-zinc-500">
                可以普通聊天、联网查证、检索本地知识库、切换角色和模型；
                也能在左侧打开「多模型协作」，让多家模型轮流讨论，或分阶段起草、审校、定稿。
                点一个示例开始，或者直接在下面输入框里提问。
              </p>

              {/* 示例问题按钮区。
                  grid + sm:grid-cols-2：窄屏一列、宽屏两列，
                  按钮文字较长，两列比挤成一行更好读。
                  map 遍历的是顶层常量，key 用 item.text（四条文字互不相同）。 */}
              <div className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {STARTER_PROMPTS.map(item => (
                  <button
                    key={item.text}
                    type="button"
                    // 只把文字填进输入框，不直接发送，原因有两个：
                    //   ① 用户还能改问题、还能先选角色 / 模式，比「点一下就发出去」友好；
                    //   ② 不调用 sendMessage，就不会和 useChat 的 messages / status
                    //      产生新的耦合，后期做多模型圆桌时这一块不用跟着改。
                    onClick={() => setInput(item.text)}
                    // 生成过程中禁用，避免点到一半把输入框内容改掉
                    disabled={busy}
                    className="rounded border px-3 py-2 text-left text-sm hover:bg-zinc-50 disabled:opacity-40 dark:hover:bg-zinc-800"
                  >
                    <span className="block text-xs text-zinc-400">{item.label}</span>
                    <span className="mt-1 block">{item.text}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* 第二个参数 i 是数组下标，用来判断「是不是最后一条」。
              下面 div 的 id 是目录跳转的落点（见 buildAnchors / jumpToAnchor）；
              scroll-mt-4 让跳过去时目标不紧贴容器上沿，留一点呼吸空间。 */}
          {messages.map((message, i) => (
            <div key={message.id} id={anchorDomId(i)}
              className={`scroll-mt-4 ${message.role === 'user' ? 'text-right' : 'text-left'}`}>
              {/* 角色标签行 + 钉住操作。
                  用户消息靠右、助手消息靠左：父级本来就有 text-right / text-left，
                  这里给 flex 加条件 justify-end，让标签和按钮都贴着气泡那一侧。
                  钉住标记写进 metadata.pinned，随消息一起存储 / 发送（见 togglePin）。 */}
              <div className={`mb-1 flex items-center gap-2 text-xs text-zinc-500 ${message.role === 'user' ? 'justify-end' : ''}`}>
                <span>{message.role === 'user' ? '你' : '助手'}</span>
                {message.metadata?.pinned && (
                  <span className="text-amber-600 dark:text-amber-400">已钉住</span>
                )}
                <button type="button" onClick={() => togglePin(message)}
                  disabled={busy || (pinCount >= maxPinned && !message.metadata?.pinned)}
                  title={pinCount >= maxPinned && !message.metadata?.pinned
                    ? `最多钉住 ${maxPinned} 条，合计 ${pinnedChars} 字符`
                    : '钉住后，这条消息在上下文裁剪时会被优先保留'}
                  className="hover:text-zinc-700 disabled:opacity-40 dark:hover:text-zinc-200">
                  {message.metadata?.pinned ? '取消钉住' : '钉住'}
                </button>
              </div>
              {message.role === 'assistant' ? (
                /* 助手：走 Markdown 渲染 —— 标题、列表、表格、代码块都会变成真正的样式，
                   代码块右上角还会浮现「复制」按钮（在 components/markdown.tsx 里实现） */
                  <div className="inline-block max-w-[85%] rounded border border-zinc-200 px-3 py-2 text-left dark:border-zinc-700">
                  {/* 工具卡片放在回答上方：先看到搜索过程，再看到基于结果生成的回答 */}
                  <ToolCards parts={message.parts} />

                  {/* L4：圆桌消息走「按轮次 / 发言者分组」的视图；
                      普通消息仍走原来的 Markdown 渲染。
                      判断用 extractTurns()，和导出、组件内部是同一份清洗规则。 */}
                  {extractTurns(message.parts).length > 0 ? (
                    <>
                      <RoundtableView parts={message.parts} />
                      {/* ② 分歧矩阵：紧跟在圆桌视图下方。组件自己判断有没有
                          结构化清单，老消息 / 分工指派会明确标「不适用」。
                          它属于分析卡，安静模式下收起；圆桌发言视图本身照常显示。 */}
                      {!quiet && (
                        <ConvergenceView parts={message.parts}
                          maxItems={convergenceItems} claimChars={convergenceClaimChars} />
                      )}
                    </>
                  ) : (
                    /* 没有纯文本时不渲染空 Markdown，避免搜索期间多出一块空白 */
                    textOf(message) && <Markdown text={textOf(message)} />
                  )}

                  {/* 引用资料：只在真的检索命中时显示，放在回答下方、同一张卡片里。
                      为什么不塞进底部操作栏：那一行已经放了用量 / 工具 / 按钮，
                      引用属于「这条回答的依据」，跟着正文更合理。
                      [1] [2] 用下标 +1，和后端 ragBlock 注入的编号严格对应；
                      score.toFixed(2) 把 0.6666… 收成 0.67，纯显示层的事。 */}
                  {message.metadata?.citations && message.metadata.citations.length > 0 && (
                    <div className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-500 dark:border-zinc-700">
                      <div className="mb-1">引用资料</div>
                      <ul className="space-y-1">
                        {message.metadata.citations.map((c, idx) => (
                          <li key={c.id}>
                            <span className="opacity-70">[{idx + 1}]</span> {c.title}
                            <span className="opacity-60"> · 相关度 {c.score.toFixed(2)}</span>
                            {c.matched.length > 0 && (
                              <span className="opacity-60"> · 命中 {c.matched.join(' / ')}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* ③ 证据账本：和「引用资料」一样属于这条回答的依据，放在同一张卡片里。
                      组件内部用 parseLedgerEvidence 清洗、verifyLedger 校验，
                      老消息 / 圆桌消息 / 坏数据会自己返回 null，这里不用写条件。
                      canReplay 用同一个 questionBefore() 判断前面有没有可重放的问题。 */}
                  {/* 证据账本同样是分析卡：安静模式下不渲染，
                      但「按此配置重放」在设置页 / 退出安静模式后照常可用。 */}
                  {!quiet && (
                    <EvidenceView
                      raw={message.metadata?.evidence}
                      canReplay={questionBefore(messages, i, maxInputChars).length > 0}
                      disabled={busy}
                      onReplay={() => replayEvidence(message.metadata?.evidence, i)}
                    />
                  )}
                </div>

              ) : (
                /* 用户：保持纯文本 + whitespace-pre-wrap。
                   不用 Markdown 是有意的 —— 用户输入里的 * 和 # 应该原样显示，不该被当语法解析 */
                <div className="inline-block max-w-[85%] whitespace-pre-wrap rounded bg-zinc-100 px-3 py-2 text-left text-sm dark:bg-zinc-800">
                  {textOf(message)}
                </div>
              )}
              {/* 助手消息的底部操作栏：用量 · 工具统计 · 复制全文 · 重新生成 · 角色 · 研究模式标记 */}
              {message.role === 'assistant' && (
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-400">
                  {/* 用量与工具统计属于「统计徽章」，安静模式下整组收起；
                      下面的复制全文 / 重新生成是操作按钮，必须保留。
                      用 <> 空标签把两个并列条件包成一组，不新增 DOM 节点。 */}
                  {!quiet && (
                    <>
                      {/* 用量：厂商没返回时整块不显示，比显示一排「—」干净 */}
                      {message.metadata?.usage && (
                        <span>
                          累计 {message.metadata.usage.totalTokens ?? '—'} tokens（输入 {message.metadata.usage.inputTokens ?? '—'} / 输出 {message.metadata.usage.outputTokens ?? '—'}）
                        </span>
                      )}

                      {/* 工具调用统计：普通聊天（没调工具）时整块不显示 */}
                      {toolSummary(message.metadata?.toolStats) && (
                        <span>{toolSummary(message.metadata?.toolStats)}</span>
                      )}
                    </>
                  )}

                  {/* 复制全文：拿 message.parts 里的文本，不读 DOM */}
                  <button type="button" onClick={() => void copyMessage(message)}
                    className="hover:text-zinc-600 dark:hover:text-zinc-200">
                    {copiedId === message.id ? '已复制' : '复制全文'}
                  </button>

                  {/* 重新生成：只画在最后一条助手消息上。
                      因为 regenerate() 只会重发「最后一轮」—— 如果每条都放这个按钮，
                      用户点中间那条却重发了最后一条，会以为是 bug。
                      它调用的 retry() 里已经把 preset / mode 带上了，所以重试不会丢角色和模式。
                      写成 onClick={() => retry()} 而不是 onClick={retry}：retry 现在有一个
                      fromAuto 参数，直接传函数会把鼠标事件当成它，被误判成「自动重试」。 */}
                  {i === messages.length - 1 && (
                    <button type="button" onClick={() => retry()} disabled={busy}
                      className="hover:text-zinc-600 dark:hover:text-zinc-200 disabled:opacity-40">
                      重新生成
                    </button>
                  )}

                  {/* 以下这一组全是「状态 / 模式徽章」，安静模式整组隐藏；
                      用 <> 空标签包起来，不新增 DOM 节点，也不改每个徽章自己的判断。 */}
                  {!quiet && (
                    <>
                  {/* 这条回答是哪个角色生成的。老消息没有 preset 字段就不显示 */}
                  {message.metadata?.preset && (
                    <span className="opacity-60">· {presetLabel(message.metadata.preset)}</span>
                  )}

                  {/* 自动降级标记：选中的厂商创建模型对象失败时，
                      服务端按注册表顺序换一家，并把「原本选的是谁」写进 metadata。
                      显示中文名而不是英文代号：options 来自 /api/models，
                      万一那个厂商后来被删了，兜底显示原始代号。 */}
                  {message.metadata?.fallbackFrom && (
                    <span className="opacity-60">
                      {`· 已自动从 ${options.find(o => o.id === message.metadata?.fallbackFrom)?.label ?? message.metadata.fallbackFrom} 切换到 ${options.find(o => o.id === message.metadata?.model)?.label ?? message.metadata?.model ?? '其他模型'}`}
                    </span>
                  )}

                  {/* 研究模式标记：服务端在 finish 时回写 toolStats.research，
                      普通聊天是 false、老消息没有这个字段，两种情况都不显示。
                      为什么还要单独标：工具统计只在「真的调过工具」时才出现，
                      而深度研究也可能一轮就答完（没调工具），
                      这时候光看统计行会以为它是普通回答，标一句更准确。 */}
                  {message.metadata?.toolStats?.research && (
                    <span className="opacity-60">· 研究模式</span>
                  )}

                  {/* L4 圆桌标记：服务端在流的 start / finish 时写进 messageMetadata，
                      普通聊天没有这个字段就不显示。它描述的是「这一整场讨论」，
                      所以放在消息级操作栏，而不是某一块发言的卡片里。 */}
                  {message.metadata?.roundtable && (
                    <span className="opacity-60">
                      {message.metadata.roundtable.mode === 'pipeline'
                        ? `· 分工指派 ${message.metadata.roundtable.phases?.join(' → ') || '起草 → 审校 → 定稿'} · ${message.metadata.roundtable.turns ?? '—'} 道工序`
                        : `· 圆桌 ${message.metadata.roundtable.models?.length ?? '—'} 家 · ${message.metadata.roundtable.rounds ?? '—'} 轮 · ${message.metadata.roundtable.turns ?? '—'} 次发言`}
                    </span>
                  )}

                  {/* ③ 圆桌不走 /api/chat 的裁剪 / RAG / 工具链路，服务端不生成 evidence。
                      明确写一句「不适用」，比留一块空白让人以为功能漏了更诚实，
                      与「上下文预算预演」对圆桌的处理保持同一套做法。 */}
                  {message.metadata?.roundtable && !message.metadata?.evidence && (
                    <span className="opacity-60">· 圆桌消息不生成证据账本（该接口自行组装提示词）</span>
                  )}
                    </>
                  )}
                </div>
              )}

            </div>
          ))}
          {error && (
            <div role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
              <p className="whitespace-pre-wrap">{errorText(error)}</p>
              {/* 自动重试状态：只有真的在自动重发 / 次数用尽时才出现，
                  配置错误旁边不显示。它是普通提示，不属于「分析卡」，安静模式下也保留，
                  因为出错时必须让用户知道系统正在做什么。 */}
              {autoRetryHint && (
                <p role="status" className="mt-1 text-xs opacity-80">{autoRetryHint}</p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => retry()} disabled={busy}
                  className="rounded border border-red-400 px-2 py-1 text-xs disabled:opacity-40">重试</button>
                {options.length > 1 && (
                  <span className="text-xs opacity-70">
                    或换一家模型：{options.filter(m => m.id !== selected).map(m => m.label).join(' / ')}
                  </span>
                )}
              </div>
            </div>
          )}

        </div>
        {/* 输入框（v3 ③）：外层改成纵向排列，第一行是原来的「输入框 + 按钮」，
            第二行是字数提示。这样提示不会把发送按钮挤到下一行。 */}
        <form onSubmit={submit} className="flex flex-col gap-1">
          {/* 上下文预算预演：放在输入框上方，点发送前就能看到「哪几条历史会被丢」。
              draft 传当前输入的文字，组件会补一条「假想的本轮用户消息」再算，
              这样「将发送 N 条」和服务端收到的 messages 结构一致。
              disabled 的条件与 submit() 里改道 /api/roundtable 的条件完全相同：
              真的会走圆桌时才隐藏预演，避免显示一份用不上的预算表。
              它没有新增任何 state，也不参与发送流程。 */}
          {/* 发送前一眼：一行总览，所有数字都在本地算或从上次响应头读，不新增请求。
              disabled 条件与 submit() 里改道 /api/roundtable 的条件完全相同：
              真的会走圆桌时显示「不适用」，而不是给一份用不上的裁剪数字。 */}
          {/* 「发送前一眼」与「上下文预算预演」都是分析类卡片：安静模式下一起收起，
              输入框、发送按钮、字数提示保持原样。两块本来就不参与发送流程，
              所以隐藏不会改变任何请求或数据，退出安静模式立刻回来。 */}
          {!quiet && (
            <>
              <SendGlance messages={messages} draft={input} sessionTokens={sessionTotal.total}
                lastMeta={lastMeta} disabled={roundtableOn && rtModels.length >= MIN_MODELS} />
              {/* budget：设置页给这家单独设的上下文上限。不传时组件用项目默认值，
                  传了以后预演和服务端 /api/chat 的 truncate 用的是同一个数字，
                  不会出现「界面说保留 3 条、服务端却裁成 2 条」的假信息。 */}
              <ContextPreview messages={messages} draft={input}
                budget={budgetOfSettings(settings, selected)}
                maxPinned={maxPinned} pinnedChars={pinnedChars}
                disabled={roundtableOn && rtModels.length >= MIN_MODELS} />
            </>
          )}
          <div className="flex gap-2">
            {/* aria-label 给读屏软件一个控件名：placeholder 在部分读屏里不会被当成名字。
                min-w-0 防止窄屏时 input 把「发送」按钮挤出屏幕。
                刻意不加 maxLength：粘贴一大段文本时浏览器会静默砍掉后半段，
                用户不知道内容丢了。改用「完整保留 + 字数提示 + 超限禁用」，
                也就是粘贴边界的处理方式。 */}
            <input value={input} onChange={e => setInput(e.target.value)} placeholder="输入消息…"
              aria-label="输入消息"
              className="min-w-0 flex-1 rounded border px-3 py-2 text-sm" />
            {busy ? (
              <button type="button" onClick={() => stop()} className="rounded border px-4 py-2 text-sm">停止</button>
            ) : (
              // 禁用条件除了「空内容」「超长」再加「圆桌不足 2 家」，
              // 三处守卫（按钮 / submit / 后端校验）保持一致
              <button type="submit" disabled={!input.trim() || tooLong || (roundtableOn && rtModels.length < MIN_MODELS)}
                className="rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-40 dark:bg-white dark:text-black">发送</button>
            )}
          </div>
          {/* 字数提示：平时只显示「已输入 / 上限」，数字变化太频繁，
              所以整行不加 aria-live，否则读屏会随每次敲键逐字播报。 */}
          <div className="flex items-center justify-between px-1 text-xs text-zinc-400">
            <span>{input.length} / {maxInputChars}</span>
            {/* 只在超限时出现的说明，文字固定；role="status" 让读屏平静地播报一次 */}
            {tooLong && (
              <span role="status" className="text-red-600 dark:text-red-400">
                内容太长，请删减后再发送
              </span>
            )}
          </div>
        </form>
      </section>
    </main>
  );
}
