/**
 * 文件：tests/byok.test.ts —— lib/byok.ts 的单元测试
 *
 * 【怎么跑】npm test（和其它用例一起跑）
 * 【为什么能直接测】只 import 纯函数文件，不起 dev server、不读 .env.local、不花 token。
 * 【这里在验什么】用户自带密钥的白名单清洗：坏数据一律挡住，密钥绝不出现在清单与掩码之外。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanProvider,
  cleanSettings,
  cleanByokPayload,
  maskKey,
  isCustomId,
  mergeProviderOptions,
  byokForRequest,
  providerOverride,
  contextBudgetFor,
  outputTokensFor,
  tavilyKeyFor,
  budgetOfSettings,
  exportSettings,
  parseSettingsImport,
  DEFAULT_CONTEXT_BUDGET,
  MAX_CONTEXT_BUDGET,
  MIN_CONTEXT_BUDGET,
  MAX_OUTPUT_TOKENS,
  MAX_REQUEST_PROVIDERS,
  MAX_PROVIDERS,
  SETTINGS_KEY,
  BUILTIN_IDS,
  type ProviderSetting,
  type ProviderOption,
} from '../lib/byok.ts';

/** 造一条标准自定义厂商配置 */
function custom(over: Partial<ProviderSetting> = {}): ProviderSetting {
  return {
    id: 'custom-my-llm',
    label: '我的模型',
    baseURL: 'https://api.example.com/v1',
    model: 'my-model-1',
    apiKey: 'sk-test-1234abcd',
    contextBudget: 20_000,
    maxOutputTokens: 0,
    enabled: true,
    ...over,
  };
}

/** 造一份内置厂商的可用清单，模拟 /api/models 的 available() */
function base(): ProviderOption[] {
  return [
    { id: 'deepseek', label: 'DeepSeek', configured: true },
    { id: 'tencent', label: '腾讯云', configured: false },
  ];
}

// ── cleanProvider：单条配置 ─────────────────────────────────

test('完整配置能原样往返，八个字段都在', () => {
  const p = cleanProvider(custom());
  assert.deepEqual(p, custom());
});

test('非对象、缺 id、缺 label 一律返回 null', () => {
  assert.equal(cleanProvider('字符串'), null);
  assert.equal(cleanProvider(null), null);
  assert.equal(cleanProvider([]), null);
  assert.equal(cleanProvider({ ...custom(), id: '' }), null);
  assert.equal(cleanProvider({ ...custom(), label: '   ' }), null);
});

test('厂商代号只认内置清单与 custom- 前缀，伪造代号被挡下', () => {
  assert.equal(cleanProvider({ ...custom(), id: 'evil-vendor' }), null);
  assert.equal(cleanProvider({ ...custom(), id: '../etc' }), null);
  assert.equal(cleanProvider({ ...custom(), id: 'CUSTOM-Upper' })?.id, 'custom-upper');
  assert.equal(cleanProvider({ ...custom(), id: 'deepseek' })?.id, 'deepseek');
  for (const id of BUILTIN_IDS) assert.equal(isCustomId(id), false);
  assert.equal(isCustomId('custom-a'), true);
});

test('接口地址只认 http/https：自定义厂商坏地址整条丢弃，内置厂商坏地址清空走默认', () => {
  // 自定义厂商没有合法地址就没法用，直接丢掉整条，不让坏地址进请求体
  assert.equal(cleanProvider({ ...custom(), baseURL: 'javascript:alert(1)' }), null);
  assert.equal(cleanProvider({ ...custom(), baseURL: 'ftp://x.com' }), null);
  assert.equal(cleanProvider({ ...custom(), baseURL: 'https://a b.com/v1' }), null);
  assert.equal(cleanProvider({ ...custom(), baseURL: 'https://u:p@x.com/v1' }), null);
  // 内置 6 家有 SDK 自带地址，坏地址清空即可，不影响这条配置本身
  const builtin = { id: 'deepseek', label: 'DeepSeek', apiKey: 'sk-x' };
  assert.equal(cleanProvider({ ...builtin, baseURL: 'javascript:alert(1)' })?.baseURL, '');
  // 末尾斜杠会去掉，避免拼出 //v1/chat/completions 这类双斜杠地址
  assert.equal(cleanProvider({ ...custom(), baseURL: 'https://api.example.com/v1/' })?.baseURL, 'https://api.example.com/v1');
});

test('自定义厂商必须有地址和模型名，但允许先不填 key（脱敏导入骨架）', () => {
  assert.equal(cleanProvider({ ...custom(), baseURL: '' }), null);
  assert.equal(cleanProvider({ ...custom(), model: '' }), null);
  assert.equal(cleanProvider({ ...custom(), apiKey: '' })?.apiKey, '');
});

test('上下文预算夹到安全区间，坏类型回默认值', () => {
  assert.equal(cleanProvider({ ...custom(), contextBudget: 1 })?.contextBudget, MIN_CONTEXT_BUDGET);
  assert.equal(cleanProvider({ ...custom(), contextBudget: 9_999_999 })?.contextBudget, MAX_CONTEXT_BUDGET);
  assert.equal(cleanProvider({ ...custom(), contextBudget: '很多' })?.contextBudget, DEFAULT_CONTEXT_BUDGET);
  assert.equal(cleanProvider({ ...custom(), contextBudget: Number.NaN })?.contextBudget, DEFAULT_CONTEXT_BUDGET);
  assert.equal(DEFAULT_CONTEXT_BUDGET, 12_000);
});

test('最大输出 token：0 表示不覆盖，超上限夹住', () => {
  assert.equal(cleanProvider({ ...custom(), maxOutputTokens: 0 })?.maxOutputTokens, 0);
  assert.equal(cleanProvider({ ...custom(), maxOutputTokens: 999_999 })?.maxOutputTokens, MAX_OUTPUT_TOKENS);
  assert.equal(cleanProvider({ ...custom(), maxOutputTokens: 50 })?.maxOutputTokens, 100);
});

test('只有明确写 enabled:false 才算停用', () => {
  assert.equal(cleanProvider({ ...custom(), enabled: false })?.enabled, false);
  assert.equal(cleanProvider({ ...custom(), enabled: 'false' })?.enabled, true);
  const noField: Record<string, unknown> = custom() as unknown as Record<string, unknown>;
  delete noField.enabled;
  assert.equal(cleanProvider(noField)?.enabled, true);
});

// ── cleanSettings / cleanByokPayload：整份数据 ──────────────

test('整份设置限量、去重、丢坏数据，永远返回合法对象', () => {
  const many = Array.from({ length: MAX_PROVIDERS + 5 }, (_, i) => custom({ id: `custom-${i}` }));
  const s = cleanSettings({ providers: [...many, custom(), null, '坏数据'], tavilyApiKey: 'tvly-abc' });
  assert.equal(s.providers.length, MAX_PROVIDERS);
  assert.equal(s.tavilyApiKey, 'tvly-abc');
  assert.equal(cleanSettings(null).providers.length, 0);
  assert.equal(cleanSettings({ providers: '不是数组' }).tavilyApiKey, '');
});

test('服务端清洗额外收紧到一次请求最多 6 家', () => {
  const many = Array.from({ length: MAX_REQUEST_PROVIDERS + 3 }, (_, i) => custom({ id: `custom-${i}` }));
  const p = cleanByokPayload({ providers: many, tavilyApiKey: 'tvly-abc' });
  assert.equal(p.providers.length, MAX_REQUEST_PROVIDERS);
  assert.equal(p.tavilyApiKey, 'tvly-abc');
  assert.equal(cleanByokPayload(undefined).providers.length, 0);
});

test('掩码只露后四位，绝不显示完整密钥', () => {
  assert.equal(maskKey('sk-test-1234abcd'), '****abcd');
  assert.equal(maskKey(''), '未配置');
  assert.equal(maskKey('abc'), '****');
  assert.ok(!maskKey('sk-test-1234abcd').includes('sk-test'));
});

// ── mergeProviderOptions：清单合并（同步进下拉与圆桌） ──────

test('内置厂商填了用户 key 就变可用，显示名仍用注册表的', () => {
  const out = mergeProviderOptions(base(), [custom({ id: 'tencent', label: '我想改的名字', baseURL: '', model: '' })]);
  assert.equal(out.find(o => o.id === 'tencent')?.configured, true);
  assert.equal(out.find(o => o.id === 'tencent')?.label, '腾讯云');
});

test('用户明确停用能盖掉环境变量里已有的 key', () => {
  const out = mergeProviderOptions(base(), [custom({ id: 'deepseek', enabled: false, baseURL: '', model: '' })]);
  assert.equal(out.find(o => o.id === 'deepseek')?.configured, false);
});

test('自定义厂商自动追加，缺 key 的骨架不会出现', () => {
  const out = mergeProviderOptions(base(), [custom(), custom({ id: 'custom-empty', apiKey: '' })]);
  assert.equal(out.length, 3);
  assert.equal(out[2].id, 'custom-my-llm');
  assert.equal(out[2].configured, true);
  assert.ok(out.every(o => !JSON.stringify(o).includes('sk-test')));
});

test('合并结果里没有任何密钥字段，可以安全地喂给白名单校验', () => {
  const out = mergeProviderOptions(base(), [custom()]);
  for (const o of out) assert.deepEqual(Object.keys(o).sort(), ['configured', 'id', 'label']);
});

// ── 请求体最小化与服务端取值 ───────────────────────────────

test('请求体只带点名的那几家，不带其它密钥', () => {
  const s = cleanSettings({ providers: [custom(), custom({ id: 'custom-other', apiKey: 'sk-other-9999' })], tavilyApiKey: 'tvly-abc' });
  const req = byokForRequest(s, ['custom-my-llm']);
  assert.equal(req.providers.length, 1);
  assert.equal(req.providers[0].id, 'custom-my-llm');
  assert.ok(!JSON.stringify(req).includes('sk-other-9999'));
  assert.equal(req.tavilyApiKey, 'tvly-abc');
  assert.equal(byokForRequest(s, ['custom-my-llm'], false).tavilyApiKey, '');
});

test('服务端取值：某家的覆盖配置、上下文预算、输出上限、Tavily key', () => {
  const p = cleanByokPayload({
    providers: [custom({ maxOutputTokens: 2048 })],
    tavilyApiKey: 'tvly-abc',
  });
  const o = providerOverride(p, 'custom-my-llm');
  assert.equal(o?.apiKey, 'sk-test-1234abcd');
  assert.equal(o?.baseURL, 'https://api.example.com/v1');
  assert.equal(o?.model, 'my-model-1');
  assert.equal(providerOverride(p, 'deepseek'), null);
  assert.equal(contextBudgetFor(p, 'custom-my-llm'), 20_000);
  assert.equal(contextBudgetFor(p, 'deepseek'), DEFAULT_CONTEXT_BUDGET);
  assert.equal(outputTokensFor(p, 'custom-my-llm'), 2048);
  assert.equal(outputTokensFor(p, 'deepseek'), undefined);
  assert.equal(tavilyKeyFor(p), 'tvly-abc');
});

test('自定义厂商的 key 为空时：模型创建没有覆盖，但参数仍按用户设的生效', () => {
  const p = cleanByokPayload({ providers: [custom({ apiKey: '' })] });
  assert.equal(providerOverride(p, 'custom-my-llm'), null);
  // 该厂商不会进清单（mergeProviderOptions 要求 key），所以预算暂时用不上，
  // 但设置页保留骨架、用户补上 key 的那一刻就能直接按 20000 生效。
  assert.equal(contextBudgetFor(p, 'custom-my-llm'), 20_000);
  assert.equal(mergeProviderOptions([], p.providers).length, 0);
});

test('内置厂商只改参数、不填 key 时，参数照样生效且仍走环境变量兜底', () => {
  const p = cleanByokPayload({
    providers: [{ id: 'deepseek', label: 'DeepSeek', apiKey: '', baseURL: '', model: '', contextBudget: 8000, maxOutputTokens: 2048, enabled: true }],
  });
  assert.equal(providerOverride(p, 'deepseek'), null);   // 不该抢走环境变量的 key
  assert.equal(contextBudgetFor(p, 'deepseek'), 8000);  // 但预算要用用户设的
  assert.equal(outputTokensFor(p, 'deepseek'), 2048);
});

test('预算预演与服务端同源：只改参数、没填 key 也能取到用户设的预算', () => {
  const s = cleanSettings({
    providers: [{ id: 'deepseek', label: 'DeepSeek', apiKey: '', baseURL: '', model: '', contextBudget: 8000, maxOutputTokens: 0, enabled: true }],
  });
  assert.equal(budgetOfSettings(s, 'deepseek'), 8000);
  assert.equal(budgetOfSettings(s, 'tencent'), DEFAULT_CONTEXT_BUDGET);
});

test('停用的配置不参与任何取值', () => {
  const p = cleanByokPayload({ providers: [custom({ enabled: false })] });
  assert.equal(providerOverride(p, 'custom-my-llm'), null);
  assert.equal(contextBudgetFor(p, 'custom-my-llm'), DEFAULT_CONTEXT_BUDGET);
  assert.equal(outputTokensFor(p, 'custom-my-llm'), undefined);
});

// ── 设置导入 / 导出 ────────────────────────────────────────

test('默认导出脱敏：厂商骨架在、所有密钥清空', () => {
  const s = cleanSettings({ providers: [custom()], tavilyApiKey: 'tvly-secret-9999' });
  const text = exportSettings(s, false, 0);
  assert.ok(!text.includes('sk-test-1234abcd'));
  assert.ok(!text.includes('tvly-secret-9999'));
  const back = parseSettingsImport(text);
  assert.equal(back?.providers.length, 1);
  assert.equal(back?.providers[0].apiKey, '');
  assert.equal(back?.tavilyApiKey, '');
});

test('勾选含密钥导出时才保留明文，且能完整往返', () => {
  const s = cleanSettings({ providers: [custom()], tavilyApiKey: 'tvly-abc' });
  const back = parseSettingsImport(exportSettings(s, true, 0));
  assert.deepEqual(back, s);
});

test('导入只认本应用格式，坏文件返回 null 不抛异常', () => {
  assert.equal(parseSettingsImport('这不是 json'), null);
  assert.equal(parseSettingsImport('{"app":"别的应用","kind":"settings"}'), null);
  assert.equal(parseSettingsImport('[]'), null);
  assert.equal(parseSettingsImport('{"app":"StardustChat","kind":"settings","settings":{"providers":"坏"}}')?.providers.length, 0);
});

test('存储键名固定，设置页与聊天页读写同一处', () => {
  assert.equal(SETTINGS_KEY, 'stardust-chat:settings');
});
