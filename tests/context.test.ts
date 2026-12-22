/**
 * 文件：tests/context.test.ts —— 上下文裁剪与预算预演的单元测试
 *
 * 【怎么跑】npm test
 * 【为什么这些测试不花钱】lib/context.ts 是纯函数：不联网、不读 key、
 *   不起 Next 服务。直接喂一个消息数组，就能验「谁被保留、谁被丢掉」。
 * 【为什么重要】界面上的预演和服务端真发的裁剪共用同一份 truncate()，
 *   这里把规则钉死，以后改算法时两边一起被验到，不会出现界面显示假数字。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  textOf,
  truncate,
  previewContext,
  estimateTokens,
  isPinned,
  MAX_CONTEXT_CHARS,
  MAX_PINNED_MESSAGES,
  PINNED_CHAR_LIMIT,
} from '../lib/context.ts';
import type { UIMessage } from 'ai';

/** 造一条最小合法消息：id 用来认人，role 区分用户/助手，parts 装文本 */
function msg(id: string, role: 'user' | 'assistant', text: string): UIMessage {
  return { id, role, parts: [{ type: 'text', text }] };
}

/** 造一条带「钉住」标记的消息：标记放在 metadata 里，随消息一起走 */
function pinnedMsg(id: string, role: 'user' | 'assistant', text: string): UIMessage {
  return { id, role, parts: [{ type: 'text', text }], metadata: { pinned: true } };
}

/** 取 id 数组，方便断言「保留了哪几条、顺序对不对」 */
function ids(messages: UIMessage[]): string[] {
  return messages.map(m => m.id);
}

test('预算够用时全部保留，且顺序与原始对话一致', () => {
  const all = [msg('a', 'user', '你好'), msg('b', 'assistant', '嗨'), msg('c', 'user', '再问一句')];
  assert.deepEqual(ids(truncate(all)), ['a', 'b', 'c']);
  assert.equal(MAX_CONTEXT_CHARS, 12_000);
});

test('超预算时从最旧的一条开始丢，最新的必须留下', () => {
  const all = [
    msg('a', 'user', 'x'.repeat(5)),
    msg('b', 'assistant', 'y'.repeat(5)),
    msg('c', 'user', 'z'.repeat(5)),
  ];
  // 预算 11：从后往前装 c(5) + b(5) = 10，再装 a 会到 15 超限，得到 [b, c]；
  // 但 b 是 assistant、开头不能是孤立回复，会被 while 继续剔除，最终只剩 c。
  assert.deepEqual(ids(truncate(all, 11)), ['c']);
});

test('裁剪后开头若是孤立的 assistant 回复，继续丢到出现 user 为止', () => {
  const all = [msg('a', 'user', 'old'), msg('b', 'assistant', 'mid'), msg('c', 'user', 'new')];
  // 预算 6：只够 c(3) + b(3) = 6，得到 [b, c]；b 是 assistant，被 while 剔除
  assert.deepEqual(ids(truncate(all, 6)), ['c']);
});

test('最新一条自己就超预算，也至少保留它一条（不能返回空）', () => {
  const all = [msg('a', 'user', 'old'), msg('b', 'user', 'x'.repeat(100))];
  assert.deepEqual(ids(truncate(all, 10)), ['b']);
});

test('空数组返回空数组；全是 assistant 时返回空数组', () => {
  assert.deepEqual(truncate([]), []);
  assert.deepEqual(truncate([msg('a', 'assistant', '只有回答')]), []);
});

test('非文本片段不占预算', () => {
  // 造一条带「工具片段」的消息，文本只有 2 个字符
  const mixed: UIMessage = {
    id: 'm',
    role: 'assistant',
    parts: [
      { type: 'step-start' },
      { type: 'text', text: 'ok' },
    ],
  };
  assert.equal(textOf(mixed), 'ok');
  const all = [msg('a', 'user', '12345'), mixed];
  assert.deepEqual(ids(truncate(all, 7)), ['a', 'm']);
});

test('budget 参数生效：越小丢得越多', () => {
  const all = [msg('a', 'user', '111'), msg('b', 'assistant', '222'), msg('c', 'user', '333')];
  assert.deepEqual(ids(truncate(all, 9)), ['a', 'b', 'c']);
  assert.deepEqual(ids(truncate(all, 6)), ['c']);
});

test('estimateTokens 只做粗略估算：0 字符 0 token，向上取整', () => {
  assert.equal(estimateTokens(0), 0);
  assert.equal(estimateTokens(1), 1);
  assert.equal(estimateTokens(9), 5);
});

test('previewContext 的 kept 与 truncate 完全一致，dropped 保持原顺序', () => {
  const all = [
    msg('a', 'user', 'x'.repeat(5)),
    msg('b', 'assistant', 'y'.repeat(5)),
    msg('c', 'user', 'z'.repeat(5)),
  ];
  const preview = previewContext(all, 11);
  assert.deepEqual(ids(preview.kept), ids(truncate(all, 11)));
  // a 因超预算被丢、b 因「开头不能是孤立 assistant」被丢，都算 dropped，
  // 且按原始对话顺序排列，界面上才能照顺序展示「哪几条没被发出去」。
  assert.deepEqual(ids(preview.dropped), ['a', 'b']);
  assert.equal(preview.keptChars, 5);
  assert.equal(preview.droppedChars, 10);
  assert.equal(preview.budget, 11);
  assert.equal(preview.estimatedTokens, 3);
});

test('previewContext 不改动传入的原数组（纯函数，无副作用）', () => {
  const all = [msg('a', 'user', 'x'.repeat(20)), msg('b', 'user', 'y')];
  const before = ids(all);
  previewContext(all, 5);
  assert.deepEqual(ids(all), before);
});

test('默认预算下短对话全部保留，dropped 为空', () => {
  const preview = previewContext([msg('a', 'user', '你好'), msg('b', 'assistant', '嗨')]);
  assert.equal(preview.budget, MAX_CONTEXT_CHARS);
  assert.deepEqual(ids(preview.dropped), []);
  assert.equal(preview.keptChars, 3);
});

test('预演要补上「本轮输入」那条假想消息：它会挤掉更早的历史', () => {
  // 界面在发送前会用 [...messages, 假想的本轮用户消息] 调用 previewContext，
  // 因为服务端收到的 messages 同样包含本轮问题。这里模拟的就是那个构造方式。
  const history = [msg('a', 'user', 'x'.repeat(5)), msg('b', 'assistant', 'y'.repeat(5))];
  const draft: UIMessage = {
    id: '__draft__',
    role: 'user',
    parts: [{ type: 'text', text: 'z'.repeat(5) }],
  };
  const before = previewContext(history, 11);
  const after = previewContext([...history, draft], 11);
  // 不加草稿：10 字符，两条都在
  assert.deepEqual(ids(before.kept), ['a', 'b']);
  // 加了草稿：从后往前装 5+5=10，再装 a 会到 15 超限；
  // 开头的 b 是孤立 assistant 又被剔除，最终只剩本轮问题。
  assert.deepEqual(ids(after.kept), ['__draft__']);
  assert.deepEqual(ids(after.dropped), ['a', 'b']);
  assert.equal(after.keptChars, 5);
});

// ── 以下为「钉住历史」的规则 ─────────────────────────────────

test('isPinned 只认 metadata.pinned === true，其余一律不算', () => {
  assert.equal(isPinned(pinnedMsg('a', 'user', 'x')), true);
  assert.equal(isPinned(msg('b', 'user', 'x')), false);
  assert.equal(isPinned({ id: 'c', role: 'user', parts: [], metadata: { pinned: false } }), false);
  assert.equal(isPinned({ id: 'd', role: 'user', parts: [], metadata: '坏数据' }), false);
});

test('钉住的旧消息穿过预算被保留，普通旧消息照常被挤掉', () => {
  const all = [
    pinnedMsg('a', 'user', 'x'.repeat(5)),
    msg('b', 'assistant', 'y'.repeat(5)),
    msg('c', 'user', 'z'.repeat(5)),
  ];
  // 同样的 11 预算，不钉住时只剩 ['c']（见前面的用例）；
  // 钉住 a 后它无视预算被装进来，最终三条全留（开头 a 是 user，合法）。
  assert.deepEqual(ids(truncate(all, 11)), ['a', 'b', 'c']);
  const preview = previewContext(all, 11);
  assert.equal(preview.pinnedKept, 1);
  assert.equal(preview.pinnedDropped, 0);
});

test('钉住数量上限：只认较新的若干条，更早的标记自动失效', () => {
  // 造 10 条每字符 1 的钉住消息，故意把普通预算压到 3
  const all = Array.from({ length: MAX_PINNED_MESSAGES + 2 }, (_, i) =>
    pinnedMsg(`m${i}`, 'user', 'x'));
  const kept = truncate(all, 3);
  assert.equal(kept.length, MAX_PINNED_MESSAGES);
  // 生效的是较新的 8 条，最旧的 m0 / m1 不在其中
  assert.equal(kept[0].id, 'm2');
  const preview = previewContext(all, 3);
  assert.equal(preview.pinnedKept, MAX_PINNED_MESSAGES);
  assert.equal(preview.pinnedDropped, 2);
});

test('钉住字符上限：合计超过 PINNED_CHAR_LIMIT 就不再收更旧的', () => {
  const len = PINNED_CHAR_LIMIT / 2;   // 两条正好到上限，第三条会被挡
  const all = [
    pinnedMsg('old', 'user', 'x'.repeat(len)),
    pinnedMsg('mid', 'user', 'y'.repeat(len)),
    pinnedMsg('new', 'user', 'z'.repeat(len)),
  ];
  const kept = truncate(all, 100);
  assert.deepEqual(ids(kept), ['mid', 'new']);
  assert.equal(previewContext(all, 100).pinnedDropped, 1);
});

test('钉住的 assistant 落在开头时仍被剔除，并如实记为未生效', () => {
  const all = [pinnedMsg('a', 'assistant', 'x'.repeat(5)), msg('b', 'user', 'z'.repeat(5))];
  assert.deepEqual(ids(truncate(all, 11)), ['b']);
  const preview = previewContext(all, 11);
  assert.equal(preview.pinnedDropped, 1);
  assert.deepEqual(ids(preview.dropped), ['a']);
});

test('回归：显式 pinned=false 与完全没有 metadata 的结果一致', () => {
  const plain = [msg('a', 'user', 'x'.repeat(5)), msg('b', 'user', 'y'.repeat(5))];
  const flagged = [
    { ...plain[0], metadata: { pinned: false } },
    { ...plain[1], metadata: { pinned: false } },
  ];
  assert.deepEqual(ids(truncate(flagged, 6)), ids(truncate(plain, 6)));
});
