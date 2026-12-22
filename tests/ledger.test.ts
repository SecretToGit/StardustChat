/**
 * 文件：tests/ledger.test.ts —— 证据账本纯逻辑的单元测试
 *
 * 跑法：npm test（node --experimental-strip-types --test tests/*.test.ts）
 * 为什么这些用例全部不联网、不配 key：lib/ledger.ts 是纯函数，
 * 喂进去的是普通对象，断言的也是普通对象，所以跑得又快又稳定。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEDGER_VERSION,
  fnv1a64,
  stableStringify,
  contextFingerprint,
  buildLedgerEntry,
  replayKeyOf,
  verifyLedger,
  parseLedgerEvidence,
  replayConfigOf,
  ledgerSummary,
  ledgerMarkdown,
  type LedgerInput,
} from '../lib/ledger.ts';

/** 造一份标准原料，每个用例只改自己关心的那一处 */
function makeInput(overrides: Partial<LedgerInput> = {}): LedgerInput {
  return {
    id: 'req-abc123',
    at: 1_766_400_000_000,
    config: {
      model: 'deepseek',
      preset: 'assistant',
      research: false,
      contextBudget: 12_000,
      toolBudget: 6,
      maxSteps: 5,
      timeoutMs: 25_000,
    },
    contextLines: [
      { role: 'user', text: '什么是指纹账本' },
      { role: 'assistant', text: '一份可校验的运行记录' },
      { role: 'user', text: '再举个例子' },
    ],
    dropped: 2,
    pinned: 1,
    citations: [{ id: 'c1', title: '缓存组件', score: 0.5, matched: ['缓存'] }],
    tools: {
      toolCalls: 1, webSearch: 1, webFetch: 0, fetchedChars: 300,
      blocked: 0, budget: 6, research: false,
    },
    ...overrides,
  };
}

/** 造一条账本，再深拷贝一份，用来验证「顺序 / 结果字段」不影响指纹 */
const entry = (overrides: Partial<LedgerInput> = {}) => buildLedgerEntry(makeInput(overrides));

// ── 指纹与稳定序列化 ─────────────────────────────────

test('fnv1a64 输出固定 16 位十六进制，且同样输入永远同样结果', () => {
  const a = fnv1a64('stardust');
  const b = fnv1a64('stardust');
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{16}$/);
});

test('fnv1a64 对中文、emoji 与英文都能区分，改一个字就不同', () => {
  assert.notEqual(fnv1a64('上下文'), fnv1a64('上下文 '));
  assert.notEqual(fnv1a64('😀'), fnv1a64('😁'));
  assert.notEqual(fnv1a64('abc'), fnv1a64('abd'));
});

test('stableStringify 不受对象键的插入顺序影响', () => {
  assert.equal(
    stableStringify({ model: 'a', preset: 'b' }),
    stableStringify({ preset: 'b', model: 'a' }),
  );
});

test('stableStringify：数组顺序敏感、undefined 字段跳过、非有限数字按 null', () => {
  assert.notEqual(stableStringify([1, 2]), stableStringify([2, 1]));
  assert.equal(stableStringify({ a: 1, b: undefined }), '{"a":1}');
  assert.equal(stableStringify({ a: NaN }), '{"a":null}');
});

test('contextFingerprint 把角色和消息边界都算进去', () => {
  const lines = [{ role: 'user', text: '你好' }, { role: 'assistant', text: '嗨' }];
  assert.equal(contextFingerprint(lines), contextFingerprint([...lines]));
  assert.notEqual(contextFingerprint(lines), contextFingerprint([{ role: 'assistant', text: '你好' }, lines[1]]));
  // 两条消息合并成一条，哪怕文字连起来一样，指纹也必须不同
  assert.notEqual(contextFingerprint(lines), contextFingerprint([{ role: 'user', text: '你好嗨' }]));
});

// ── 构造与指纹范围 ──────────────────────────────────

test('buildLedgerEntry 补齐版本与上下文统计，并且不把正文写进账本', () => {
  const e = entry();
  assert.equal(e.v, LEDGER_VERSION);
  assert.equal(e.context.kept, 3);
  assert.equal(e.context.dropped, 2);
  assert.equal(e.context.pinned, 1);
  // 三条正文分别 7 / 10 / 5 字，合计 22；账本只记字符数，不记正文
  assert.equal(e.context.chars, 7 + 10 + 5);
  assert.equal(e.context.fingerprint, contextFingerprint(makeInput().contextLines));
  assert.match(e.replayKey, /^[0-9a-f]{16}$/);
  const dumped = JSON.stringify(e);
  assert.ok(!dumped.includes('什么是指纹账本'), '账本不该包含用户正文');
  assert.ok(!dumped.includes('可校验的运行记录'), '账本不该包含助手正文');
});

test('replayKey 稳定，且与对象字段顺序无关（经 parse 洗过也一致）', () => {
  const e = entry();
  assert.equal(replayKeyOf(e), e.replayKey);
  const washed = parseLedgerEvidence(JSON.parse(JSON.stringify(e)));
  assert.equal(washed?.replayKey, e.replayKey);
  assert.equal(verifyLedger(washed!), true);
});

test('结果 / 身份字段（usage、at、id、fallbackFrom）不参与复现指纹', () => {
  const base = entry();
  const changed = entry({
    id: 'another-id',
    at: 9_999_999_999_999,
    usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
    fallbackFrom: 'openai',
  });
  assert.equal(changed.replayKey, base.replayKey);
});

test('配置、上下文指纹、命中清单、工具账单任一变化都会改变复现指纹', () => {
  const base = entry();
  const modelChanged = entry({ config: { ...makeInput().config, model: 'tencent' } });
  const researchOn = entry({ config: { ...makeInput().config, research: true } });
  const contextChanged = entry({ contextLines: [{ role: 'user', text: '换了个问题' }] });
  const citationsChanged = entry({ citations: [] });
  const toolsChanged = entry({ tools: { ...makeInput().tools, toolCalls: 4 } });
  for (const other of [modelChanged, researchOn, contextChanged, citationsChanged, toolsChanged]) {
    assert.notEqual(other.replayKey, base.replayKey);
  }
});

test('verifyLedger 能识别被改动的记录', () => {
  const e = entry();
  assert.equal(verifyLedger(e), true);
  assert.equal(verifyLedger({ ...e, config: { ...e.config, preset: 'translate' } }), false);
  assert.equal(verifyLedger({ ...e, replayKey: '0'.repeat(16) }), false);
  assert.equal(verifyLedger({ ...e, v: 999 }), false);
});

// ── 安全解析 ────────────────────────────────────────

test('parseLedgerEvidence 对老消息（无 evidence）与错版本返回 null', () => {
  assert.equal(parseLedgerEvidence(undefined), null);
  assert.equal(parseLedgerEvidence(null), null);
  assert.equal(parseLedgerEvidence('garbage'), null);
  assert.equal(parseLedgerEvidence({ ...entry(), v: 99 }), null);
});

test('parseLedgerEvidence 清洗伪造字段、坏命中项与坏数字', () => {
  const dirty = {
    ...entry(),
    injected: { huge: 'x'.repeat(1000) }, // 白名单之外的字段应被丢掉
    citations: [null, 42, { id: 'c2', title: '有效块', score: 'bad', matched: ['好', 7] }],
    tools: { ...makeInput().tools, toolCalls: 'oops' },
  };
  const clean = parseLedgerEvidence(dirty);
  assert.ok(clean);
  assert.equal('injected' in clean!, false);
  assert.equal(clean!.citations.length, 1);
  assert.deepEqual(clean!.citations[0], { id: 'c2', title: '有效块', score: 0, matched: ['好'] });
  assert.equal(clean!.tools.toolCalls, 0);
  assert.equal(clean!.context.kept, 3); // 合法字段原样保留
});

test('parseLedgerEvidence 遇到结构缺件时返回 null，不抛异常', () => {
  assert.equal(parseLedgerEvidence({ v: LEDGER_VERSION, id: 'x', replayKey: 'a'.repeat(16) }), null);
  assert.equal(parseLedgerEvidence({ ...entry(), replayKey: 'ZZZZ' }), null);
  assert.equal(parseLedgerEvidence({ ...entry(), config: null }), null);
});

// ── 复现配置与导出 ──────────────────────────────────

test('replayConfigOf 把账本翻译成界面可回填的配置', () => {
  assert.deepEqual(replayConfigOf(entry()), { model: 'deepseek', preset: 'assistant', mode: 'chat' });
  assert.equal(replayConfigOf(entry({ config: { ...makeInput().config, research: true } })).mode, 'research');
});

test('ledgerSummary 是一行短摘要，且不含正文', () => {
  const s = ledgerSummary(entry());
  assert.ok(s.includes('deepseek') && s.includes('工具 1 次'));
  assert.ok(!s.includes('什么是指纹账本'));
});

test('ledgerMarkdown 含关键字段、标注校验结果、且不泄露正文', () => {
  const md = ledgerMarkdown(entry());
  for (const word of ['证据账本', '复现指纹', '校验通过', 'deepseek', '上下文', '知识库命中', '输入内容指纹']) {
    assert.ok(md.includes(word), `导出缺少 ${word}`);
  }
  assert.ok(!md.includes('什么是指纹账本'));
  const broken = { ...entry(), config: { ...entry().config, model: 'changed' } };
  assert.ok(ledgerMarkdown(broken).includes('校验失败'));
});

test('ledgerMarkdown 如实标出降级与命中清单', () => {
  const md = ledgerMarkdown(entry({ fallbackFrom: 'openai' }));
  assert.ok(md.includes('自动降级：原本选 openai'));
  assert.ok(md.includes('[c1] 缓存组件'));
});

test('导出 / 本地存储往返：字段顺序变了、夹了多余字段，账本仍校验通过', () => {
  const e = entry();
  // 模拟 JSON 文件里 key 顺序被打乱、且被塞进白名单外的大对象
  const file = JSON.parse(JSON.stringify({
    ...e,
    config: {
      timeoutMs: e.config.timeoutMs,
      preset: e.config.preset,
      model: e.config.model,
      research: e.config.research,
      maxSteps: e.config.maxSteps,
      toolBudget: e.config.toolBudget,
      contextBudget: e.config.contextBudget,
    },
    unexpected: { big: 'x'.repeat(100) },
  }));
  const restored = parseLedgerEvidence(file);
  assert.ok(restored);
  assert.equal('unexpected' in restored!, false);
  assert.equal(restored!.replayKey, e.replayKey);
  assert.equal(verifyLedger(restored!), true);
  // 导出文本也走同一份清洗结果，口径与界面折叠卡一致
  assert.ok(ledgerMarkdown(restored!).includes('校验通过'));
});
