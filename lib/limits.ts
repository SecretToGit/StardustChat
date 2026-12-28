/**
 * ============================================================
 * 文件：lib/limits.ts —— 全部「数值限制」的注册表（可调参数的唯一来源）
 * ============================================================
 *
 * 【这个文件要解决什么问题】
 * 项目里散落着很多写死的数：单次发言最多 1000 token、上下文预算 12000 字符、
 * 圆桌最多 3 家 2 轮、限流 60 秒 10 次、输入框 8000 字……
 * 以前想调其中任何一个，都得去对应文件里改 const 再重启服务。
 * 现在把这些数**集中登记**成一张表，每项都有：
 *   默认值（= 原来写死的那个数，保证不改设置时行为一字不差）
 *   允许范围 min~max（比默认值宽得多，给最大的调节自由度）
 *   作用位置 scope（决定这个值是随请求走、只在本机用、还是服务端全局）
 *   中文说明（设置页直接拿来当提示文字，不用再手写一遍）
 *
 * 【三个 scope 的含义，很重要】
 *   request：随每次 POST 请求体 byok.limits 发给服务端，只影响这一次的请求。
 *            本项目是 BYOK「AI 壳」，钱由使用者自己付，所以成本/质量类参数
 *            全部开放给用户自己调，这是「最大自由度」的主体。
 *   client ：只在浏览器本机生效（输入框字数、草稿长度、目录条数、事件条数）。
 *            这些本来就只影响自己的界面，连服务端都不通知，调多大都没有安全风险。
 *   server ：服务端进程级全局状态（限流窗口与次数、抓取缓存大小）。
 *            不能随请求体带 —— 否则任何人都能构造一个「把我放行 1000 次」的
 *            请求把成本防线绕过去。这类项在设置页**可以调**，但用法是
 *            「生成环境变量文本，由部署者填到 .env.local / 托管平台」，
 *            见 envLines()。默认值仍由服务端在没有环境变量时沿用。
 *
 * 【为什么还要保留 min/max 硬边界】
 * 「自由度最大」不等于「允许填任何数」：0 会让功能直接坏掉，
 * 一亿会撑爆内存或把厂商额度一次打光。所以每项给一个远宽于默认值的区间，
 * 区间内完全自由；越界由 cleanLimits() 夹回来，而不是报错白屏。
 * 这套「白名单 + 夹范围」和 lib/byok.ts 处理密钥、lib/session-io.ts 处理
 * 导入文件是同一个思路：把不可信数据洗成可信数据，界面和服务器共用一份规则。
 *
 * 【零基础提示】
 * `as const` 是 TypeScript 的写法，意思是「把这个数组当成不可变常量，
 * 连里面每个字符串的具体值都记住」，于是 typeof LIMIT_KEYS[number] 就能
 * 自动生成一串合法的 key 名字，少写一份重复的类型定义、也不会两边对不上。
 */

/** 所有可调项的代号。新增一项：这里加一个名字，下面 LIMIT_DEFS 加一条定义即可 */
export const LIMIT_KEYS = [
  // 聊天与上下文
  'contextBudget',
  'chatOutputTokens',
  'chatTimeoutMs',
  'researchTimeoutMs',
  'fallbackTries',
  'pinnedMessages',
  'pinnedChars',
  'chatToolCallBudget',
  'researchToolCallBudget',
  'chatMaxSteps',
  'researchMaxSteps',
  // 流中失败自动重试（前端行为，三个数都由这里登记，默认值见 lib/retry.ts）
  'autoRetryMax',
  'autoRetryDelayMs',
  'autoRetryMaxDelayMs',
  // 多模型圆桌
  'roundtableOutputTokens',
  'roundtableMaxModels',
  'roundtableMaxRounds',
  'roundtableQuestionChars',
  'roundtableTurnChars',
  'roundtablePromptChars',
  'roundtableHistoryTurns',
  'roundtableTimeoutMs',
  // 联网工具
  'searchTimeoutMs',
  'searchContentChars',
  'searchMaxResults',
  'fetchTimeoutMs',
  'fetchContentChars',
  'fetchMaxUrls',
  // 图片制作（新增的一整个能力，和联网工具一样都归「随请求生效」）
  'imagePromptChars',
  'imageMaxCount',
  'imageTimeoutMs',
  'imageMaxResults',
  'imageMaxBase64Chars',
  'imageHistoryItems',
  'imageMaxProviders',
  // 收敛与账本
  'convergenceItems',
  'convergenceClaimChars',
  // 本机界面
  'maxInputChars',
  'maxDraftChars',
  'maxAnchors',
  'maxEvents',
  'maxImportMessages',
  'maxImportTextChars',
  'maxImportParts',
  'maxImportTitleChars',
  'anchorLabelChars',
  // 服务端全局（环境变量）
  'rateWindowMs',
  'rateMaxRequests',
  'fetchCacheEntries',
  'fetchCacheContentChars',
  'fetchCacheTtlMs',
] as const;

/** 由代号数组自动推导出的联合类型，写错一个字母编译期就会被拦下 */
export type LimitKey = typeof LIMIT_KEYS[number];

/** 作用位置：随请求 / 只在本机 / 服务端全局 */
export type LimitScope = 'request' | 'client' | 'server';

/** 一条限制的完整登记信息 */
export type LimitDef = {
  key: LimitKey;
  /** 设置页显示的中文名 */
  label: string;
  /** 分组名，设置页按它折叠成几块 */
  group: string;
  /** 默认值：刻意等于改造前各文件里写死的那个常量 */
  fallback: number;
  /** 允许的最小 / 最大值，比默认值宽得多 */
  min: number;
  max: number;
  /** 单位，只用于界面显示（字符 / token / 毫秒 / 家 / 轮 / 条 / 次 / 块） */
  unit: string;
  scope: LimitScope;
  /** 一句中文解释「这个数管什么、调大调小会怎样」 */
  note: string;
  /** server 级项对应的环境变量名；其余为空串 */
  envName: string;
};

/** 用户覆盖值：只存「和默认值不同」的那几项，形状尽量小 */
export type LimitOverrides = Partial<Record<LimitKey, number>>;

// ── 分组名：单独列出来，设置页与测试都能引用，不各写一份 ──────
export const GROUP_CHAT = '聊天与上下文';
export const GROUP_ROUNDTABLE = '多模型圆桌';
export const GROUP_TOOLS = '联网工具';
export const GROUP_IMAGE = '图片制作';
export const GROUP_CONVERGENCE = '收敛与账本';
export const GROUP_CLIENT = '本机界面';
export const GROUP_SERVER = '服务端全局';

/**
 * LIMIT_DEFS：整张注册表。顺序就是设置页里的显示顺序。
 *
 * 每条的 fallback 都抄自改造前的常量，改这张表就等于改默认值；
 * 测试里有一条「逐项比对原常量」的断言，防止将来只改了一边导致行为悄悄漂移。
 */
export const LIMIT_DEFS: readonly LimitDef[] = [
  // ── 聊天与上下文 ──────────────────────────────────────────
  {
    key: 'contextBudget', label: '上下文预算（全局默认）', group: GROUP_CHAT,
    fallback: 12_000, min: 2_000, max: 200_000, unit: '字符', scope: 'request', envName: '',
    note: '从最新消息往回保留的历史总量。设置页里给某家厂商单独设的值优先于这里。调大会让每次请求更贵。',
  },
  {
    key: 'chatOutputTokens', label: '普通聊天最大输出（全局默认）', group: GROUP_CHAT,
    fallback: 0, min: 0, max: 32_000, unit: 'token', scope: 'request', envName: '',
    note: '0 表示不限制、沿用模型自己的默认值。某家厂商单独设的值优先于这里。',
  },
  {
    key: 'chatTimeoutMs', label: '普通聊天超时', group: GROUP_CHAT,
    fallback: 25_000, min: 5_000, max: 300_000, unit: '毫秒', scope: 'request', envName: '',
    note: '超过这个时间还没出结果就中断，并把错误翻成中文提示。',
  },
  {
    key: 'researchTimeoutMs', label: '深度模式超时', group: GROUP_CHAT,
    fallback: 55_000, min: 5_000, max: 600_000, unit: '毫秒', scope: 'request', envName: '',
    note: '深度模式会多轮调用工具，所以默认比普通聊天长。',
  },
  {
    key: 'fallbackTries', label: '自动降级最多试几家', group: GROUP_CHAT,
    fallback: 3, min: 1, max: 6, unit: '家', scope: 'request', envName: '',
    note: '选中的厂商创建模型对象失败时，按注册表顺序依次尝试的厂商数。',
  },
  {
    key: 'pinnedMessages', label: '最多钉住几条消息', group: GROUP_CHAT,
    fallback: 8, min: 1, max: 50, unit: '条', scope: 'request', envName: '',
    note: '钉住的消息无视上下文预算优先保留，从最新往回数。',
  },
  {
    key: 'pinnedChars', label: '钉住消息合计字符上限', group: GROUP_CHAT,
    fallback: 6_000, min: 1_000, max: 100_000, unit: '字符', scope: 'request', envName: '',
    note: '和上面那条是双重防线，任一触顶就停止收集更早的钉住消息。',
  },
  {
    key: 'chatToolCallBudget', label: '普通聊天工具预算', group: GROUP_CHAT,
    fallback: 6, min: 1, max: 50, unit: '次', scope: 'request', envName: '',
    note: '一次请求里最多真正执行多少次工具（搜索 / 抓取）。步骤上限挡不住同一步里的并行调用，这道才管用。',
  },
  {
    key: 'researchToolCallBudget', label: '深度模式工具预算', group: GROUP_CHAT,
    fallback: 12, min: 1, max: 100, unit: '次', scope: 'request', envName: '',
    note: '研究模式要查证多个要点，默认比普通聊天宽一倍。',
  },
  {
    key: 'chatMaxSteps', label: '普通聊天最多几步', group: GROUP_CHAT,
    fallback: 5, min: 1, max: 30, unit: '步', scope: 'request', envName: '',
    note: 'streamText 的 stopWhen 步数：模型被反复调用几轮。账本会记本次真正生效的值。',
  },
  {
    key: 'researchMaxSteps', label: '深度模式最多几步', group: GROUP_CHAT,
    fallback: 8, min: 1, max: 50, unit: '步', scope: 'request', envName: '',
    note: '多轮搜索与抓取需要更多轮模型调用。',
  },
  {
    key: 'autoRetryMax', label: '流中失败自动重试次数', group: GROUP_CHAT,
    fallback: 1, min: 0, max: 3, unit: '次', scope: 'client', envName: '',
    note: '流已经开始后遇到 429 / 超时 / 网络断开，前端自动重发整条回答的最大次数；0 = 关闭，只保留手动「重试」按钮。配置类错误与主动停止都不会触发。',
  },
  {
    key: 'autoRetryDelayMs', label: '首次自动重试等待', group: GROUP_CHAT,
    fallback: 1_200, min: 0, max: 10_000, unit: '毫秒', scope: 'client', envName: '',
    note: '第一次重发前先等一会儿，给厂商限流窗口留恢复时间；之后按 2 倍递增，由下面的封顶值收住。',
  },
  {
    key: 'autoRetryMaxDelayMs', label: '自动重试等待封顶', group: GROUP_CHAT,
    fallback: 6_000, min: 0, max: 60_000, unit: '毫秒', scope: 'client', envName: '',
    note: '指数退避的上限，防止次数调大后越等越久。设成 0 表示不等待立刻重发。',
  },

  // ── 多模型圆桌 ────────────────────────────────────────────
  {
    key: 'roundtableOutputTokens', label: '单次发言输出上限', group: GROUP_ROUNDTABLE,
    fallback: 1_000, min: 100, max: 32_000, unit: 'token', scope: 'request', envName: '',
    note: '讨论要简明，也防住某一家突然长篇大论。给 1000 而不是 600：思考模型会先把 token 花在 reasoning_content 上，预算太小会出现「思考完了、正文一个字没有」。某家厂商单独设的值优先于这里。',
  },
  {
    key: 'roundtableMaxModels', label: '参与厂商最多几家', group: GROUP_ROUNDTABLE,
    fallback: 3, min: 2, max: 8, unit: '家', scope: 'request', envName: '',
    note: '原先 3 家 × 2 轮 + 1 次汇总 = 7 次模型调用；调大要留意成本与耗时成倍增加。',
  },
  {
    key: 'roundtableMaxRounds', label: '讨论最多几轮', group: GROUP_ROUNDTABLE,
    fallback: 2, min: 1, max: 6, unit: '轮', scope: 'request', envName: '',
    note: '第 2 轮起会把前面所有发言当上下文，成本和延迟都会叠加。',
  },
  {
    key: 'roundtableQuestionChars', label: '本轮问题字符上限', group: GROUP_ROUNDTABLE,
    fallback: 4_000, min: 500, max: 50_000, unit: '字符', scope: 'request', envName: '',
    note: '这段会送进每一位参与者的上下文，不截断等于把成本乘以发言次数。',
  },
  {
    key: 'roundtableTurnChars', label: '单条发言保留字符', group: GROUP_ROUNDTABLE,
    fallback: 1_200, min: 200, max: 20_000, unit: '字符', scope: 'request', envName: '',
    note: '拼给下一位参考时，每条历史发言最多保留多少。',
  },
  {
    key: 'roundtablePromptChars', label: '整段提示词上限', group: GROUP_ROUNDTABLE,
    fallback: 8_000, min: 2_000, max: 200_000, unit: '字符', scope: 'request', envName: '',
    note: '兜住「多家 × 多轮」叠加后的膨胀，也是流式文本累计的截断线。',
  },
  {
    key: 'roundtableHistoryTurns', label: '带入上场讨论的发言块数', group: GROUP_ROUNDTABLE,
    fallback: 12, min: 0, max: 100, unit: '块', scope: 'request', envName: '',
    note: '追问时把上一场圆桌的结论带进来，0 表示每场都从零开始。',
  },
  {
    key: 'roundtableTimeoutMs', label: '整场圆桌硬超时', group: GROUP_ROUNDTABLE,
    fallback: 90_000, min: 10_000, max: 600_000, unit: '毫秒', scope: 'request', envName: '',
    note: '任何一家卡住都不该让请求无限挂着；调大后注意平台自身还有执行时间上限。',
  },

  // ── 联网工具 ──────────────────────────────────────────────
  {
    key: 'searchTimeoutMs', label: '联网搜索超时', group: GROUP_TOOLS,
    fallback: 10_000, min: 3_000, max: 120_000, unit: '毫秒', scope: 'request', envName: '',
    note: '调 Tavily /search 的等待上限。',
  },
  {
    key: 'searchContentChars', label: '每条搜索结果正文', group: GROUP_TOOLS,
    fallback: 500, min: 100, max: 10_000, unit: '字符', scope: 'request', envName: '',
    note: '结果摘要截到这么长再交给模型，调大会增加输入 token。',
  },
  {
    key: 'fetchTimeoutMs', label: '网页抓取超时', group: GROUP_TOOLS,
    fallback: 12_000, min: 3_000, max: 120_000, unit: '毫秒', scope: 'request', envName: '',
    note: '调 Tavily /extract 的等待上限。',
  },
  {
    key: 'fetchContentChars', label: '每段网页正文', group: GROUP_TOOLS,
    fallback: 6_000, min: 500, max: 100_000, unit: '字符', scope: 'request', envName: '',
    note: '分页抓取时每段的长度，也是「下一段」的步长。',
  },
  {
    key: 'fetchMaxUrls', label: '一次最多抓几个网页', group: GROUP_TOOLS,
    fallback: 5, min: 1, max: 20, unit: '个', scope: 'request', envName: '',
    note: '防止模型一口气给出几十个网址把搜索额度打光。',
  },
  {
    key: 'searchMaxResults', label: '搜索结果最多几条', group: GROUP_TOOLS,
    fallback: 10, min: 1, max: 20, unit: '条', scope: 'request', envName: '',
    note: '模型可以指定想拿几条结果，这里是把它的要求再夹一次的天花板。',
  },

  // ── 图片制作 ──────────────────────────────────────────────
  // 这一组是后加的「制作图片」能力专用的限制。和聊天一样，钱由使用者自己付，
  // 所以提示词长度、张数、超时、返回大小全部开放；只有「历史条数 / 厂商数」
  // 是本机界面级，不影响服务端成本。
  {
    key: 'imagePromptChars', label: '图片提示词字数', group: GROUP_IMAGE,
    fallback: 4_000, min: 100, max: 100_000, unit: '字符', scope: 'request', envName: '',
    note: '一次生成请求里提示词最多多少字。调大能让厂商收到更详细的画面描述，也会略微增加费用。',
  },
  {
    key: 'imageMaxCount', label: '一次最多生成几张', group: GROUP_IMAGE,
    fallback: 1, min: 1, max: 10, unit: '张', scope: 'request', envName: '',
    note: '请求体里 n 的天花板。图片按张计费，调大前先想清楚成本；界面上的张数选择器也用它。',
  },
  {
    key: 'imageTimeoutMs', label: '图片生成超时', group: GROUP_IMAGE,
    fallback: 60_000, min: 5_000, max: 600_000, unit: '毫秒', scope: 'request', envName: '',
    note: '出图通常比聊天慢，所以默认给 60 秒。调得比托管平台的执行时间上限还大时，仍以平台为准。',
  },
  {
    key: 'imageMaxResults', label: '返回图片最多几张', group: GROUP_IMAGE,
    fallback: 10, min: 1, max: 20, unit: '张', scope: 'request', envName: '',
    note: '厂商返回的 data 数组最多取几条，防止异常响应把浏览器撑爆。',
  },
  {
    key: 'imageMaxBase64Chars', label: '单张 base64 上限', group: GROUP_IMAGE,
    fallback: 4_000_000, min: 10_000, max: 40_000_000, unit: '字符', scope: 'request', envName: '',
    note: '有些厂商直接返回 b64_json 而不是网址。超过这个长度的图片会被丢掉并给中文提示，避免超大响应占满内存。',
  },
  {
    key: 'imageHistoryItems', label: '本机保留几条出图记录', group: GROUP_IMAGE,
    fallback: 12, min: 1, max: 100, unit: '条', scope: 'client', envName: '',
    note: '图片工作台把最近几次生成的图片存本机，刷新后仍在。每条都含图片数据，调太大容易碰上浏览器存储上限。',
  },
  {
    key: 'imageMaxProviders', label: '最多添加几家图片厂商', group: GROUP_IMAGE,
    fallback: 8, min: 1, max: 20, unit: '家', scope: 'client', envName: '',
    note: '设置页里可以添加多家支持 /images/generations 的 OpenAI 兼容端点，各自填自己的 key 与模型名。',
  },

  // ── 收敛与账本 ────────────────────────────────────────────
  {
    key: 'convergenceItems', label: '收敛清单最多几条', group: GROUP_CONVERGENCE,
    fallback: 12, min: 1, max: 100, unit: '条', scope: 'request', envName: '',
    note: '汇总发言里解析出的共识 / 分歧 / 待确认条目上限。',
  },
  {
    key: 'convergenceClaimChars', label: '每条观点字数', group: GROUP_CONVERGENCE,
    fallback: 160, min: 40, max: 2_000, unit: '字符', scope: 'request', envName: '',
    note: '分歧矩阵里单元格文字的截断长度。',
  },

  // ── 本机界面 ──────────────────────────────────────────────
  {
    key: 'maxInputChars', label: '单条消息字数', group: GROUP_CLIENT,
    fallback: 8_000, min: 500, max: 100_000, unit: '字符', scope: 'client', envName: '',
    note: '输入框计数器的上限，超了发不出去。只影响这台浏览器。',
  },
  {
    key: 'maxDraftChars', label: '草稿保留字数', group: GROUP_CLIENT,
    fallback: 20_000, min: 1_000, max: 500_000, unit: '字符', scope: 'client', envName: '',
    note: '没发出去的输入按会话存本机，恢复时截到这么长。刻意比输入上限宽，超长内容能完整还给你自己删。',
  },
  {
    key: 'maxAnchors', label: '锚点目录最多几项', group: GROUP_CLIENT,
    fallback: 100, min: 5, max: 1_000, unit: '项', scope: 'client', envName: '',
    note: '长对话目录的按钮数量上限，防止渲染一整屏。',
  },
  {
    key: 'maxEvents', label: '事件时间线保留条数', group: GROUP_CLIENT,
    fallback: 20, min: 5, max: 500, unit: '条', scope: 'client', envName: '',
    note: '侧栏排障卡片只留最近这么多条统计摘要（无正文、无 key）。',
  },
  {
    key: 'maxImportMessages', label: '导入会话最多几条消息', group: GROUP_CLIENT,
    fallback: 500, min: 10, max: 5_000, unit: '条', scope: 'client', envName: '',
    note: '解析 .json 会话文件时的数量上限。',
  },
  {
    key: 'maxImportTextChars', label: '导入单段正文', group: GROUP_CLIENT,
    fallback: 20_000, min: 1_000, max: 500_000, unit: '字符', scope: 'client', envName: '',
    note: '导入文件里每段文本截到这么长。',
  },
  {
    key: 'maxImportParts', label: '导入单条消息最多几段', group: GROUP_CLIENT,
    fallback: 50, min: 5, max: 500, unit: '段', scope: 'client', envName: '',
    note: '一条 UIMessage 的 parts 数组长度上限。',
  },
  {
    key: 'maxImportTitleChars', label: '导入会话标题字数', group: GROUP_CLIENT,
    fallback: 40, min: 10, max: 200, unit: '字符', scope: 'client', envName: '',
    note: '导入 .json 时标题截到这么长，缺失则叫「导入会话」。',
  },
  {
    key: 'anchorLabelChars', label: '目录项文字字数', group: GROUP_CLIENT,
    fallback: 24, min: 8, max: 120, unit: '字符', scope: 'client', envName: '',
    note: '锚点目录每项显示多少字，超了用省略号，保证一行放得下。',
  },

  // ── 服务端全局（环境变量，不随请求体走）────────────────────
  {
    key: 'rateWindowMs', label: '限流窗口长度', group: GROUP_SERVER,
    fallback: 60_000, min: 10_000, max: 3_600_000, unit: '毫秒', scope: 'server',
    envName: 'RATE_LIMIT_WINDOW_MS',
    note: '同一 IP 在这个时间窗内最多请求的次数。进程内软防线，重启清零；在设置页调完请复制环境变量到 .env.local 或托管平台。',
  },
  {
    key: 'rateMaxRequests', label: '每窗口最多请求数', group: GROUP_SERVER,
    fallback: 10, min: 1, max: 600, unit: '次', scope: 'server',
    envName: 'RATE_LIMIT_MAX_REQUESTS',
    note: '聊天与圆桌分开计数。调高等于放宽你自己的成本防线，公网部署时请谨慎。',
  },
  {
    key: 'fetchCacheEntries', label: '网页抓取缓存条目', group: GROUP_SERVER,
    fallback: 20, min: 0, max: 200, unit: '条', scope: 'server',
    envName: 'FETCH_CACHE_ENTRIES',
    note: '服务端短期缓存最多存几页，0 表示不缓存。进程内、重启清零。',
  },
  {
    key: 'fetchCacheContentChars', label: '缓存单页正文上限', group: GROUP_SERVER,
    fallback: 50_000, min: 5_000, max: 500_000, unit: '字符', scope: 'server',
    envName: 'FETCH_CACHE_CONTENT_CHARS',
    note: '超过这个长度的网页不进缓存，避免内存被大页面占满。',
  },
  {
    key: 'fetchCacheTtlMs', label: '网页抓取缓存有效期', group: GROUP_SERVER,
    fallback: 600_000, min: 60_000, max: 86_400_000, unit: '毫秒', scope: 'server',
    envName: 'FETCH_CACHE_TTL_MS',
    note: '默认 10 分钟。太久容易读到过期网页，太短则省不了多少请求。',
  },
];

/** 按 key 查登记信息。key 由类型保证一定存在，所以可以放心用 ! */
const DEF_BY_KEY = new Map<LimitKey, LimitDef>(LIMIT_DEFS.map(d => [d.key, d]));

export function limitDef(key: LimitKey): LimitDef {
  // 运行时也防一手：万一将来 LIMIT_KEYS 加了名字却忘了在 LIMIT_DEFS 补定义，
  // 直接抛错比悄悄用一个 undefined 更好排查。
  const def = DEF_BY_KEY.get(key);
  if (!def) throw new Error(`限制项未登记: ${key}`);
  return def;
}

/**
 * cleanLimits(raw)：把不可信数据洗成 LimitOverrides。
 *
 * 规则：只认 LIMIT_KEYS 里的名字；值必须是有限数字；取整后夹到 [min, max]；
 * 等于默认值的项**不存**（这样导出的设置文件里只包含真正改过的几项）。
 * 坏数据一律丢掉而不是报错 —— 和 lib/byok.ts 的清洗口径一致。
 */
export function cleanLimits(raw: unknown): LimitOverrides {
  const out: LimitOverrides = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const o = raw as Record<string, unknown>;
  for (const key of LIMIT_KEYS) {
    const v = o[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const def = limitDef(key);
    const n = Math.min(Math.max(Math.trunc(v), def.min), def.max);
    if (n !== def.fallback) out[key] = n;
  }
  return out;
}

/**
 * limitOf(overrides, key)：取这次真正该用的数值。
 *
 * 即使传进来的是没洗过的对象也安全：这里再夹一次范围，
 * 所以服务端各模块可以直接调用，不必自己重复校验。
 */
export function limitOf(overrides: LimitOverrides | undefined | null, key: LimitKey): number {
  const def = limitDef(key);
  const raw = overrides?.[key];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return def.fallback;
  return Math.min(Math.max(Math.trunc(raw), def.min), def.max);
}

/** 完整的一份数值表：每项要么是覆盖值，要么是默认值。方便一次算好后到处传 */
export type ResolvedLimits = Record<LimitKey, number>;

export function resolveLimits(overrides: LimitOverrides | undefined | null): ResolvedLimits {
  const out = {} as ResolvedLimits;
  for (const key of LIMIT_KEYS) out[key] = limitOf(overrides, key);
  return out;
}

/** 按分组切好给设置页渲染；返回新数组，调用方改不到注册表本身 */
export function limitGroups(): { group: string; items: LimitDef[] }[] {
  const out: { group: string; items: LimitDef[] }[] = [];
  for (const def of LIMIT_DEFS) {
    let g = out.find(x => x.group === def.group);
    if (!g) {
      g = { group: def.group, items: [] };
      out.push(g);
    }
    g.items.push(def);
  }
  return out;
}

/**
 * envLines(overrides)：给 server 级项生成可复制的环境变量行。
 *
 * 为什么只有 server 级需要这一步：它们不随请求体走，
 * 服务端只认 process.env。设置页把这段文本给用户复制，
 * 就等于「在设置里也能调」，同时不会给访客留一个绕过限流的口子。
 */
export function envLines(overrides: LimitOverrides | undefined | null): string[] {
  return LIMIT_DEFS
    .filter(d => d.scope === 'server' && d.envName)
    .map(d => `${d.envName}=${limitOf(overrides, d.key)}`);
}

/** 服务端读一个 server 级环境变量：没配、写错、越界都回退到默认值 */
export function serverLimitFromEnv(key: LimitKey, env: NodeJS.ProcessEnv | Record<string, string | undefined>): number {
  const def = limitDef(key);
  if (!def.envName) throw new Error(`${key} 不是服务端环境变量项`);
  const raw = env[def.envName];
  if (!raw) return def.fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def.fallback;
  return Math.min(Math.max(Math.trunc(n), def.min), def.max);
}
