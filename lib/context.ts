/**
 * ============================================================
 * 文件：lib/context.ts —— 上下文预算的「唯一算法源」
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 聊天时不能把「从开天辟地到现在的所有对话」每次都整包发给模型：
 * 一是模型有上下文长度上限，二是发得越多花的 token 越多。
 * 所以服务端在发送前会「从最新一条往回数，装到预算用完为止」，
 * 更早的消息就被悄悄丢掉，这个动作叫「上下文裁剪」。
 * 本文件就负责这套裁剪算法，以及用同一套算法做「发送前预演」。
 *
 * 【为什么要单独抽成一个文件】
 * 之前算法写在 app/api/chat/route.ts 里，只有服务端能用。
 * 接下来要做的「上下文预算预演」是：用户点发送之前，界面就告诉他
 * 「这几条会保留、那几条会被丢掉、大概花多少 token」。
 * 如果前端自己再抄一遍裁剪，两边规则只要差一点，界面显示的就是假数字。
 * 所以放进一个「纯函数模块」：不读环境变量、不碰网络、不碰文件，
 * 服务端和浏览器 import 同一份，看到的永远一致。
 *
 * 【什么叫纯函数】
 * 同样的输入永远得到同样的输出，且不产生副作用（不改外部状态、不发请求）。
 * 好处是特别好测：tests/context.test.ts 直接喂数组就能验规则，
 * 不用起服务、不用配 key、不花一分钱。
 */

// type UIMessage 是 AI SDK 定义的「一条消息」的类型。
// 用 `import type` 而不是普通 import：类型只在编译期存在，
// 打包时这一行会被完全擦掉，浏览器端不会因此引入服务端代码。
import type { UIMessage } from 'ai';

/**
 * MAX_CONTEXT_CHARS：默认预算，单位是「字符数」而不是 token。
 * 为什么用字符：字符数不需要分词器，前端和服务端算出来必然一样，
 * 适合「预演」这种要求两边绝对一致的显示。token 只在最后做粗略估算。
 */
export const MAX_CONTEXT_CHARS = 12_000;

/**
 * 【钉住历史】的两道成本防线。
 * 钉住的消息会「无视预算、优先保留」，等于给用户一个绕过裁剪的开关，
 * 所以必须在纯逻辑层自己限死，不能指望客户端守规矩（请求体可以伪造）：
 *   MAX_PINNED_MESSAGES 最多生效 8 条；
 *   PINNED_CHAR_LIMIT   生效的钉住消息合计最多 6000 字符。
 * 两条都从「较新的消息」往回生效，更早的钉住标记自动忽略。
 */
export const MAX_PINNED_MESSAGES = 8;
export const PINNED_CHAR_LIMIT = 6_000;

/**
 * textOf(message)：把一条消息里的纯文本拼成一个字符串。
 * 为什么遍历 parts：AI SDK 7 的消息没有 .content 字段，
 * 文本分散在 parts 数组里，还混着工具调用、文件等非文本片段。
 * 非文本片段不占这里的预算，所以用空字符串 '' 代替它们。
 */
export function textOf(message: UIMessage): string {
  return message.parts
    .map(part => (part.type === 'text' ? part.text : ''))
    .join('');
}

/**
 * isPinned(message)：这条消息有没有被用户「钉住」。
 * 钉住标记放在消息自己的 metadata.pinned 里，随消息一起存 localStorage、
 * 一起发给服务端，所以不需要额外的请求体字段，也不会在切换会话时丢。
 *
 * 为什么用 as 断言：UIMessage 的 metadata 类型默认是 unknown，
 * 而本项目给它贴了自定义的 ChatMetadata（见 app/page.tsx）。
 * 纯逻辑模块不该依赖页面里的类型，运行时只做一次宽松的属性读取即可；
 * metadata 不是对象时 ?. 也不会抛错，读出来是 undefined → false。
 */
export function isPinned(message: UIMessage): boolean {
  const meta = message.metadata as { pinned?: boolean } | undefined;
  return meta?.pinned === true;
}

/**
 * pinnedIdsOf(messages)：算出「本次真正生效」的钉住消息 id 集合。
 * 从最新往回收集，边收边累计字符，任一上限触顶就停 ——
 * 于是较新的钉住优先，更早的标记自动失效。
 * 这是服务端也走的一道防线，客户端伪造再多 pinned 也撑不爆上下文。
 */
function pinnedIdsOf(
  messages: UIMessage[],
  maxMessages = MAX_PINNED_MESSAGES,
  charLimit = PINNED_CHAR_LIMIT,
): Set<string> {
  const ids = new Set<string>();
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!isPinned(m)) continue;
    const len = textOf(m).length;
    if (ids.size >= maxMessages || chars + len > charLimit) break;
    ids.add(m.id);
    chars += len;
  }
  return ids;
}

/**
 * truncate(messages, budget)：从最新一条往回保留，超预算就停；
 * 被「钉住」的消息无视预算优先保留。
 *
 * 【budget 参数是干什么的】
 * 原来写死用 MAX_CONTEXT_CHARS（12000 字符）。改成可传参、默认还是 12000，
 * 所以现在的普通聊天完全不受影响。以后做「多模型圆桌讨论」时，
 * 多个 AI 的发言会拼成很长的历史，可以按「轮」传一个不同的预算进来。
 * 它不是空壳参数 —— 下面两处 if 真的在用 budget 做判断。
 *
 * 【钉住怎么生效】
 * 循环里 mustKeep=true 时，两个「超预算就 break」的判断都跳过，
 * 于是钉住的旧消息能穿过预算线被保留；它占的字符仍累计进 chars，
 * 之后更早的普通消息就会因超预算被挡掉 —— 这正是「优先保留」的含义。
 * 没有钉住标记时 mustKeep 恒为 false，算法与加钉住之前逐行一致。
 *
 * 【为什么要保证第一条不是 assistant】
 * 裁剪可能刚好把某轮的用户问题切掉，只留下半截 AI 回答。
 * 模型看到「一上来就是 assistant 发言」会很困惑甚至报错，
 * 所以最后用 while 把开头非 user 的消息继续丢掉。
 * 注意：钉住只是「优先保留」，若某条钉住的 assistant 恰好落在开头，
 * 仍会被这条规则剔除（保证发给模型的历史合法），界面会如实显示它未生效。
 *
 * 【单条就超预算怎么办】
 * `if (!mustKeep && next > budget && kept.length > 0) break` 里
 * kept.length > 0 这个条件，保证「最新一条哪怕自己就超预算」也至少被保留一次
 * （否则会返回空数组，什么都发不出去）。随后的 break 立刻停，不再往回装。
 */
export function truncate(
  messages: UIMessage[],
  budget = MAX_CONTEXT_CHARS,
  maxPinned = MAX_PINNED_MESSAGES,
  pinnedChars = PINNED_CHAR_LIMIT,
): UIMessage[] {
  const pinned = pinnedIdsOf(messages, maxPinned, pinnedChars);
  const kept: UIMessage[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const mustKeep = pinned.has(m.id);
    const next = chars + textOf(m).length;
    if (!mustKeep && next > budget && kept.length > 0) break;
    kept.unshift(m);
    chars = next;
    if (!mustKeep && next > budget) break;
  }
  while (kept.length > 0 && kept[0].role !== 'user') kept.shift();
  return kept;
}

/**
 * ContextPreview：预演结果的数据结构。
 * 只描述「将会发生什么」，不包含任何模型调用结果。
 */
export type ContextPreview = {
  /** 会被真正发送给模型的消息，顺序与原始对话一致 */
  kept: UIMessage[];
  /** 会被丢掉的消息，顺序与原始对话一致 */
  dropped: UIMessage[];
  /** 保留部分的字符数 */
  keptChars: number;
  /** 被丢掉部分的字符数 */
  droppedChars: number;
  /** 本次使用的预算（字符数） */
  budget: number;
  /** 粗略估算的 token 数，仅用于界面提示 */
  estimatedTokens: number;
  /** 被标记钉住、且真的被保留下来的条数 */
  pinnedKept: number;
  /** 被标记钉住、但没生效的条数（超出上限 / 开头孤立 assistant 被剔除） */
  pinnedDropped: number;
};

/**
 * estimateTokens(chars)：极粗的 token 估算。
 * 中文大约 1 字 ≈ 1 token，英文大约 4 字符 ≈ 1 token，
 * 中英混合差异很大，这里统一按「2 个字符 ≈ 1 token」取一个居中近似值。
 * 它只用来在界面上给个数量级提示，绝不拿去计费或做限制；
 * 真实用量由模型在 messageMetadata.usage 里返回。
 */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 2);
}

/**
 * previewContext(messages, budget)：只算不改，返回预演报告。
 * 关键是它直接调用上面同一个 truncate()，
 * 所以界面上说的「保留 / 丢弃」和服务端真发的完全一致，
 * 而不是前端按自己的规则猜一遍。
 *
 * 为什么用 kept.includes(m) 判断谁被丢了：
 * truncate() 只是从原数组里挑元素、没有克隆对象，
 * 所以用「对象是不是同一个」比较最准，也不依赖消息 id 是否唯一。
 */
export function previewContext(
  messages: UIMessage[],
  budget = MAX_CONTEXT_CHARS,
  maxPinned = MAX_PINNED_MESSAGES,
  pinnedChars = PINNED_CHAR_LIMIT,
): ContextPreview {
  const kept = truncate(messages, budget, maxPinned, pinnedChars);
  const dropped = messages.filter(m => !kept.includes(m));
  const keptChars = kept.reduce((sum, m) => sum + textOf(m).length, 0);
  const droppedChars = dropped.reduce((sum, m) => sum + textOf(m).length, 0);
  // 钉住统计：标记总数减去真正留下来的，就是「没生效」的条数。
  // 界面据此提示用户「有 N 条钉住未生效」，避免以为钉了就一定发得出去。
  const pinnedTotal = messages.filter(isPinned).length;
  const pinnedKept = kept.filter(isPinned).length;
  return {
    kept,
    dropped,
    keptChars,
    droppedChars,
    budget,
    estimatedTokens: estimateTokens(keptChars),
    pinnedKept,
    pinnedDropped: pinnedTotal - pinnedKept,
  };
}
