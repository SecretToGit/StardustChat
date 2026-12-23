/**
 * 文件：tests/image.test.ts —— 「制作图片」能力的单元测试
 *
 * 【怎么跑】npm test（和其它用例一起跑）
 * 【为什么能直接测】只 import 纯函数文件：lib/image.ts、lib/limits.ts、lib/byok.ts。
 *   不启动 dev server、不读 .env.local、不发 fetch、不花一分钱。
 * 【这里在验什么】
 *   ① 图片厂商 / 请求 / 响应的白名单清洗：坏数据一律挡住，密钥不外泄；
 *   ② 尺寸 / 质量 / 风格自由度：白名单 + 自定义尺寸，非法值回退；
 *   ③ 限制注册表新增的「图片制作」组真的生效（截断、张数、base64 上限）；
 *   ④ BYOK 接入：设置存取、脱敏导出、老设置文件兼容、最小请求体。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_PREFIX, IMAGE_PATH, DEFAULT_IMAGE_BASE_URL, DEFAULT_IMAGE_MODEL,
  IMAGE_HISTORY_KEY, IMAGE_SIZES, IMAGE_QUALITIES, IMAGE_STYLES,
  cleanImageId, cleanImageProvider, cleanImageProviders, imageProviderFor,
  imageEndpoint, cleanSize, cleanQuality, cleanStyle, cleanImageRequest,
  buildImageBody, cleanImageItems, cleanImageResult, imageSrc, imageFileName,
  explainImageError, cleanImageHistory, appendImageHistory,
  type ImageProvider, type ImageHistoryItem,
} from '../lib/image.ts';
import { LIMIT_KEYS, LIMIT_DEFS, limitDef, limitOf, limitGroups, envLines } from '../lib/limits.ts';
import {
  cleanSettings, cleanByokPayload, byokForRequest, imageForRequest,
  exportSettings, parseSettingsImport,
} from '../lib/byok.ts';

/** 造一家标准图片厂商，方便各用例只改自己关心的字段 */
function provider(over: Partial<ImageProvider> = {}): ImageProvider {
  return {
    id: 'image-my-endpoint',
    label: '我的出图端点',
    baseURL: 'https://api.example.com/v1',
    model: 'gpt-image-1',
    apiKey: 'sk-image-secret-1234',
    enabled: true,
    ...over,
  };
}

/** 造一条标准本机历史记录 */
function historyItem(over: Partial<ImageHistoryItem> = {}): ImageHistoryItem {
  return {
    id: 'img-1', at: 1000, prompt: '一只猫', size: '1024x1024',
    quality: 'auto', style: 'auto', providerId: 'image-my-endpoint',
    model: 'gpt-image-1', images: [{ url: 'https://img.example.com/a.png', b64: '', revisedPrompt: '' }],
    ...over,
  };
}

// ── ① 限制注册表：新增的「图片制作」组 ─────────────────────────

test('注册表登记了 7 项图片限制，分组与 scope 正确', () => {
  const imageKeys = [
    'imagePromptChars', 'imageMaxCount', 'imageTimeoutMs', 'imageMaxResults',
    'imageMaxBase64Chars', 'imageHistoryItems', 'imageMaxProviders',
  ] as const;
  for (const key of imageKeys) {
    assert.ok((LIMIT_KEYS as readonly string[]).includes(key), `${key} 要登记在 LIMIT_KEYS`);
    assert.ok(LIMIT_DEFS.some(d => d.key === key), `${key} 要有定义`);
    assert.equal(limitDef(key).group, '图片制作');
  }
  assert.equal(limitDef('imagePromptChars').scope, 'request');
  assert.equal(limitDef('imageMaxCount').scope, 'request');
  assert.equal(limitDef('imageTimeoutMs').scope, 'request');
  assert.equal(limitDef('imageMaxResults').scope, 'request');
  assert.equal(limitDef('imageMaxBase64Chars').scope, 'request');
  assert.equal(limitDef('imageHistoryItems').scope, 'client');
  assert.equal(limitDef('imageMaxProviders').scope, 'client');
  // client 级项不能出现在「复制环境变量文本」里，否则会和 server 组混在一起
  assert.ok(!envLines({}).some(line => line.includes('IMAGE_')));
  assert.ok(limitGroups().some(g => g.group === '图片制作' && g.items.length === imageKeys.length));
  assert.equal(limitDef('imageTimeoutMs').fallback, 60_000);
  assert.equal(limitOf(undefined, 'imageMaxCount'), 1);
  assert.equal(limitOf({ imageMaxCount: 999 }, 'imageMaxCount'), 10, '越界夹到 max');
});

// ── ② 厂商清洗 ────────────────────────────────────────────────

test('cleanImageId 只认 image- 前缀的小写代号', () => {
  assert.equal(cleanImageId('image-my-endpoint'), 'image-my-endpoint');
  assert.equal(cleanImageId(' IMAGE-ABC '), 'image-abc');
  assert.equal(cleanImageId('custom-abc'), '');
  assert.equal(cleanImageId('image-'), '');
  assert.equal(cleanImageId('image-有中文'), '');
  assert.equal(cleanImageId(123), '');
  assert.equal(cleanImageId('x'.repeat(80)), '');
});

test('cleanImageProvider 洗出合法形状，补默认模型，挡住坏数据', () => {
  const p = cleanImageProvider({
    id: 'image-a', label: '  A  ', baseURL: 'https://api.example.com/v1/',
    model: '', apiKey: 'sk-abc', enabled: undefined,
  });
  assert.ok(p);
  assert.equal(p.label, 'A');
  assert.equal(p.baseURL, 'https://api.example.com/v1');
  assert.equal(p.model, DEFAULT_IMAGE_MODEL, '模型名留空补默认');
  assert.equal(p.enabled, true, '不写 enabled 视为启用');

  // 骨架（没 key）允许存在，用于脱敏导入后补 key
  const skeleton = cleanImageProvider({ id: 'image-b', label: 'B', apiKey: '' });
  assert.ok(skeleton && skeleton.apiKey === '');

  assert.equal(cleanImageProvider(null), null);
  assert.equal(cleanImageProvider({ id: 'bad', label: 'x' }), null);
  assert.equal(cleanImageProvider({ id: 'image-c', label: '' }), null);
  // 带账号密码的地址、非 http 协议、空格都要挡掉
  assert.equal(cleanImageProvider({ id: 'image-d', label: 'D', baseURL: 'https://a:b@host/v1' })?.baseURL, '');
  assert.equal(cleanImageProvider({ id: 'image-e', label: 'E', baseURL: 'ftp://host/v1' })?.baseURL, '');
});

test('cleanImageProviders 限量、去重、丢坏项', () => {
  const list = cleanImageProviders([
    provider(), provider({ id: 'image-other', label: '另一家' }),
    provider({ id: 'image-my-endpoint', label: '重复 id' }), '坏数据', null,
  ], 2);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'image-my-endpoint');
  assert.equal(cleanImageProviders('不是数组', 2).length, 0);
});

test('imageProviderFor 只挑启用且有 key 的那家，id 为空取第一家', () => {
  const list: ImageProvider[] = [
    provider({ id: 'image-off', enabled: false }),
    provider({ id: 'image-nokey', apiKey: '' }),
    provider({ id: 'image-ok' }),
  ];
  assert.equal(imageProviderFor(list, '')?.id, 'image-ok');
  assert.equal(imageProviderFor(list, 'image-ok')?.id, 'image-ok');
  assert.equal(imageProviderFor(list, 'image-nokey'), null);
  assert.equal(imageProviderFor(list, 'image-off'), null);
  assert.equal(imageProviderFor([], ''), null);
});

test('imageEndpoint 拼地址：留空补官方默认', () => {
  assert.equal(imageEndpoint('https://api.example.com/v1'), `https://api.example.com/v1${IMAGE_PATH}`);
  assert.equal(imageEndpoint(''), `${DEFAULT_IMAGE_BASE_URL}${IMAGE_PATH}`);
  assert.equal(IMAGE_PREFIX, 'image-');
});

// ── ③ 参数白名单与自由度 ──────────────────────────────────────

test('cleanSize 支持白名单、自定义尺寸，非法值回 auto', () => {
  for (const s of IMAGE_SIZES) assert.equal(cleanSize(s), s);
  assert.equal(cleanSize('512X768'), '512x768');
  assert.equal(cleanSize('64x64'), '64x64');
  assert.equal(cleanSize('9999x9999'), 'auto', '超出范围');
  assert.equal(cleanSize('javascript:alert(1)'), 'auto');
  assert.equal(cleanSize(123), 'auto');
});

test('cleanQuality / cleanStyle 只认白名单', () => {
  for (const q of IMAGE_QUALITIES) assert.equal(cleanQuality(q), q);
  assert.equal(cleanQuality('ultra'), 'auto');
  for (const s of IMAGE_STYLES) assert.equal(cleanStyle(s), s);
  assert.equal(cleanStyle('random'), 'auto');
});

test('cleanImageRequest 截提示词、夹张数，用户设置真生效', () => {
  const r = cleanImageRequest(
    { prompt: 'x'.repeat(900), count: 99, size: 'bad', quality: 'ultra', style: 'vivid', providerId: 'IMAGE-A' },
    // 覆盖值同样会被注册表夹到允许区间：imagePromptChars 的下限是 100
    { imagePromptChars: 500, imageMaxCount: 2 },
  );
  assert.equal(r.prompt.length, 500);
  assert.equal(r.count, 2);
  assert.equal(r.size, 'auto');
  assert.equal(r.quality, 'auto');
  assert.equal(r.style, 'vivid');
  assert.equal(r.providerId, 'image-a');
  assert.equal(cleanImageRequest({ prompt: 'hi' }, {}).count, 1);
  assert.equal(cleanImageRequest(null).prompt, '');
});

test('buildImageBody 只在非 auto 时带 style', () => {
  // 传 imageMaxCount: 2，否则默认上限是 1，count: 2 会被夹回 1
  const base = cleanImageRequest({ prompt: '一只猫', count: 2, size: '512x512', quality: 'high' }, { imageMaxCount: 2 });
  const body = buildImageBody(base, 'my-image-model');
  assert.deepEqual(body, {
    model: 'my-image-model', prompt: '一只猫', n: 2, size: '512x512', quality: 'high',
  });
  assert.ok(!('style' in body));
  const withStyle = buildImageBody({ ...base, style: 'natural' }, 'my-image-model');
  assert.equal(withStyle.style, 'natural');
  assert.equal(buildImageBody(base, '').model, DEFAULT_IMAGE_MODEL);
});

// ── ④ 响应清洗与安全上限 ─────────────────────────────────────

test('cleanImageItems 挡住危险网址、超长 base64、坏项并限量', () => {
  const items = cleanImageItems([
    { url: 'https://img.example.com/a.png' },
    { url: 'javascript:alert(1)' },
    { b64_json: 'QUJD' },
    { b64: 'QUJD' },
    { b64: '!!!!' },
    { url: '', b64: '' },
    null,
  ], { imageMaxResults: 10, imageMaxBase64Chars: 100_000 });
  // 限量给 10 是为了让「先截数组再清洗」不至于提前截掉后面几条；
  // 真正有效的只有 3 条，其余全被白名单丢掉。
  assert.equal(items.length, 3);
  assert.equal(items[0].url, 'https://img.example.com/a.png');
  assert.equal(items[1].url, '');      // 危险网址那条整条被丢，这里已是 b64_json 那条
  assert.equal(items[1].b64, 'QUJD');
  assert.equal(items[2].b64, 'QUJD');  // 历史里用的 b64 字段名也要认
  assert.equal(cleanImageItems('不是数组').length, 0);
});

test('base64 超过 imageMaxBase64Chars 会被丢弃', () => {
  // 注册表给这项设了 10_000 的下限（太小的上限没有实际意义），
  // 所以这里用真实量级的数字：超过上限丢，刚好等于上限留。
  assert.equal(cleanImageItems([{ b64_json: 'A'.repeat(20_000) }], { imageMaxBase64Chars: 10_000 }).length, 0);
  assert.equal(cleanImageItems([{ b64_json: 'A'.repeat(10_000) }], { imageMaxBase64Chars: 10_000 }).length, 1);
});

test('cleanImageResult 组装结果，imageSrc 拼 data URL', () => {
  const req = cleanImageRequest({ prompt: '一只猫', size: 'auto', providerId: 'image-a' });
  const result = cleanImageResult(
    { data: [{ url: 'https://img.example.com/a.png', revised_prompt: 'A cat' }, { b64_json: 'QUJD' }] },
    req, 'my-model', {}, 1234,
  );
  assert.equal(result.providerId, 'image-a');
  assert.equal(result.model, 'my-model');
  assert.equal(result.size, 'auto');
  assert.equal(result.images.length, 2);
  assert.equal(result.elapsedMs, 1234);
  assert.equal(result.images[0].revisedPrompt, 'A cat');
  assert.equal(imageSrc(result.images[0]), 'https://img.example.com/a.png');
  assert.equal(imageSrc(result.images[1]), 'data:image/png;base64,QUJD');
  assert.equal(imageFileName(0), 'stardust-image-1.png');
});

test('explainImageError 把常见状态码翻成中文', () => {
  assert.match(explainImageError(401, 'Unauthorized'), /key/);
  assert.match(explainImageError(429, 'rate limit'), /额度/);
  assert.match(explainImageError(404, ''), /模型名/);
  assert.match(explainImageError(400, 'bad size'), /尺寸/);
  assert.match(explainImageError(503, ''), /不可用/);
  assert.match(explainImageError(0, 'boom'), /boom/);
});

// ── ⑤ 本机历史 ────────────────────────────────────────────────

test('cleanImageHistory 限量、洗坏项、夹图片数据', () => {
  const list = cleanImageHistory([
    historyItem(),
    historyItem({ id: '', images: [{ url: 'javascript:x', b64: 'QUJD', revisedPrompt: '' }] }),
    '坏数据',
    historyItem({ id: 'img-3' }),
  ], 2, { imageMaxResults: 5, imageMaxBase64Chars: 10 });
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'img-1');
  assert.equal(list[1].id, 'unknown', '缺 id 给固定占位');
  assert.equal(list[1].images.length, 1);
  assert.equal(list[1].images[0].url, '', '危险网址被清空，base64 留下');
  assert.equal(cleanImageHistory('不是数组', 5).length, 0);
  // images 不是数组也不能抛异常
  assert.equal(cleanImageHistory([historyItem({ images: '坏' as unknown as [] })], 5)[0].images.length, 0);
});

test('appendImageHistory 新记录插最前、限量、不改原数组', () => {
  const a = historyItem({ id: 'a' });
  const old = [a];
  const next = appendImageHistory(old, historyItem({ id: 'b' }), 2);
  assert.equal(next[0].id, 'b');
  assert.equal(next.length, 2);
  assert.equal(old.length, 1);
  assert.equal(appendImageHistory([a, historyItem({ id: 'c' })], historyItem({ id: 'd' }), 2).length, 2);
  assert.equal(IMAGE_HISTORY_KEY, 'stardust-chat:images');
});

// ── ⑥ BYOK 接入 ───────────────────────────────────────────────

test('cleanSettings 带图片厂商，老设置文件自动兼容空数组', () => {
  const s = cleanSettings({ imageProviders: [provider()], limits: { imageMaxCount: 4 } });
  assert.equal(s.imageProviders.length, 1);
  assert.equal(s.imageProviders[0].apiKey, 'sk-image-secret-1234');
  assert.equal(limitOf(s.limits, 'imageMaxCount'), 4);
  assert.deepEqual(cleanSettings({ providers: [] }).imageProviders, [], '老文件没有这个字段');
});

test('imageForRequest 只带选中的那一家，聊天厂商一把都不带', () => {
  const s = cleanSettings({
    providers: [{ id: 'deepseek', label: 'DeepSeek', apiKey: 'sk-chat-9999' }],
    imageProviders: [provider(), provider({ id: 'image-other', apiKey: 'sk-other' })],
    tavilyApiKey: 'tvly-secret',
  });
  const payload = imageForRequest(s, 'image-my-endpoint');
  assert.equal(payload.providers.length, 0);
  assert.equal(payload.tavilyApiKey, '');
  assert.equal(payload.imageProviders.length, 1);
  assert.equal(payload.imageProviders[0].id, 'image-my-endpoint');
  assert.equal(cleanByokPayload(payload).imageProviders.length, 1, '服务端再洗一遍仍合法');
  // 没 key 的骨架、停用的厂商都不该混进请求体
  assert.equal(imageForRequest(s, 'image-other').imageProviders.length, 1);
  assert.equal(imageForRequest(cleanSettings({ imageProviders: [provider({ apiKey: '' })] }), 'image-my-endpoint').imageProviders.length, 0);
});

test('byokForRequest（聊天）不带图片厂商', () => {
  const s = cleanSettings({ imageProviders: [provider()], providers: [{ id: 'deepseek', label: 'DeepSeek', apiKey: 'sk-chat' }] });
  const payload = byokForRequest(s, ['deepseek']);
  assert.deepEqual(payload.imageProviders, []);
  assert.equal(payload.providers.length, 1);
});

test('脱敏导出清空图片厂商的 key，导入后骨架仍在', () => {
  const s = cleanSettings({ imageProviders: [provider()], tavilyApiKey: 'tvly-secret' });
  const text = exportSettings(s, false, 1000);
  assert.ok(!text.includes('sk-image-secret-1234'), '脱敏导出不能带明文 key');
  assert.ok(!text.includes('tvly-secret'));
  const parsed = parseSettingsImport(text);
  assert.ok(parsed);
  assert.equal(parsed.imageProviders.length, 1);
  assert.equal(parsed.imageProviders[0].apiKey, '');
  assert.equal(parsed.imageProviders[0].baseURL, 'https://api.example.com/v1', '非机密骨架要留下');

  const withKeys = exportSettings(s, true, 1000);
  assert.ok(withKeys.includes('sk-image-secret-1234'), '明确勾选含密钥导出时才带明文');
  assert.equal(parseSettingsImport(withKeys)?.imageProviders[0].apiKey, 'sk-image-secret-1234');
});
