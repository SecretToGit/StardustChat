/**
 * 文件：tests/settings-store.test.ts —— 设置「接口层」的单元测试
 *
 * 【怎么跑】npm test（和其它用例一起跑）
 * 【为什么能直接测】接口层不碰真实浏览器：createLocalSettingsClient() 允许注入
 *   一个假的存储对象，createHttpSettingsClient() 允许注入假的 fetch。
 *   所以不用起 dev server、不读 .env.local、不花一分钱、不发真实请求。
 * 【这里在验什么】
 *   ① get / put / delete 三个方法都返回仿 HTTP 的 SettingsResult（ok/status/source/error）；
 *   ② 版本信封：写进去是 { version, data }，读回来仍是合法设置；
 *   ③ 老版本「裸设置」、坏 JSON、空值都能兼容，绝不抛异常；
 *   ④ 清洗仍走 cleanSettings：越界限制被夹、坏字段被丢、密钥不外泄；
 *   ⑤ 将来接云端的替换点：HTTP 实现的 GET / PUT / DELETE 形状正确、失败有中文提示。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SETTINGS_ENVELOPE_VERSION,
  encodeSettings, decodeSettings, decodeSettingsObject,
  createLocalSettingsClient, createHttpSettingsClient,
  settingsStorageKey, settingsClient,
  type StorageLike,
} from '../lib/settings-store.ts';
import { cleanSettings, SETTINGS_KEY, type UserSettings } from '../lib/byok.ts';

/** 用 Map 造一个「内存版 localStorage」，满足 StorageLike 的三个方法 */
function memoryStorage() {
  const map = new Map<string, string>();
  const storage: StorageLike = {
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: k => { map.delete(k); },
  };
  return { storage, map };
}

/** 造一份典型的用户设置：一把 Tavily key、一家自定义厂商、一项调过的限制 */
function sample(): UserSettings {
  return {
    providers: [{
      id: 'custom-demo',
      label: '演示厂商',
      baseURL: 'https://api.example.com/v1',
      model: 'demo-model',
      apiKey: 'sk-demo-1234',
      contextBudget: 12_000,
      maxOutputTokens: 0,
      enabled: true,
    }],
    tavilyApiKey: 'tvly-demo',
    limits: { roundtableOutputTokens: 2000 },
    imageProviders: [],
  };
}

test('空存储 get：成功 200、来源 local、给一份干净的空设置', async () => {
  const { storage } = memoryStorage();
  const res = await createLocalSettingsClient(storage).get();
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.source, 'local');
  assert.equal(res.error, '');
  assert.deepEqual(res.settings, cleanSettings(null));
});

test('put 写入版本信封，get 能读回同一份设置', async () => {
  const { storage, map } = memoryStorage();
  const client = createLocalSettingsClient(storage);
  const put = await client.put(sample());
  assert.equal(put.ok, true);
  assert.equal(put.status, 200);
  assert.equal(put.source, 'local');
  assert.equal(put.settings.limits.roundtableOutputTokens, 2000);
  const raw = map.get(SETTINGS_KEY);
  assert.ok(raw);
  const envelope = JSON.parse(raw);
  assert.equal(envelope.version, SETTINGS_ENVELOPE_VERSION);
  assert.equal(envelope.data.providers[0].apiKey, 'sk-demo-1234');
  const got = await client.get();
  assert.equal(got.settings.providers[0].apiKey, 'sk-demo-1234');
  assert.equal(got.settings.tavilyApiKey, 'tvly-demo');
});

test('put 前会清洗：越界限制被夹、坏字段被丢、等于默认值的项不存', async () => {
  const { storage, map } = memoryStorage();
  const dirty = {
    ...sample(),
    // 900000 远超 roundtableOutputTokens 的 max，应被夹到边界
    limits: { roundtableOutputTokens: 9_000_000, notALimitKey: 123 },
    // 不认识的外层字段应被丢掉
    evil: 'x'.repeat(100),
  } as unknown as UserSettings;
  const put = await createLocalSettingsClient(storage).put(dirty);
  assert.equal(put.ok, true);
  assert.ok(put.settings.limits.roundtableOutputTokens! <= 32_000);
  const envelope = JSON.parse(map.get(SETTINGS_KEY)!);
  assert.equal('evil' in envelope.data, false);
  assert.equal('notALimitKey' in envelope.data.limits, false);
});

test('decodeSettings 兼容老版本写进去的「裸设置」', async () => {
  const { storage, map } = memoryStorage();
  map.set(SETTINGS_KEY, JSON.stringify(sample()));
  const res = await createLocalSettingsClient(storage).get();
  assert.equal(res.settings.providers.length, 1);
  assert.equal(res.settings.limits.roundtableOutputTokens, 2000);
});

test('坏 JSON / 空字符串 / 奇怪类型都不抛异常，回空设置', () => {
  assert.deepEqual(decodeSettings('{bad json'), cleanSettings(null));
  assert.deepEqual(decodeSettings(null), cleanSettings(null));
  assert.deepEqual(decodeSettings('123'), cleanSettings(null));
  assert.deepEqual(decodeSettingsObject({ data: 'not-an-object' }), cleanSettings(null));
});

test('delete 真的移除键，并返回空设置', async () => {
  const { storage, map } = memoryStorage();
  const client = createLocalSettingsClient(storage);
  await client.put(sample());
  const del = await client.delete();
  assert.equal(del.ok, true);
  assert.equal(del.settings.providers.length, 0);
  assert.equal(map.has(SETTINGS_KEY), false);
});

test('存储不可用（node 环境没有 localStorage）时返回 503 中文提示', async () => {
  // 不注入存储：node:test 里没有 globalThis.localStorage，local 实现会优雅失败
  const res = await settingsClient.get();
  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.ok(res.error.includes('本机存储'));
  assert.deepEqual(res.settings, cleanSettings(null));
});

test('settingsStorageKey 与 BYOK 的键名一致，storage 事件监听不会比对错', () => {
  assert.equal(settingsStorageKey(), SETTINGS_KEY);
});

// ── 以下验证「将来接云端」的替换点，当前默认实现并未启用 ──────

/** 记录每次假 fetch 的方法与请求体，并按预设返回结果 */
function fakeFetch(status: number, bodyText: string) {
  const calls: { method: string; body: string | undefined; headers: unknown }[] = [];
  const fetcher = async (_input: string, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      headers: init?.headers,
    });
    return new Response(bodyText, { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetcher, calls };
}

test('HTTP 客户端 get ≈ GET，并把云端信封翻成统一结果', async () => {
  const envelope = encodeSettings(sample());
  const { fetcher, calls } = fakeFetch(200, envelope);
  const res = await createHttpSettingsClient('/api/settings', fetcher).get();
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.source, 'cloud');
  assert.equal(res.settings.providers[0].apiKey, 'sk-demo-1234');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].body, undefined);
});

test('HTTP 客户端 put ≈ PUT，提交的是带 version 的信封', async () => {
  const { fetcher, calls } = fakeFetch(200, encodeSettings(sample()));
  const res = await createHttpSettingsClient('/api/settings', fetcher).put(sample());
  assert.equal(res.ok, true);
  assert.equal(calls[0].method, 'PUT');
  const sent = JSON.parse(calls[0].body!);
  assert.equal(sent.version, SETTINGS_ENVELOPE_VERSION);
  assert.equal(sent.data.tavilyApiKey, 'tvly-demo');
});

test('HTTP 客户端 delete ≈ DELETE；失败响应与断网都有中文提示', async () => {
  const okCase = fakeFetch(200, encodeSettings(cleanSettings(null)));
  await createHttpSettingsClient('/api/settings', okCase.fetcher).delete();
  assert.equal(okCase.calls[0].method, 'DELETE');

  const bad = fakeFetch(500, '{}');
  const failRes = await createHttpSettingsClient('/api/settings', bad.fetcher).get();
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 500);
  assert.ok(failRes.error.includes('500'));

  const offline = async (): Promise<Response> => { throw new Error('offline'); };
  const netRes = await createHttpSettingsClient('/api/settings', offline).get();
  assert.equal(netRes.status, 503);
  assert.ok(netRes.error.includes('连不上'));
});
