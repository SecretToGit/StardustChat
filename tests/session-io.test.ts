/**
 * 文件：tests/session-io.test.ts —— lib/session-io.ts 的单元测试
 *
 * 【怎么跑】npm test（和其它用例一起跑）
 * 【为什么能直接测】只 import 纯函数文件，不起 dev server、不读 .env.local、不花 token。
 * 【这里在验什么】导入 .json 的白名单清洗：坏数据一律挡住，好数据尽量保住。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UIMessage } from 'ai';
import {
  parseSessionImport,
  cleanMessages,
  cleanSessionConfig,
  cleanDraft,
  buildAnchors,
  anchorDomId,
  parseResponseMeta,
  apiPathOf,
  cleanTimeline,
  appendEvent,
  eventLine,
  MAX_EVENTS,
  type TimelineEvent,
  type SessionConfig,
  MAX_ANCHORS,
  ANCHOR_LABEL_CHARS,
  MAX_DRAFT_CHARS,
  MAX_IMPORT_MESSAGES,
  MAX_IMPORT_TEXT_CHARS,
  MAX_IMPORT_TITLE_CHARS,
} from '../lib/session-io.ts';

/** 造一份和 buildJson() 相同形状的标准导出文件 */
function exported(messages: unknown[], title = '我的会话'): string {
  return JSON.stringify({ app: 'StardustChat', title, exportedAt: '2026-12-22T00:00:00.000Z', messages });
}
/** 造一条标准消息 */
const msg = (id: string, role: string, text: string, extra: object = {}) => ({
  id, role, parts: [{ type: 'text', text }], ...extra,
});

// ── parseSessionImport：整份文件的解析 ──────────────────────

test('标准导出文件能原样往返，标题与消息都在', () => {
  const r = parseSessionImport(exported([msg('u1', 'user', '你好'), msg('a1', 'assistant', '嗨')]));
  assert.ok(r);
  assert.equal(r.title, '我的会话');
  assert.equal(r.messages.length, 2);
  assert.equal(r.messages[0].id, 'u1');
  assert.deepEqual(r.messages[0].parts, [{ type: 'text', text: '你好' }]);
});

test('坏 JSON / 非对象 / 缺 messages / 空消息一律返回 null', () => {
  assert.equal(parseSessionImport('{坏'), null);
  assert.equal(parseSessionImport('null'), null);
  assert.equal(parseSessionImport('[]'), null);
  assert.equal(parseSessionImport('{"title":"x"}'), null);
  assert.equal(parseSessionImport(exported([])), null);
  assert.equal(parseSessionImport('{"messages":"不是数组"}'), null);
});

test('标题缺失或超长都有兜底，不会把 undefined 显示到界面', () => {
  assert.equal(parseSessionImport(exported([msg('u', 'user', '问')], ''))?.title, '导入会话');
  const long = '标'.repeat(200);
  const r = parseSessionImport(exported([msg('u', 'user', '问')], long));
  assert.equal(r?.title.length, MAX_IMPORT_TITLE_CHARS);
});

// ── cleanMessages：白名单清洗 ───────────────────────────────

test('不认识的角色、缺 parts、非字符串正文的片段都被丢掉', () => {
  const out = cleanMessages([
    msg('a', 'hacker', '越权'),
    { id: 'b', role: 'user' },
    { id: 'c', role: 'user', parts: [{ type: 'text', text: 123 }] },
    { id: 'd', role: 'user', parts: [{ type: '未知类型', data: 1 }] },
    msg('e', 'assistant', '正常'),
  ]);
  assert.deepEqual(out.map(m => m.id), ['e']);
});

test('data-roundtable / 工具片段与 metadata 都保住，圆桌消息导入后仍能渲染', () => {
  const out = cleanMessages([
    {
      id: 'rt', role: 'assistant',
      parts: [
        { type: 'step-start' },
        { type: 'data-roundtable', id: 't0', data: { index: 0, text: '发言' } },
        { type: 'tool-webSearch', toolCallId: 'c1', state: 'output-available', output: '结果' },
      ],
      metadata: { pinned: true, evidence: { id: 'ev1', replayKey: 'abc' } },
    },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].parts.length, 3);
  assert.deepEqual((out[0] as { metadata?: { pinned?: boolean } }).metadata?.pinned, true);
});

test('重复 id 会被改写，缺 id 会补上，React 的 key 不会撞', () => {
  const out = cleanMessages([
    msg('x', 'user', '一'), { role: 'user', parts: [{ type: 'text', text: '二' }] }, msg('x', 'user', '三'),
  ]);
  assert.equal(out.length, 3);
  assert.equal(new Set(out.map(m => m.id)).size, 3);
  assert.ok(out.every(m => typeof m.id === 'string' && m.id.length > 0));
});

test('条数上限与单段正文截断，坏文件撑不爆界面', () => {
  const many = Array.from({ length: MAX_IMPORT_MESSAGES + 30 }, (_, i) =>
    msg(`m${i}`, 'user', 'x'));
  assert.equal(cleanMessages(many).length, MAX_IMPORT_MESSAGES);
  const long = msg('u', 'user', '字'.repeat(MAX_IMPORT_TEXT_CHARS + 100));
  const out = cleanMessages([long]);
  const part = out[0].parts[0] as { text: string };
  assert.equal(part.text.length, MAX_IMPORT_TEXT_CHARS);
});

test('一条消息最多 50 个片段，数组字段也限长', () => {
  const parts = Array.from({ length: 80 }, (_, i) => ({ type: 'text', text: String(i) }));
  const out = cleanMessages([{ id: 'u', role: 'user', parts }]);
  assert.equal(out[0].parts.length, 50);
});

// ── cleanSessionConfig：每会话配置白名单 ────────────────────

const allowed = ['deepseek', 'tencent', 'compat'];
const cfg: SessionConfig = {
  model: 'deepseek', preset: 'assistant', mode: 'research',
  roundtableOn: true, rtModels: ['deepseek', 'tencent'], rtRounds: 2, rtMode: 'pipeline',
};

test('完整配置原样通过', () => {
  assert.deepEqual(cleanSessionConfig(cfg, allowed), cfg);
});

test('模型已不在可用清单里时整体返回 null，不用半份配置回填', () => {
  assert.equal(cleanSessionConfig({ ...cfg, model: '已下线的厂商' }, allowed), null);
});

test('坏字段 / 缺字段一律返回 null，老会话没有 config 就保持当前配置', () => {
  assert.equal(cleanSessionConfig(undefined, allowed), null);
  assert.equal(cleanSessionConfig(null, allowed), null);
  assert.equal(cleanSessionConfig('不是对象', allowed), null);
  assert.equal(cleanSessionConfig({ ...cfg, mode: '乱写' }, allowed), null);
  assert.equal(cleanSessionConfig({ ...cfg, rtRounds: 99 }, allowed), null);
  assert.equal(cleanSessionConfig({ ...cfg, roundtableOn: 'true' }, allowed), null);
  assert.equal(cleanSessionConfig({ ...cfg, rtModels: '不是数组' }, allowed), null);
});

test('参与模型过滤到可用清单并限长，不会留幽灵代号', () => {
  const r = cleanSessionConfig({ ...cfg, rtModels: ['deepseek', '幽灵', 'tencent', 'compat', '再来'] }, allowed);
  assert.deepEqual(r?.rtModels, ['deepseek', 'tencent', 'compat']);
});

// ── cleanDraft：每会话草稿白名单 ────────────────────────────

test('正常草稿原样返回，一个字都不改', () => {
  const text = '帮我把这段中文润色成正式邮件：\n明天下午的会我可能晚到十分钟';
  assert.equal(cleanDraft(text), text);
});

test('不是字符串一律返回空串，坏数据不会塞进受控输入框', () => {
  assert.equal(cleanDraft(null), '');
  assert.equal(cleanDraft(undefined), '');
  assert.equal(cleanDraft(123), '');
  assert.equal(cleanDraft({ text: '伪装成对象' }), '');
  assert.equal(cleanDraft(['数组']), '');
});

test('超长草稿截断到上限，恢复后由界面 tooLong 提示而不是静默丢字', () => {
  const out = cleanDraft('字'.repeat(MAX_DRAFT_CHARS + 500));
  assert.equal(out.length, MAX_DRAFT_CHARS);
  // 8000 是输入上限，草稿上限更宽：超长内容能完整还给用户自己删
  assert.ok(MAX_DRAFT_CHARS > 8000);
});

// ── buildAnchors：长对话目录 ────────────────────────────────

/** 造一条最小形状的假消息，只为测目录生成；类型断言不会进入运行时 */
const fake = (role: string, text?: string) => ({
  id: 'x', role, parts: text === undefined ? [] : [{ type: 'text', text }],
}) as unknown as UIMessage;

test('只取用户消息生成目录，轮数递增，id 落在消息真实下标上', () => {
  const out = buildAnchors([
    fake('user', '第一轮问题'), fake('assistant', '回答'), fake('user', '第二轮问题'),
  ]);
  assert.deepEqual(out, [
    { id: anchorDomId(0), label: '第一轮问题', round: 1 },
    { id: anchorDomId(2), label: '第二轮问题', round: 2 },
  ]);
});

test('换行与多余空白压成一行，超长文字截断加省略号', () => {
  const out = buildAnchors([fake('user', '  第一行\n\n  第二行   ')]);
  assert.equal(out[0].label, '第一行 第二行');
  const long = buildAnchors([fake('user', '字'.repeat(ANCHOR_LABEL_CHARS + 10))]);
  assert.equal(long[0].label.length, ANCHOR_LABEL_CHARS + 1); // 文字 + 一个省略号
  assert.ok(long[0].label.endsWith('…'));
});

test('没有正文的用户消息给「第 N 轮」兜底，目录项永远点得动', () => {
  const out = buildAnchors([fake('user', '   '), fake('user')]);
  assert.deepEqual(out.map(a => a.label), ['第 1 轮', '第 2 轮']);
});

test('最多 100 项目录，长对话不会渲染一整屏按钮', () => {
  const many = Array.from({ length: MAX_ANCHORS + 20 }, () => fake('user', '问题'));
  const out = buildAnchors(many);
  assert.equal(out.length, MAX_ANCHORS);
  assert.equal(out[MAX_ANCHORS - 1].id, anchorDomId(MAX_ANCHORS - 1));
});

// ── parseResponseMeta：响应头白名单摘要 ──────────────────────

test('完整响应头按白名单读出，时间戳与状态码用传入值', () => {
  const res = new Response(null, {
    status: 200,
    headers: {
      'X-Context-Kept': '3', 'X-Context-Dropped': '2', 'X-Context-Pinned': '1',
      'X-Rag-Hits': '4', 'X-RateLimit-Remaining': '7',
      'X-Evidence-Id': 'ev-123', 'X-Fallback-From': 'deepseek',
    },
  });
  assert.deepEqual(parseResponseMeta(res, 1000), {
    at: 1000, status: 200, kept: 3, dropped: 2, pinned: 1, ragHits: 4,
    rateRemaining: 7, evidenceId: 'ev-123', fallbackFrom: 'deepseek', api: '',
  });
});

test('头缺失 / 坏值一律回退 -1，界面据此显示破折号而不是 0 或 NaN', () => {
  const empty = parseResponseMeta(new Response(null, { status: 429 }), 1);
  assert.equal(empty.status, 429);
  assert.equal(empty.rateRemaining, -1);
  assert.equal(empty.ragHits, -1);
  assert.equal(empty.evidenceId, '');
  const bad = parseResponseMeta(new Response(null, {
    // HTTP 头值只能是 Latin-1 字符，故意写 ASCII 的非数字串来测坏值
    headers: { 'X-Rag-Hits': 'many', 'X-RateLimit-Remaining': '-3', 'X-Context-Kept': '1.5' },
  }), 2);
  assert.deepEqual([bad.ragHits, bad.rateRemaining, bad.kept], [-1, -1, -1]);
});

test('字符串头限长 80，异常长的头不会占满界面', () => {
  const res = new Response(null, { headers: { 'X-Evidence-Id': 'x'.repeat(200) } });
  assert.equal(parseResponseMeta(res, 3).evidenceId.length, 80);
});

// ── 事件时间线 ──────────────────────────────────────────────

/** 造一条完整事件，字段可覆盖，方便下面各例只改关心的那几个 */
const ev = (over: Partial<TimelineEvent> = {}): TimelineEvent => ({
  at: 1000, status: 200, kept: 3, dropped: 1, pinned: 0, ragHits: 2,
  rateRemaining: 8, evidenceId: 'ev-1', fallbackFrom: '', api: '/api/chat', ...over,
});

test('apiPathOf 取请求路径，能去掉查询串、认 URL 对象', () => {
  assert.equal(apiPathOf('/api/chat?x=1'), '/api/chat');
  assert.equal(apiPathOf('/api/roundtable'), '/api/roundtable');
  assert.equal(apiPathOf(new URL('https://example.com/api/chat')), '/api/chat');
  assert.equal(apiPathOf({ url: 'https://example.com/api/chat' }), '');
});

test('cleanTimeline 白名单清洗坏条目、按时间排序并只留最近 20 条', () => {
  assert.deepEqual(cleanTimeline('不是数组'), []);
  const out = cleanTimeline([
    { at: 3000, status: 200, kept: '坏的', api: 'https://外域' },
    null, '字符串', { at: '不是数字', status: 200 },
    ev({ at: 1000 }), ev({ at: 2000, api: '/api/roundtable' }),
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(e => e.at), [1000, 2000, 3000]);
  assert.equal(out[2].kept, -1);       // 坏字段回退 -1，不会显示 NaN
  assert.equal(out[2].api, '');        // 外域地址不接受
  assert.equal(out[1].api, '/api/roundtable');
  const many = Array.from({ length: MAX_EVENTS + 5 }, (_, i) => ev({ at: i }));
  assert.equal(cleanTimeline(many).length, MAX_EVENTS);
});

test('appendEvent 追加但只留最近 20 条，且不改原数组', () => {
  const list = [ev({ at: 1 })];
  const next = appendEvent(list, ev({ at: 2 }));
  assert.equal(list.length, 1);
  assert.deepEqual(next.map(e => e.at), [1, 2]);
  const full = Array.from({ length: MAX_EVENTS }, (_, i) => ev({ at: i }));
  const rolled = appendEvent(full, ev({ at: 999 }));
  assert.equal(rolled.length, MAX_EVENTS);
  assert.equal(rolled[0].at, 1);       // 丢的是最旧的第 0 条
  assert.equal(rolled[MAX_EVENTS - 1].at, 999);
});

test('eventLine 只写服务端明确给的数字，缺失项显示破折号', () => {
  assert.equal(
    eventLine(ev()),
    '/api/chat 200 · 发 3 / 丢 1 · 钉 0 · RAG 2 · 限流余 8 · 证据 ev-1',
  );
  const blank = ev({ kept: -1, ragHits: -1, rateRemaining: -1, evidenceId: '', fallbackFrom: 'deepseek', api: '' });
  assert.equal(
    eventLine(blank),
    '未知接口 200 · 发 — / 丢 1 · 钉 0 · RAG — · 限流余 — · 降级自 deepseek',
  );
});
