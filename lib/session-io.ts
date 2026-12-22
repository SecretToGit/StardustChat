/**
 * ============================================================
 * 文件：lib/session-io.ts —— 会话导入 / 配置 / 锚点 / 事件的纯逻辑层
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
function cleanPart(raw: unknown): Record<string, unknown> | null {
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
    if (typeof value === 'string') out[key] = value.slice(0, MAX_IMPORT_TEXT_CHARS);
    else if (value === null || typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (Array.isArray(value)) out[key] = value.slice(0, MAX_IMPORT_PARTS);
    else if (typeof value === 'object') out[key] = value; // metadata / data 等嵌套对象原样保留
  }
  return out;
}

/**
 * cleanMessages(raw, max)：把导入的 messages 数组逐条清洗。
 * 三件事：条数上限、id 去重（React 的 key 不能重复）、角色与 parts 白名单。
 * 缺 id 时按位置补一个稳定的 imported-N，避免渲染报错。
 */
export function cleanMessages(raw: unknown, max = MAX_IMPORT_MESSAGES): UIMessage[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: UIMessage[] = [];
  for (let i = 0; i < raw.length && out.length < max; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const m = item as Record<string, unknown>;
    if (typeof m.role !== 'string' || !ROLES.has(m.role)) continue;
    if (!Array.isArray(m.parts)) continue;
    const parts = m.parts.slice(0, MAX_IMPORT_PARTS)
      .map(cleanPart)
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
export function parseSessionImport(text: string): SessionImport | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const messages = cleanMessages(obj.messages);
  if (messages.length === 0) return null;
  const title = limitedString(obj.title, MAX_IMPORT_TITLE_CHARS)?.trim() || '导入会话';
  return { title, messages };
}
