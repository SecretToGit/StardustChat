/**
 * ============================================================
 * 文件：lib/session-io.ts —— 会话导入 / 配置 / 草稿 / 锚点 / 事件的纯逻辑层
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 一批「零额外请求、不碰主链路」的实用功能，共同点是都要**清洗不可信数据**：
 *   - 导入的 .json 文件（可能被人手改过、也可能是别的应用导出的）
 *   - 每个会话存的配置、草稿、事件记录（localStorage 可被手动篡改）
 * 把这些规则写成纯函数，界面与单元测试 import 同一份，就不会各写各的。
 *
 * 【为什么必须白名单清洗】
 * useChat 的 messages 会直接进 React 渲染、还会被 transport 发回服务端。
 * 如果导入时把整个 JSON 原样塞进去，一个字段写错就可能白屏，
 * 甚至把奇怪的结构发给 /api/chat。所以只保留认识的字段，坏数据宁可丢掉。
 *
 * 【为什么写成纯函数】
 * 不读环境变量、不碰 API key、不发请求、不碰 localStorage（键名除外）。
 * 浏览器 / Node / node:test 都能 import，测试不需要起 dev server。
 */

import type { UIMessage } from 'ai';

/** 导入防线：最多 500 条消息、单段正文 20000 字符、标题 40 字符、单条 50 个片段 */
export const MAX_IMPORT_MESSAGES = 500;
export const MAX_IMPORT_TEXT_CHARS = 20_000;
export const MAX_IMPORT_TITLE_CHARS = 40;
export const MAX_IMPORT_PARTS = 50;

/** 解析成功后的形状：标题 + 清洗过的消息数组 */
export type SessionImport = { title: string; messages: UIMessage[] };

/** 只保留这三种角色。AI SDK 的 UIMessage.role 也正是这三者 */
const ROLES = new Set(['user', 'assistant', 'system']);
/** 片段类型白名单：正文、推理、步骤起点，以及 data- 与 tool- 开头的家族 */
const PART_TYPES = new Set(['text', 'reasoning', 'step-start', 'dynamic-tool']);

/** 把任意值收成「限长的字符串」，不是字符串就返回 null（调用方据此丢弃该片段） */
function limitedString(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null;
  return value.slice(0, limit);
}

/**
 * cleanPart(raw)：清洗一个消息片段。
 * 只认白名单里的 type；text 必须有字符串 text，其它片段保留**浅拷贝**，
 * 并把其中过长的字符串字段截断。JSON.parse 出来的都是纯数据，没有函数，
 * 浅拷贝就够安全，也能保住圆桌的 data-roundtable、工具卡片等片段。
 */
function cleanPart(
  raw: unknown,
  textChars = MAX_IMPORT_TEXT_CHARS,
  partsMax = MAX_IMPORT_PARTS,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const type = typeof p.type === 'string' ? p.type : '';
  const known = PART_TYPES.has(type)
    || type.startsWith('data-')
    || type.startsWith('tool-');
  if (!known) return null;
  if (type === 'text' && typeof p.text !== 'string') return null;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(p)) {
    if (typeof value === 'string') out[key] = value.slice(0, textChars);
    else if (value === null || typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (Array.isArray(value)) out[key] = value.slice(0, partsMax);
    else if (typeof value === 'object') out[key] = value; // metadata / data 等嵌套对象原样保留
  }
  return out;
}

/**
 * cleanMessages(raw, max)：把导入的 messages 数组逐条清洗。
 * 三件事：条数上限、id 去重（React 的 key 不能重复）、角色与 parts 白名单。
 * 缺 id 时按位置补一个稳定的 imported-N，避免渲染报错。
 */
/** 导入清洗的可调参数：四项都对应限制注册表里的「本机界面」项 */
export type ImportLimits = {
  messages?: number;
  textChars?: number;
  parts?: number;
  titleChars?: number;
};

export function cleanMessages(
  raw: unknown,
  max = MAX_IMPORT_MESSAGES,
  textChars = MAX_IMPORT_TEXT_CHARS,
  partsMax = MAX_IMPORT_PARTS,
): UIMessage[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: UIMessage[] = [];
  for (let i = 0; i < raw.length && out.length < max; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const m = item as Record<string, unknown>;
    if (typeof m.role !== 'string' || !ROLES.has(m.role)) continue;
    if (!Array.isArray(m.parts)) continue;
    const parts = m.parts.slice(0, partsMax)
      .map(p => cleanPart(p, textChars, partsMax))
      .filter((p): p is Record<string, unknown> => p !== null);
    if (parts.length === 0) continue;
    let id = limitedString(m.id, 80) ?? '';
    if (!id || seen.has(id)) id = `imported-${i}`;
    let suffix = 1;
    while (seen.has(id)) id = `imported-${i}-${suffix++}`;
    seen.add(id);
    const message: Record<string, unknown> = { id, role: m.role, parts };
    // metadata 里装着钉住标记、证据账本、用量等，必须跟着消息一起回来。
    // 只要求是普通对象；各组件本来就用自己的解析器再清洗一遍（见 evidence.tsx）。
    if (m.metadata && typeof m.metadata === 'object' && !Array.isArray(m.metadata)) {
      message.metadata = m.metadata;
    }
    out.push(message as unknown as UIMessage);
  }
  return out;
}

/**
 * parseSessionImport(text)：解析「导出 .json」得到的文本，失败一律返回 null。
 *
 * 为什么空消息也判失败：空会话导不出文件（导出按钮本来就禁用），
 * 导入一份空文件没有任何意义，还会在侧栏凭空多一个会话。
 * 标题缺失 / 超长都有兜底，绝不把 undefined 显示到界面上。
 */
export function parseSessionImport(text: string, lim: ImportLimits = {}): SessionImport | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const messages = cleanMessages(
    obj.messages,
    lim.messages ?? MAX_IMPORT_MESSAGES,
    lim.textChars ?? MAX_IMPORT_TEXT_CHARS,
    lim.parts ?? MAX_IMPORT_PARTS,
  );
  if (messages.length === 0) return null;
  const title = limitedString(obj.title, lim.titleChars ?? MAX_IMPORT_TITLE_CHARS)?.trim() || '导入会话';
  return { title, messages };
}

// ── 每个会话各自的界面配置 ──────────────────────────────────

/**
 * SessionConfig：一次会话「当时用的是哪套配置」。
 * 和 ChatMetadata（挂在**一条消息**上、由服务端回写）不是一回事：
 * 这个挂在**一个会话**上，纯前端 localStorage，记录用户下拉框选了什么。
 * 全部是可选字段的清洗目标值，字段都是基础类型，方便 JSON.stringify 比对。
 */
export type SessionConfig = {
  model: string;
  preset: string;
  mode: 'chat' | 'research';
  roundtableOn: boolean;
  rtModels: string[];
  rtRounds: number;
  rtMode: 'discuss' | 'pipeline';
};

/** 参与模型最多几家，和 lib/roundtable.ts 的 MAX_MODELS 保持一致 */
const MAX_CONFIG_MODELS = 3;

/**
 * cleanSessionConfig(raw, allowed)：把 localStorage 里的配置洗成可信形状。
 *
 * 【为什么要传 allowed】
 * 配置里的模型代号必须还在 /api/models 返回的清单里：某家 key 删了之后，
 * 旧配置指向不存在的厂商会让下拉框显示空白、发请求还会触发降级。
 * 出现过这种「脏」字段时整体返回 null，界面就保持当前配置（老数据兼容），
 * 而不是拿半份配置去回填出一套四不像。
 *
 * 返回 null 不算错误，只表示「这个会话没存过 / 存的配置不可用」。
 */
export function cleanSessionConfig(
  raw: unknown,
  allowed: string[],
  maxRounds = 2,
  maxModels = MAX_CONFIG_MODELS,
): SessionConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const model = limitedString(c.model, 40);
  if (!model || !allowed.includes(model)) return null;
  const preset = limitedString(c.preset, 40);
  if (preset === null) return null;
  if (c.mode !== 'chat' && c.mode !== 'research') return null;
  if (typeof c.roundtableOn !== 'boolean') return null;
  if (!Array.isArray(c.rtModels)) return null;
  if (typeof c.rtRounds !== 'number' || !Number.isInteger(c.rtRounds)
    || c.rtRounds < 1 || c.rtRounds > maxRounds) return null;
  if (c.rtMode !== 'discuss' && c.rtMode !== 'pipeline') return null;
  const rtModels = c.rtModels
    .filter((x): x is string => typeof x === 'string' && allowed.includes(x))
    .slice(0, maxModels);
  return {
    model,
    preset,
    mode: c.mode,
    roundtableOn: c.roundtableOn,
    rtModels,
    rtRounds: c.rtRounds,
    rtMode: c.rtMode,
  };
}

// ── 每个会话各自的输入框草稿 ────────────────────────────────

/**
 * 草稿上限 20000 字符，刻意比输入上限 MAX_INPUT_CHARS = 8000 宽。
 * 理由：用户可能粘贴了一大段还没删完就关了标签；恢复时宁可整段还给他，
 * 由界面已有的 tooLong 提示「超出上限、发不出去」，也不静默砍掉后半段。
 * 20000 同时也是导入正文的限长，能挡住被恶意塞进 localStorage 的超大字符串。
 */
export const MAX_DRAFT_CHARS = 20_000;

/**
 * cleanDraft(raw)：把 localStorage 里的草稿洗成可以直接塞进输入框的字符串。
 *
 * 【为什么返回空串而不是 null】
 * 「没有草稿」和「草稿是空字符串」对输入框来说是同一件事（都清空），
 * 界面拿到结果直接 setInput 即可，不用再判空分支。
 * 只有真正的字符串才接受：万一有人手动把某键改成对象 / 数组 / 数字，
 * 直接塞进 <input value={...}> 会让 React 报「受控组件值类型不对」。
 * 超过上限才 slice 截断，正常长度原样返回，不改动用户输入的一个字。
 */
export function cleanDraft(raw: unknown, max = MAX_DRAFT_CHARS): string {
  if (typeof raw !== 'string') return '';
  return raw.slice(0, max);
}

// ── 长对话的锚点目录 ───────────────────────────────────────

/** 目录里一项：DOM 锚点 id、显示文字、第几轮提问（从 1 开始） */
export type Anchor = { id: string; label: string; round: number };

/** 目录最多 100 项：再长的对话也不用渲染一整屏按钮 */
export const MAX_ANCHORS = 100;
/** 每项目录文字最多 24 字，超了用省略号，保证一行放得下 */
export const ANCHOR_LABEL_CHARS = 24;

/**
 * anchorDomId(index)：一条消息在 DOM 里的锚点 id。
 *
 * 【为什么用下标而不是消息 id】导入的 .json 里 id 可能带空格、中文、引号，
 * 直接拼进 HTML id 会让 getElementById 很难用；下标是纯数字，绝对安全。
 * 同一个会话里 messages 的下标稳定，切回来还是指向同一条消息。
 */
export const anchorDomId = (index: number) => `stardust-anchor-${index}`;

/**
 * buildAnchors(messages)：把「每一轮用户提问」变成可点击的目录项。
 *
 * 【为什么只取 user 消息】目录是给人回头找「我刚才问了什么」用的，
 * 助手回复跟着它那条提问一起看，单独列出来只会让目录翻倍。
 *
 * 【三轮清洗】
 *   ① 只拼 type === 'text' 的片段，工具卡片 / 圆桌 data 片段不算正文；
 *   ② 换行和多余空白压成一个空格，避免目录项被换行撑成好几行；
 *   ③ 截断到 ANCHOR_LABEL_CHARS，纯空白则给「第 N 轮」兜底，
 *      保证每个目录项都有文字、点了都能跳。
 *
 * 泛型 <M> 是为了能直接接 ChatUIMessage（带自定义 metadata 的 UIMessage），
 * 调用方不用做类型断言；函数本身完全不读 metadata。
 */
export function buildAnchors<M>(
  messages: readonly UIMessage<M>[],
  max = MAX_ANCHORS,
  labelChars = ANCHOR_LABEL_CHARS,
): Anchor[] {
  const out: Anchor[] = [];
  let round = 0;
  for (let i = 0; i < messages.length && out.length < max; i++) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    round++;
    const text = m.parts
      .map(p => (p.type === 'text' ? p.text : ''))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    const label = text
      ? text.slice(0, labelChars) + (text.length > labelChars ? '…' : '')
      : `第 ${round} 轮`;
    out.push({ id: anchorDomId(i), label, round });
  }
  return out;
}

// ── 上一轮请求的响应头摘要 ─────────────────────────────────

/**
 * RequestMeta：一轮请求结束后，从响应头里读回来的几个数字/短字符串。
 *
 * 【为什么只存这些】它们全是「可观测的统计」，不含对话正文、不含 API key，
 * 存进 state 或 localStorage 都安全。界面拿来做「发送前一眼」和事件时间线。
 * rateRemaining 用 -1 表示「响应里没有这个头」（比如圆桌接口、429 拦截），
 * 界面据此显示「—」而不是骗人的 0。
 */
export type RequestMeta = {
  at: number;             // 收到响应的时刻（毫秒时间戳）
  status: number;         // HTTP 状态码
  kept: number;           // X-Context-Kept：实际发出去几条历史
  dropped: number;        // X-Context-Dropped：被裁掉几条
  pinned: number;         // X-Context-Pinned：生效的钉住条数
  ragHits: number;        // X-Rag-Hits：本地知识库命中几个块
  rateRemaining: number;  // X-RateLimit-Remaining：限流窗口还剩几次，-1 = 没有这个头
  evidenceId: string;     // X-Evidence-Id：证据账本条目 id
  fallbackFrom: string;   // X-Fallback-From：自动降级前的厂商代号
};

/** 响应头里允许读的白名单；其它头一律不看，避免把无关信息带进界面 */
const META_HEADERS = {
  kept: 'X-Context-Kept',
  dropped: 'X-Context-Dropped',
  pinned: 'X-Context-Pinned',
  ragHits: 'X-Rag-Hits',
  rateRemaining: 'X-RateLimit-Remaining',
  evidenceId: 'X-Evidence-Id',
  fallbackFrom: 'X-Fallback-From',
} as const;

/** headerInt：读一个非负整数头，缺失 / 不是数字 / 负数一律返回 fallback */
function headerInt(headers: Headers, name: string, fallback = -1): number {
  const raw = headers.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return fallback;
  return n;
}

/** headerText：读一个限长短字符串头，防止异常长的头占满界面 */
function headerText(headers: Headers, name: string, limit = 80): string {
  return (headers.get(name) ?? '').slice(0, limit);
}

/**
 * parseResponseMeta(response, now, api)：把一次响应洗成 TimelineEvent。
 *
 * 【为什么还要清洗服务端自己的头】响应头由我们的 /api/chat 写，本该可信，
 * 但中间可能有代理、Service Worker、或将来换成别的后端；按不可信数据对待，
 * 界面就不用自己判空、也不会显示 NaN。
 *
 * api 由 fetch 包装从请求地址里取：/api/chat 还是 /api/roundtable 一目了然。
 * now 允许测试传固定值，默认 Date.now()；只在事件回调里调用，不在渲染期，
 * 所以不会触发 react-hooks/purity 规则。
 */
export function parseResponseMeta(response: Response, now = Date.now(), api = ''): TimelineEvent {
  const h = response.headers;
  return {
    at: now,
    status: response.status,
    kept: headerInt(h, META_HEADERS.kept),
    dropped: headerInt(h, META_HEADERS.dropped),
    pinned: headerInt(h, META_HEADERS.pinned),
    ragHits: headerInt(h, META_HEADERS.ragHits),
    rateRemaining: headerInt(h, META_HEADERS.rateRemaining),
    evidenceId: headerText(h, META_HEADERS.evidenceId),
    fallbackFrom: headerText(h, META_HEADERS.fallbackFrom),
    api: cleanApi(api),
  };
}

// ── 事件时间线（排障用）─────────────────────────────────────

/**
 * TimelineEvent：一条「刚才那次请求发生了什么」的记录，比 RequestMeta 多一个 api。
 * api 用来区分 /api/chat 和 /api/roundtable：圆桌接口不写上面那些 X- 头，
 * 时间线里一眼能看出「这条没有裁剪数据」是正常改道，不是服务端坏了。
 */
export type TimelineEvent = RequestMeta & { api: string };

/** 最多留最近 20 条：排障够用，又不会让 localStorage 无限长大 */
export const MAX_EVENTS = 20;

/**
 * apiPathOf(input)：从 fetch 的第一个参数里取出请求路径。
 * 查过 AI SDK 源码：HttpChatTransport 调 fetch(api, init)，api 是字符串
 * （'/api/chat' 或改道后的 '/api/roundtable'），所以主分支就是字符串。
 * 顺手去掉查询串；万一将来传 URL 对象也能取 pathname；其它形状回退空串，
 * 由 cleanApi 再兜一层，界面最多显示「未知接口」，不会崩。
 */
export function apiPathOf(input: unknown): string {
  if (typeof input === 'string') return input.split('?')[0];
  if (input instanceof URL) return input.pathname;
  return '';
}

/** cleanApi：只接受以 / 开头的短路径，其它（整条 URL、外域地址）一律回退空串 */
function cleanApi(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return '';
  return raw.slice(0, 80);
}

/** numOrMinus：把任意值收成非负整数，坏值回退 -1（界面显示破折号） */
function numOrMinus(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : -1;
}

/**
 * cleanTimeline(raw)：把 localStorage 里的事件数组洗成可信列表。
 *
 * 【为什么要清洗】localStorage 能被手动改，也可能残留旧版本格式；
 * 事件要直接进 React 渲染，字段类型不对就会白屏或显示 NaN。
 * 只保留白名单字段、丢掉坏条目、按时间升序排好、截最近 MAX_EVENTS 条。
 */
export function cleanTimeline(raw: unknown, max = MAX_EVENTS): TimelineEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: TimelineEvent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const e = item as Record<string, unknown>;
    if (typeof e.at !== 'number' || !Number.isFinite(e.at)) continue;
    if (typeof e.status !== 'number' || !Number.isInteger(e.status)) continue;
    out.push({
      at: e.at,
      status: e.status,
      kept: numOrMinus(e.kept),
      dropped: numOrMinus(e.dropped),
      pinned: numOrMinus(e.pinned),
      ragHits: numOrMinus(e.ragHits),
      rateRemaining: numOrMinus(e.rateRemaining),
      evidenceId: limitedString(e.evidenceId, 80) ?? '',
      fallbackFrom: limitedString(e.fallbackFrom, 80) ?? '',
      api: cleanApi(e.api),
    });
  }
  out.sort((a, b) => a.at - b.at);
  return out.slice(-max);
}

/**
 * appendEvent(list, event)：追加一条并只保留最近 MAX_EVENTS 条。
 * slice(-N) 取末尾 N 项：事件本来就按时间追加，等价于「丢最旧的」。
 * 返回新数组而不是改原数组，配合 setEvents(prev => ...) 的函数式更新。
 */
export function appendEvent(list: TimelineEvent[], event: TimelineEvent, max = MAX_EVENTS): TimelineEvent[] {
  return [...list, event].slice(-max);
}

/** 把 -1 显示成破折号，其余原样转成字符串 */
function showNum(n: number): string {
  return n < 0 ? '—' : String(n);
}

/**
 * eventLine(e)：把一条事件压成侧栏里的一行中文，纯函数便于单测。
 *
 * 只写「服务端明确告诉我们的」东西：状态码、真实发出/丢弃条数、钉住、
 * RAG 命中、限流剩余、证据 id、降级来源。没有的头显示破折号，不猜、不编。
 * 时间由组件单独格式化（本地时区），让这个函数保持完全确定、可测。
 */
export function eventLine(e: TimelineEvent): string {
  const bits = [
    `${e.api || '未知接口'} ${e.status}`,
    `发 ${showNum(e.kept)} / 丢 ${showNum(e.dropped)}`,
    `钉 ${showNum(e.pinned)}`,
    `RAG ${showNum(e.ragHits)}`,
    `限流余 ${showNum(e.rateRemaining)}`,
  ];
  if (e.evidenceId) bits.push(`证据 ${e.evidenceId}`);
  if (e.fallbackFrom) bits.push(`降级自 ${e.fallbackFrom}`);
  return bits.join(' · ');
}
