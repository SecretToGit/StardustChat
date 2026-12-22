/**
 * ============================================================
 * 文件：lib/ledger.ts —— 「证据账本 / 可复现会话」的纯逻辑（③ 第 1 小步）
 * ============================================================
 *
 * 【这个功能想解决什么问题】
 * 大多数聊天应用只保存「你说了什么、AI 答了什么」。
 * 隔一周回看一条回答，你没法知道：当时用的是哪家模型、哪个角色预设、
 * 是不是深度研究模式、发了多少条历史给模型、丢掉了哪几条、
 * 检索命中了哪几块知识库资料、工具调了几次、有没有发生自动降级。
 * 答案本身无法解释「这条链路是怎么跑出来的」，也就没法复现。
 *
 * 「证据账本」就是给每条助手回答附上一份**可导出、可校验**的运行记录：
 *   配置（模型 / 预设 / 模式 / 各种上限）
 * + 上下文快照（发了几条、丢了几条、钉住几条、输入内容指纹）
 * + 知识库命中清单
 * + 工具调用账单
 * + 结果与用量（token、降级来源）
 * 有了它，换个时间照着记录把配置填回去、重发同一个问题，
 * 就能复现同一条链路；两份记录的「复现指纹」一致，说明链路没变。
 *
 * 【为什么先做成一个纯函数文件，而不是直接改接口 / 界面】
 * 和 ① 的 lib/context.ts 是同一个套路：账本规则只有一份，
 * 服务端生成、界面展示、导出文本、单测断言全都 import 它，
 * 不会出现「界面显示一份、导出又是另一份」的假数据。
 * 本文件不读环境变量、不碰 API key、不发请求、不读文件，
 * 所以浏览器和 Node 都能安全 import，裸跑 node:test 也不依赖 Next。
 *
 * 【红线：账本绝不保存正文】
 * 用户问题和 AI 回答本身就是会话数据，不需要在账本里再抄一遍；
 * 抄一遍既撑大 localStorage，又等于把聊天内容多存一个地方。
 * 所以这里只留「输入内容指纹」—— 由内容算出的 16 位十六进制串，
 * 内容一模一样指纹就一样，改一个字就完全不同，但反推不回原文。
 * 同理，知识库只留 id / 标题 / 得分 / 命中词，不带资料正文。
 *
 * 【什么叫「可校验」】
 * 账本里的 replayKey 是对「所有会影响复现的字段」算出来的指纹。
 * 界面拿到账本后用 verifyLedger() 重算一遍：
 * 对得上 = 记录完整、没被改坏；对不上 = 数据被截断或篡改，界面会明确标注，
 * 而不是拿着一份假记录去「复现」。这是「账本」和普通「日志」的区别。
 */

/** 账本格式版本。以后字段变了就 +1，界面靠 parseLedgerEvidence 挡下不认识的版本 */
export const LEDGER_VERSION = 1;

/** 一条知识库命中。与 app/page.tsx 的 citations 形状一致，刻意不带正文 */
export type LedgerCitation = {
  id: string;
  title: string;
  score: number;
  matched: string[];
};

/** 一次请求的工具账单。字段与服务端 route.ts 里的 stats 一一对应 */
export type LedgerToolStats = {
  toolCalls: number;
  webSearch: number;
  webFetch: number;
  fetchedChars: number;
  blocked: number;
  budget: number;
  research: boolean;
};

/** 这次回答实际花掉的 token。厂商可能不给，所以字段可选 */
export type LedgerUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
};

/** 「会影响复现」的配置。少记一项，照着记录重发就可能跑出不同结果 */
export type LedgerConfig = {
  /** 实际使用的厂商代号（发生降级时是换过去的那家，不是用户原本选的） */
  model: string;
  /** 角色预设 id，空字符串表示通用助手 */
  preset: string;
  /** 是否深度研究模式（它同时改变指令、超时、步数、工具预算） */
  research: boolean;
  /** 上下文字符预算，见 lib/context.ts 的 MAX_CONTEXT_CHARS */
  contextBudget: number;
  /** 工具调用次数上限 */
  toolBudget: number;
  /** 允许模型走几步（stopWhen stepCountIs 的上限） */
  maxSteps: number;
  /** 超时毫秒数 */
  timeoutMs: number;
};

/** 上下文快照。fingerprint 是输入内容的指纹，不是内容本身 */
export type LedgerContext = {
  kept: number;
  dropped: number;
  pinned: number;
  chars: number;
  fingerprint: string;
};

/**
 * 一条完整的证据账本条目，会挂在助手消息的 metadata.evidence 上，
 * 随消息一起存 localStorage、一起导出。
 *
 * 【哪些字段参与 replayKey】
 * 参与：v / config / context / citations / tools —— 它们决定「链路怎么跑」。
 * 不参与：id / at / usage / fallbackFrom —— 它们是「这次跑出来的结果 / 身份」，
 *         不决定链路，若参与则「同样的问题重发一次」指纹反而不同，就没法比对。
 */
export type LedgerEntry = {
  v: number;
  /** 本次请求的短 id：只用于人眼区分，不参与指纹 */
  id: string;
  /** 完成时刻（毫秒时间戳），不参与指纹 */
  at: number;
  config: LedgerConfig;
  context: LedgerContext;
  citations: LedgerCitation[];
  tools: LedgerToolStats;
  usage?: LedgerUsage;
  /** 自动降级时原本选的厂商；只作说明，不参与指纹 */
  fallbackFrom?: string;
  /** 复现指纹：对上面「参与」的字段稳定序列化后算出的 16 位十六进制串 */
  replayKey: string;
};

/**
 * buildLedgerEntry 的输入。
 * 为什么和 LedgerEntry 分开：调用方提供的是「原料」（含上下文文本），
 * 函数负责把它压成「不含正文的账本」并算出指纹，
 * 避免调用方忘记脱敏、把整段对话误塞进 metadata。
 */
export type LedgerInput = {
  id: string;
  at: number;
  config: LedgerConfig;
  /** 真正发给模型的那几条消息，只取角色和纯文本，用完即弃 */
  contextLines: { role: string; text: string }[];
  dropped: number;
  pinned: number;
  citations: LedgerCitation[];
  tools: LedgerToolStats;
  usage?: LedgerUsage;
  fallbackFrom?: string;
};

/**
 * FNV-1a 64 位的三个常数。用 BigInt 是因为 JS 的 number 只有 53 位精度，
 * 64 位乘法会被舍入，指纹就不可靠了。
 * 为什么写成 BigInt('0x...') 而不是 0x...n：项目 tsconfig 的 target 是 ES2017，
 * TypeScript 不允许 BigInt 字面量语法，但 lib 里含 esnext、BigInt 类型可用，
 * 用字符串构造是同一份值，也不必为了一个函数去改整个项目的编译目标。
 */
const FNV_OFFSET = BigInt('0xcbf29ce484222325');
const FNV_PRIME = BigInt('0x100000001b3');
const MASK_64 = BigInt('0xffffffffffffffff');

/**
 * fnv1a64(text)：把任意字符串压成 16 位十六进制指纹。
 *
 * 【为什么不用 crypto / node:crypto】
 * 这个文件要能在浏览器里 import（界面也要算指纹做校验），
 * node:crypto 在浏览器打包里不可用；Web Crypto 的 digest 又是异步的。
 * FNV-1a 是十几行的同步纯函数，分布够均匀、零依赖、前后端结果必然一致。
 * 它不是加密哈希，不能用于防恶意篡改，只用于「内容有没有变」的核对 ——
 * 对这个用途完全够，注释里也不夸大它。
 *
 * 【为什么走 TextEncoder 而不是 charCodeAt】
 * charCodeAt 只取 16 位，遇到 emoji 等代理对会截断成两半，
 * 不同内容可能算出同一个值。转成 UTF-8 字节再逐字节混合，
 * 中英文和 emoji 都能稳定一致，Node 与浏览器都内置 TextEncoder。
 */
export function fnv1a64(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * stableStringify(value)：字段顺序无关的 JSON 序列化。
 *
 * 【为什么需要它】
 * JSON.stringify 按对象键的插入顺序输出。同一份配置，
 * 服务端先写 model 再写 preset、界面导入时反过来，
 * 直接 stringify 会得到两个不同字符串，指纹就对不上了。
 * 这里递归地把键排序后再拼，保证「内容相同 → 字符串一定相同」。
 *
 * 【几个与 JSON.stringify 对齐的细节】
 *   数组顺序保留（顺序本身就是数据，不能排）；
 *   对象里的 undefined 字段跳过（和 JSON.stringify 行为一致）；
 *   非有限数字（NaN / Infinity）按 null 处理，避免出现非法 JSON 文本。
 */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (typeof value !== 'object') return 'null';
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj)
    .sort()
    .filter(key => obj[key] !== undefined)
    .map(key => JSON.stringify(key) + ':' + stableStringify(obj[key]))
    .join(',') + '}';
}

/**
 * replayKeyOf(entry)：只拿「会影响复现」的字段算指纹。
 * 参数故意收 LedgerEntry 而不是任意对象：调用方必须先把记录整理成账本形状，
 * 免得有人把 usage / at 之类的结果字段顺手混进来。
 * 注意 verifyLedger 会用同一个函数重算，两边永远一致。
 */
export function replayKeyOf(entry: LedgerEntry): string {
  return fnv1a64(stableStringify({
    v: entry.v,
    config: entry.config,
    context: entry.context,
    citations: entry.citations,
    tools: entry.tools,
  }));
}

/**
 * contextFingerprint(lines)：给「真正发给模型的上下文」算指纹。
 *
 * 为什么把 role 一起算进去：同样的文字由「用户说的」和「助手说的」
 * 送给模型是完全不同的两件事，少了角色指纹会误判成同一条链路。
 * 每条先单独算一次再拼，是为了让「消息边界」也参与进来 ——
 * 把两条消息合并成一条长文本，不该得到同样的指纹。
 */
export function contextFingerprint(lines: { role: string; text: string }[]): string {
  return fnv1a64(lines.map(l => `${l.role}:${fnv1a64(l.text)}`).join('|'));
}

/**
 * buildLedgerEntry(input)：原料 → 一条可导出、可校验的账本。
 *
 * 做三件事：
 *   ① 把 contextLines 压成 char 数与 fingerprint，随后彻底丢弃文本；
 *   ② 补齐 v 与 at 等固定字段；
 *   ③ 用 replayKeyOf 算出指纹并写进结果。
 * 纯函数：同样输入永远得到同样的输出（除了调用方自己传的 id / at）。
 */
export function buildLedgerEntry(input: LedgerInput): LedgerEntry {
  const context: LedgerContext = {
    kept: input.contextLines.length,
    dropped: input.dropped,
    pinned: input.pinned,
    chars: input.contextLines.reduce((sum, line) => sum + line.text.length, 0),
    fingerprint: contextFingerprint(input.contextLines),
  };
  const entry: LedgerEntry = {
    v: LEDGER_VERSION,
    id: input.id,
    at: input.at,
    config: input.config,
    context,
    citations: input.citations,
    tools: input.tools,
    replayKey: '', // 先占位，下一行用完整对象重算后覆盖
    ...(input.usage ? { usage: input.usage } : {}),
    ...(input.fallbackFrom ? { fallbackFrom: input.fallbackFrom } : {}),
  };
  entry.replayKey = replayKeyOf(entry);
  return entry;
}

/**
 * verifyLedger(entry)：重算指纹，判断这条账本是否完整可信。
 * 界面拿到损坏 / 被改过的 localStorage 数据时，会据此明确标「记录不完整」，
 * 而不是拿一份对不上的配置去假装复现。
 */
export function verifyLedger(entry: LedgerEntry): boolean {
  return entry.v === LEDGER_VERSION && replayKeyOf(entry) === entry.replayKey;
}

/** 类型守卫：是不是一个普通对象（数组和 null 都不算） */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** 宽松取数字：拿不到合法数字就回退，保证界面不会显示 NaN */
function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
/** 宽松取字符串：不合法就回退空串 */
function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * parseLedgerEvidence(raw)：把任意来源的数据安全地变成 LedgerEntry。
 *
 * 【为什么必须有这一层】
 * metadata.evidence 来自三个不完全可信的地方：浏览器 localStorage（可能手改过）、
 * 导入的 JSON 文件、以及升级前的老消息（压根没这个字段）。
 * 直接 as LedgerEntry 断言，界面一读 entry.config.model 就可能崩掉整个页面。
 * 这里逐字段挑出需要的值、类型不对就回退，并且**只保留白名单字段**，
 * 顺带挡掉伪造数据里塞进来的大对象。
 *
 * 它只负责「形状安全」，不负责指纹是否正确 —— 那是 verifyLedger 的事。
 * 认不出的版本直接返回 null，以后升级格式时界面自然不显示旧账本。
 */
export function parseLedgerEvidence(raw: unknown): LedgerEntry | null {
  if (!isRecord(raw) || raw.v !== LEDGER_VERSION) return null;
  if (typeof raw.id !== 'string' || typeof raw.replayKey !== 'string') return null;
  if (!/^[0-9a-f]{16}$/.test(raw.replayKey)) return null;
  if (!isRecord(raw.config) || !isRecord(raw.context) || !isRecord(raw.tools)) return null;

  const cfg = raw.config;
  const ctx = raw.context;
  const tools = raw.tools;

  // 命中清单逐项清洗：坏项直接丢，matched 只留字符串
  const citations: LedgerCitation[] = Array.isArray(raw.citations)
    ? raw.citations.filter(isRecord).map(item => ({
        id: str(item.id),
        title: str(item.title),
        score: num(item.score),
        matched: Array.isArray(item.matched) ? item.matched.filter((x): x is string => typeof x === 'string') : [],
      }))
    : [];

  // 用量是可选的：三个字段都不是数字就整块不返回，避免显示一堆 0
  const usageRaw = isRecord(raw.usage) ? raw.usage : null;
  const usage: LedgerUsage | undefined = usageRaw
    ? {
        ...(typeof usageRaw.inputTokens === 'number' ? { inputTokens: usageRaw.inputTokens } : {}),
        ...(typeof usageRaw.outputTokens === 'number' ? { outputTokens: usageRaw.outputTokens } : {}),
        ...(typeof usageRaw.totalTokens === 'number' ? { totalTokens: usageRaw.totalTokens } : {}),
      }
    : undefined;

  return {
    v: LEDGER_VERSION,
    id: raw.id,
    at: num(raw.at),
    config: {
      model: str(cfg.model),
      preset: str(cfg.preset),
      research: cfg.research === true,
      contextBudget: num(cfg.contextBudget),
      toolBudget: num(cfg.toolBudget),
      maxSteps: num(cfg.maxSteps),
      timeoutMs: num(cfg.timeoutMs),
    },
    context: {
      kept: num(ctx.kept),
      dropped: num(ctx.dropped),
      pinned: num(ctx.pinned),
      chars: num(ctx.chars),
      fingerprint: str(ctx.fingerprint),
    },
    citations,
    tools: {
      toolCalls: num(tools.toolCalls),
      webSearch: num(tools.webSearch),
      webFetch: num(tools.webFetch),
      fetchedChars: num(tools.fetchedChars),
      blocked: num(tools.blocked),
      budget: num(tools.budget),
      research: tools.research === true,
    },
    ...(usage ? { usage } : {}),
    ...(typeof raw.fallbackFrom === 'string' ? { fallbackFrom: raw.fallbackFrom } : {}),
    replayKey: raw.replayKey,
  };
}

/**
 * replayConfigOf(entry)：把账本里「照着填回去」的界面配置挑出来。
 * 界面上的「按此配置重放」按钮读它：回填模型 / 预设 / 模式后重发同一问题，
 * 才能真正复现链路；这里刻意不返回上下文与正文，问题由当前会话自己提供。
 */
export function replayConfigOf(entry: LedgerEntry): { model: string; preset: string; mode: string } {
  return {
    model: entry.config.model,
    preset: entry.config.preset,
    mode: entry.config.research ? 'research' : 'chat',
  };
}

/** 给界面折叠栏用的一句话摘要。短、不含正文、坏数据也不会抛错 */
export function ledgerSummary(entry: LedgerEntry): string {
  const bits = [
    `指纹 ${entry.replayKey.slice(0, 8)}`,
    entry.config.model || '未知模型',
    entry.config.research ? '深度研究' : '普通聊天',
    `上下文 ${entry.context.kept} 条 / 丢 ${entry.context.dropped} 条`,
    `命中 ${entry.citations.length} 块`,
    `工具 ${entry.tools.toolCalls} 次`,
  ];
  return bits.join(' · ');
}

/**
 * ledgerMarkdown(entry)：把账本拼成导出文档里的一段中文 Markdown。
 *
 * 为什么放在纯逻辑层而不是界面里拼：导出的 .md 和界面折叠栏
 * 必须是同一套字段口径；以后加字段只改这里一处。
 * 时间用 toISOString()（UTC）：导出文件换台电脑打开也不会因本地时区
 * 显示成另一个日期。同样不含任何正文与 API key。
 */
export function ledgerMarkdown(entry: LedgerEntry): string {
  const lines = [
    `### 证据账本 · ${entry.id.slice(0, 8)}`,
    '',
    `- 复现指纹：\`${entry.replayKey}\`（${verifyLedger(entry) ? '校验通过' : '校验失败：记录不完整或已改动'}）`,
    `- 完成时间：${new Date(entry.at).toISOString()}`,
    `- 模型 / 角色 / 模式：${entry.config.model || '—'} / ${entry.config.preset || '通用助手'} / ${entry.config.research ? '深度研究' : '普通聊天'}`,
    `- 上限：上下文 ${entry.config.contextBudget} 字符 · 工具 ${entry.config.toolBudget} 次 · ${entry.config.maxSteps} 步 · 超时 ${entry.config.timeoutMs / 1000} 秒`,
    `- 上下文：发送 ${entry.context.kept} 条，丢弃 ${entry.context.dropped} 条，钉住 ${entry.context.pinned} 条，共 ${entry.context.chars} 字符`,
    `- 输入内容指纹：\`${entry.context.fingerprint}\`（只记指纹，不记正文）`,
    `- 工具：共 ${entry.tools.toolCalls} 次（搜索 ${entry.tools.webSearch} / 抓取 ${entry.tools.webFetch}），读入 ${entry.tools.fetchedChars} 字符，预算挡下 ${entry.tools.blocked} 次`,
  ];
  if (entry.citations.length) {
    lines.push('- 知识库命中：');
    for (const c of entry.citations) {
      lines.push(`  - [${c.id}] ${c.title}（相关度 ${c.score.toFixed(2)}，命中词：${c.matched.join('、') || '—'}）`);
    }
  } else {
    lines.push('- 知识库命中：无');
  }
  if (entry.usage) {
    lines.push(`- 用量：输入 ${entry.usage.inputTokens ?? '—'} / 输出 ${entry.usage.outputTokens ?? '—'} / 合计 ${entry.usage.totalTokens ?? '—'} tokens`);
  }
  if (entry.fallbackFrom) lines.push(`- 自动降级：原本选 ${entry.fallbackFrom}`);
  lines.push(
    '',
    '> 账本只记录配置、统计与指纹，不保存对话正文与密钥。replayKey 为链路指纹：配置与发送上下文一致时相同；',
    '> 在同一会话末尾重发会因历史变长而不同，这是如实反映链路已变，而非账本出错。',
  );
  return lines.join('\n');
}
