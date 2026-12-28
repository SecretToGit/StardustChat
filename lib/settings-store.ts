/**
 * ============================================================
 * 文件：lib/settings-store.ts —— 设置的「接口层」（仿 HTTP 读写）
 * ============================================================
 *
 * 【这个文件解决什么问题】
 * 改造前，三个页面（/settings、/、/image）各自直接写
 * `localStorage.getItem('stardust-chat:settings')` / `setItem(...)`，
 * 一共散落 7 处。这样有两个毛病：
 *   ① 想改成「存到云端」，得把 7 处全翻一遍，容易漏、容易两边规则不一致；
 *   ② 读写是同步的，将来换成网络请求（一定是异步）时，调用方全要重写。
 *
 * 现在把「去哪存、怎么存」收进这一层，页面只认识一个统一入口 settingsClient：
 *   get()     ≈ HTTP GET    —— 取一份设置
 *   put(设置) ≈ HTTP PUT    —— 整份覆盖保存
 *   delete()  ≈ HTTP DELETE —— 删掉本机设置
 * 三个方法**全部返回 Promise**（异步），返回值 SettingsResult 也刻意做成
 * 仿 HTTP 响应的形状：ok / status / settings / source / error。
 * 这样将来接云端时，只要把最底下 `settingsClient` 那一行换掉，
 * 页面一行都不用改 —— 这就是「仿接口的形式，为以后接云端做准备」。
 *
 * 【当前的安全红线不变（用户已确认「暂时仍只存本机」）】
 * 默认启用的是 createLocalSettingsClient()，密钥只进本机 localStorage，
 * 不会发到任何服务器。createHttpSettingsClient() 只是**预留的形状**，
 * 现在不启用；一旦启用就代表密钥会离开本机，需要另行决定加密与鉴权。
 *
 * 【版本信封是什么、为什么要它】
 * 存进 localStorage 的不是裸 UserSettings，而是
 *   { version: 1, data: { ...设置... } }
 * 外面这层叫「信封」。好处：
 *   - 将来字段改名 / 加字段，可以按 version 做迁移，不会把老数据读坏；
 *   - 云端接口可以直接返回同形状的信封，前后端一份格式；
 *   - decodeSettings() 同时兼容老版本写进去的「裸设置」，升级不会丢配置。
 *
 * 【为什么这里也能被 node:test 直接跑】
 * 本文件不 import 任何 AI SDK、不读 process.env、不在顶层碰浏览器 API。
 * localStorage 一律「要用的时候」才去 globalThis 上取，
 * 而且 createLocalSettingsClient(storage) 允许注入一个假的存储对象，
 * 单元测试用内存对象就能完整测读写，不需要真的浏览器。
 *
 * 【零基础提示】
 * Promise 可以理解成「一张取货单」：函数先立刻返回单子，
 * 真正的结果要 await 或 .then() 才拿到。网络请求天生如此，
 * 所以现在本地存储也照这个形状写，将来换实现才无痛。
 */
import { cleanSettings, SETTINGS_KEY, type UserSettings } from './byok.ts';

/** 信封版本号：将来字段结构变了就 +1，并在 decode 里按版本迁移 */
export const SETTINGS_ENVELOPE_VERSION = 1;

/** 信封的形状。云端接口将来也返回这个形状，前后端不用各写一份 */
export type SettingsEnvelope = {
  version: number;
  data: UserSettings;
};

/** 设置从哪来：本机 / 云端 / 没读到 */
export type SettingsSource = 'local' | 'cloud' | 'none';

/**
 * SettingsResult：仿 HTTP 响应的统一返回形状。
 * - ok      ：对应 2xx 成功 / 4xx、5xx 失败
 * - status  ：200 成功、400 参数不对、500 存不下、503 存储不可用
 * - settings：**永远**是一份合法设置（失败时给空设置），调用方不必判空
 * - source  ：让界面能说清「存到哪了」，将来接云端时也不用改文案逻辑
 * - error   ：中文错误，成功时为空串
 */
export type SettingsResult = {
  ok: boolean;
  status: number;
  settings: UserSettings;
  source: SettingsSource;
  error: string;
};

/**
 * SettingsClient：页面唯一认识的「设置接口」。
 * 本地实现与云端实现都满足这三方法，替换成本 = 改一行。
 */
export type SettingsClient = {
  get(): Promise<SettingsResult>;
  put(next: UserSettings): Promise<SettingsResult>;
  delete(): Promise<SettingsResult>;
};

/**
 * StorageLike：localStorage 的最小形状。
 * 只列我们用得到的三个方法，测试里塞一个普通对象就能冒充浏览器存储。
 * 用 Pick<...> 而不是自己抄一遍签名，是为了和浏览器 Storage 的定义保持一致。
 */
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** 成功结果：夹带一份已经洗过、保证合法的设置 */
function ok(settings: UserSettings, source: SettingsSource): SettingsResult {
  return { ok: true, status: 200, settings, source, error: '' };
}

/** 失败结果：仍然返回空设置，页面拿去渲染不会白屏 */
function fail(status: number, error: string): SettingsResult {
  return { ok: false, status, settings: cleanSettings(null), source: 'none', error };
}

/**
 * encodeSettings(设置)：把设置装进信封并序列化成字符串。
 * 先 cleanSettings 再装：坏字段、越界数值在「写出去之前」就被丢掉，
 * 所以存进去的一定是可信形状（和请求体、导出文件用的是同一份清洗规则）。
 */
export function encodeSettings(settings: UserSettings): string {
  const envelope: SettingsEnvelope = {
    version: SETTINGS_ENVELOPE_VERSION,
    data: cleanSettings(settings),
  };
  return JSON.stringify(envelope);
}

/**
 * decodeSettingsObject(任意值)：把「信封」或「老版裸设置」洗成 UserSettings。
 * 单独拆出来是因为 HTTP 实现拿到的是已解析的 JSON 对象，不是字符串。
 * 规则：对象里有 data 字段就当信封取 data；否则整个对象当老版裸设置。
 */
export function decodeSettingsObject(parsed: unknown): UserSettings {
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const o = parsed as Record<string, unknown>;
    if ('data' in o) return cleanSettings(o.data);
  }
  return cleanSettings(parsed);
}

/**
 * decodeSettings(字符串)：本机存储用的解码入口。
 * 空 / 坏 JSON / 任意怪东西都返回一份干净的空设置，绝不抛异常。
 */
export function decodeSettings(raw: string | null): UserSettings {
  if (!raw) return cleanSettings(null);
  try {
    return decodeSettingsObject(JSON.parse(raw) as unknown);
  } catch {
    return cleanSettings(null);
  }
}

/** 设置存在哪个键：页面监听 storage 事件时要比对，统一从这里取 */
export function settingsStorageKey(): string {
  return SETTINGS_KEY;
}

/**
 * createLocalSettingsClient(可选存储)：当前默认实现。
 * storage 省略时，用 globalThis.localStorage（浏览器里才有）；
 * 传进来时用于单元测试，或者在某个非浏览器环境里换一份存储。
 *
 * 每个方法都是 async：即使 localStorage 本身是同步的，也把它包成 Promise，
 * 这样调用方写 `await settingsClient.get()`，将来换 fetch 实现不用改。
 */
export function createLocalSettingsClient(storage?: StorageLike): SettingsClient {
  /** 延迟取存储：不在模块加载时碰浏览器 API，服务端渲染 / node:test 都安全 */
  function store(): StorageLike | null {
    if (storage) return storage;
    try {
      return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
    } catch {
      // 某些隐私模式读 localStorage 本身就会抛异常
      return null;
    }
  }

  return {
    async get(): Promise<SettingsResult> {
      const s = store();
      if (!s) return fail(503, '本机存储不可用：浏览器可能禁用了 localStorage。');
      try {
        return ok(decodeSettings(s.getItem(SETTINGS_KEY)), 'local');
      } catch {
        return fail(500, '读取本机设置失败。');
      }
    },

    async put(next: UserSettings): Promise<SettingsResult> {
      const s = store();
      if (!s) return fail(503, '本机存储不可用：浏览器可能禁用了 localStorage。');
      try {
        const cleaned = cleanSettings(next);
        s.setItem(SETTINGS_KEY, encodeSettings(cleaned));
        // 返回「真正存下去的那份」，页面据此显示清洗后的样子
        return ok(cleaned, 'local');
      } catch {
        return fail(500, '保存失败：浏览器可能禁用了 localStorage 或剩余空间不足。');
      }
    },

    async delete(): Promise<SettingsResult> {
      const s = store();
      if (!s) return fail(503, '本机存储不可用：浏览器可能禁用了 localStorage。');
      try {
        s.removeItem(SETTINGS_KEY);
        return ok(cleanSettings(null), 'local');
      } catch {
        return fail(500, '删除本机设置失败。');
      }
    },
  };
}

/**
 * createHttpSettingsClient(endpoint, 可选 fetcher)：**预留的云端形状，现在不启用**。
 *
 * 它和本地实现满足同一个 SettingsClient 接口：
 *   GET    endpoint        → 取信封
 *   PUT    endpoint        → 提交 { version, data } 整份覆盖
 *   DELETE endpoint        → 删掉云端设置
 * 返回的 SettingsResult 与本地版一模一样，页面无感。
 *
 * 为什么现在就写它：光有一个接口类型，将来接云端时还是得现写请求细节、
 * 还可能和本地版的错误处理不一致。把形状先摆好，等于把「替换点」固定下来。
 * fetcher 可注入，是为了单元测试用假 fetch 验证 GET/PUT/DELETE 形状。
 *
 * ⚠️ 安全提醒：启用它 = 密钥离开本机。用户当前明确选择「暂时仍只存本机」，
 * 所以下面 settingsClient 仍然指向本地实现；真要切换时需要一并处理
 * 鉴权、传输加密、服务端不落日志等红线（见 lib/byok.ts 文件头）。
 */
export function createHttpSettingsClient(
  endpoint: string,
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>,
): SettingsClient {
  /** 单次请求：拼方法、拿响应、解析信封、翻成统一结果 */
  async function request(method: string, body?: SettingsEnvelope): Promise<SettingsResult> {
    const f = fetcher ?? ((input, init) => fetch(input, init));
    try {
      const res = await f(endpoint, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let parsed: unknown = null;
      try { parsed = text ? JSON.parse(text) as unknown : null; } catch { /* 非 JSON 当成空 */ }
      return {
        ok: res.ok,
        status: res.status,
        settings: decodeSettingsObject(parsed),
        source: res.ok ? 'cloud' : 'none',
        error: res.ok ? '' : `设置接口返回 ${res.status}，请稍后重试。`,
      };
    } catch {
      return fail(503, '设置接口连不上，请检查网络后重试。');
    }
  }

  return {
    get: () => request('GET'),
    put: (next) => request('PUT', {
      version: SETTINGS_ENVELOPE_VERSION,
      data: cleanSettings(next),
    }),
    delete: () => request('DELETE'),
  };
}

/**
 * 当前生效的设置接口：整个项目只有这一行决定「设置存哪」。
 * 将来接云端时，把它换成
 *   createHttpSettingsClient('/api/settings')
 * 即可，三个页面、清洗规则、导出导入都不用动。
 */
export const settingsClient: SettingsClient = createLocalSettingsClient();
