'use client';

/**
 * ============================================================
 * 文件：app/settings/page.tsx —— 设置页 /settings（BYOK 的操作台）
 * ============================================================
 *
 * 【这个页面是干什么的】
 * 项目现在是一个「AI 壳」：要付费的服务都由使用者自己提供密钥。
 * 这个页面就是填这些东西的地方：
 *   ① 联网搜索 / 网页抓取用的 Tavily key
 *   ② 内置 6 家厂商的覆盖配置（换 key、换接口地址、换模型名、调上下文上限）
 *   ③ 自己新增厂商（名称 + 接口地址 + 模型名 + key + 参数）
 *   ④ 图片厂商：制作图片用的另一套清单（地址 + 出图模型名 + key），
 *      和聊天厂商分开，避免把聊天 key 发到出图端点去
 *   ⑤ 「限制与预算」：项目里所有写死的数值上限（圆桌单次发言输出、上下文预算、
 *      超时、限流、草稿字数、图片提示词与张数……）都登记在 lib/limits.ts，
 *      这里按分组自动生成表单，默认值一字不改，用户想调哪一项就调哪一项。
 *   ⑥ 「界面偏好 · 安静模式」：一键收起聊天页的分析卡与统计徽章。
 *      只是条件渲染，不改数据、不改请求，关掉就原样回来。
 *
 * 【密钥存哪、会不会泄露】
 * 当前整份设置（含密钥）只存**当前浏览器**的 localStorage，不上传、不写服务端文件。
 * 用户已明确「后面要是有后端的话也要上传」：届时把接口层换成 HTTP 实现，
 * 设置会随 buildUploadEnvelope() 的版本信封（带 keyPolicy 标记）一起上传，
 * 需要同时补鉴权 / HTTPS / 服务端加密存储 / 不落日志；**现在没有启用**。
 * 收发都走 lib/settings-store.ts 的 settingsClient（仿 HTTP 的 get / put / delete）：
 * 本页不再直接碰 localStorage，将来接云端只换接口层的那一行实现，页面不动。
 * 发消息时，聊天页只会把「本次可能用到的那几家」放进请求体发给自己的服务端，
 * 由 lib/byok.ts 的 byokForRequest() 挑；服务端清洗后直接用，不写日志、不进账本、
 * 不进响应头、不回显、不进导出文件（见 lib/models.ts 的新红线注释）。
 * 界面上永远只显示后四位掩码（maskKey），输入框用 password 类型，
 * placeholder 写「当前：****1234，留空表示不修改」，绝不把已存的明文填回输入框。
 *
 * 【为什么新增厂商只用「地址 + 模型名 + key」三项】
 * 绝大多数厂商都提供 OpenAI 兼容接口，@ai-sdk/openai-compatible 是万能适配器：
 * 换个 baseURL 就能接，不必为每家单独装一个 SDK 包。
 * 所以「添加不同厂家的 key」和「同步加入圆桌」都不需要改注册表代码 ——
 * 保存后回聊天页，新厂商会出现在下拉框和多模型协作的候选里。
 *
 * 【为什么不引新依赖、不用 UI 库】
 * 折叠一律用原生 <details>，样式沿用项目的 Tailwind + zinc 色系，
 * 保持「零额外请求、不碰主链路」的一贯做法；UI 美化是后面单独的一轮工作。
 */

// useEffect：组件显示出来之后才去读 localStorage（浏览器 API 不能写在渲染期）。
// useRef：拿到隐藏的「选择文件」输入框，用按钮间接触发它。
// useState：页面自己要记的几份状态。
import { useEffect, useRef, useState } from 'react';
// Link：Next.js 官方的页面间导航组件。用 <a href="/"> 会被 ESLint 的
// no-html-link-for-pages 规则拦下，且整页刷新会丢掉客户端状态；Link 走客户端路由。
import Link from 'next/link';
import {
  cleanSettings,
  maskKey,
  isCustomId,
  mergeProviderOptions,
  exportSettings,
  parseSettingsImport,
  BUILTIN_IDS,
  MAX_PROVIDERS,
  MIN_CONTEXT_BUDGET,
  MAX_CONTEXT_BUDGET,
  MIN_OUTPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
  DEFAULT_CONTEXT_BUDGET,
  type UserSettings,
  type ProviderSetting,
} from '@/lib/byok';
// 限制注册表：表单的定义、默认值、允许范围、分组、环境变量文本全从这里来。
// 设置页不自己抄一份数字，避免「界面显示的范围」和「服务端真正夹的范围」对不上。
import { limitOf, limitGroups, envLines, type LimitOverrides, type LimitKey, type LimitDef } from '@/lib/limits';
// 图片制作的纯逻辑：厂商形状、默认地址 / 模型名、id 前缀都从这里来，
// 设置页不自己抄一份常量，与服务端 /api/image 用的是同一份规则。
import { IMAGE_PREFIX, DEFAULT_IMAGE_BASE_URL, DEFAULT_IMAGE_MODEL, type ImageProvider } from '@/lib/image';
// 设置的统一「接口层」：本页只认识 get / put 两个异步方法，
// 不关心背后是 localStorage 还是将来的云端接口。详见 lib/settings-store.ts 文件头。
import { settingsClient } from '@/lib/settings-store';

/** 内置 6 家在界面上的中文名，和 lib/models.ts 的 MODELS 表一致 */
const BUILTIN_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  deepseek: 'DeepSeek',
  compat: '兼容端点',
  tencent: '腾讯云',
};

/**
 * downloadText：纯前端下载，不需要服务端接口。
 * 字符串 → Blob（内存里的文件）→ 临时地址 → 隐藏的 <a download> 点一下 → 释放内存。
 * 和聊天页导出会话用的是同一套写法，这里复制一份是为了设置页不依赖首页组件。
 */
function downloadText(filename: string, content: string) {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * ProviderCard：一家厂商的编辑卡片（纯展示组件，自己不存状态）。
 * 内置与自定义共用同一张卡，区别只在于「能不能改名字 / 能不能删除」。
 *
 * 【为什么用 defaultValue 而不是 value】
 * 密钥输入框刻意**不受控**：value 不绑明文（否则等于把已存的 key 回显到界面上），
 * defaultValue="" 让浏览器自己保管用户正在敲的字，onChange 时再写回父组件的 state。
 * 留空表示「不改这把 key」，placeholder 里显示当前掩码就是这个意思。
 */
function ProviderCard({
  item, builtin, onChange, onRemove,
}: {
  item: ProviderSetting;
  builtin: boolean;
  onChange: (next: ProviderSetting) => void;
  onRemove: (id: string) => void;
}) {
  // patch：只改一个字段，其余字段原样保留。展开语法 {...item, ...p} 会造一份新对象，
  // React 靠「对象换了」才能发现变化并重渲染，直接改 item.xxx 是不行的。
  const patch = (p: Partial<ProviderSetting>) => onChange({ ...item, ...p });
  // 数字输入框的值可能是空串或非法数字。Number('') 是 0，
  // 但对「上下文上限」来说 0 会被纯函数层夹到最小值 2000，而不是回到默认 12000，
  // 所以空串时给它一个明确的兜底值；输出 token 的 0 本来就是「不覆盖」，兜底 0 即可。
  // 范围最终仍由 cleanSettings 统一夹，这里只做最简单的转换，不重复写一套校验规则。
  const num = (v: string, fallback = 0) => (v.trim() === '' ? fallback : Number(v));

  return (
    <details className="rounded border px-3 py-2 text-sm">
      <summary className="cursor-pointer">
        {builtin ? BUILTIN_LABELS[item.id] : (item.label || item.id)}
        <span className="ml-2 text-xs text-zinc-400">{maskKey(item.apiKey)}</span>
        {!item.enabled && <span className="ml-2 text-xs text-amber-600 dark:text-amber-400">· 已停用</span>}
      </summary>

      <div className="mt-3 flex flex-col gap-2">
        {/* 自定义厂商要显示名；内置厂商的名字由注册表决定，这里不允许改，避免两边对不上 */}
        {!builtin && (
          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            显示名
            <input value={item.label} onChange={e => patch({ label: e.target.value })}
              placeholder="例如：我的中转站" maxLength={40}
              className="rounded border px-2 py-1 text-sm" />
          </label>
        )}

        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          API key（留空表示不修改，当前 {maskKey(item.apiKey)}）
          <input type="password" defaultValue="" onChange={e => patch({ apiKey: e.target.value })}
            placeholder={item.apiKey ? `当前：${maskKey(item.apiKey)}` : '还没填 key'}
            autoComplete="off" className="rounded border px-2 py-1 text-sm" />
        </label>

        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          接口地址 baseURL（内置厂商留空 = 用官方 SDK 自带地址）
          <input value={item.baseURL} onChange={e => patch({ baseURL: e.target.value })}
            placeholder="https://api.example.com/v1" maxLength={300}
            className="rounded border px-2 py-1 text-sm" />
        </label>

        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          模型名（留空 = 用注册表保底名或环境变量）
          <input value={item.model} onChange={e => patch({ model: e.target.value })}
            placeholder="例如：gpt-4o-mini" maxLength={120}
            className="rounded border px-2 py-1 text-sm" />
        </label>

        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            上下文上限（字符，{MIN_CONTEXT_BUDGET}~{MAX_CONTEXT_BUDGET}）
            <input type="number" value={item.contextBudget} min={MIN_CONTEXT_BUDGET} max={MAX_CONTEXT_BUDGET}
              onChange={e => patch({ contextBudget: num(e.target.value, DEFAULT_CONTEXT_BUDGET) })}
              className="w-40 rounded border px-2 py-1 text-sm" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            单次最大输出 token（0 = 用服务端默认值）
            <input type="number" value={item.maxOutputTokens} min={0} max={MAX_OUTPUT_TOKENS}
              onChange={e => patch({ maxOutputTokens: num(e.target.value) })}
              className="w-40 rounded border px-2 py-1 text-sm" />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={item.enabled}
              onChange={e => patch({ enabled: e.target.checked })} />
            启用（关掉可保留配置但暂时不用）
          </label>
          {!builtin && (
            <button type="button" onClick={() => onRemove(item.id)}
              className="rounded border px-2 py-1 text-zinc-500 hover:text-red-600 dark:hover:text-red-400">
              删除这家
            </button>
          )}
        </div>
        <p className="text-xs leading-relaxed text-zinc-400">
          上限范围由 lib/byok.ts 统一夹住：输出 token 最小 {MIN_OUTPUT_TOKENS}、默认上下文 {DEFAULT_CONTEXT_BUDGET} 字符。
          上下文预算同时影响聊天页的「预算预演」与服务端的真实裁剪，两边共用一份纯函数。
        </p>
      </div>
    </details>
  );
}

/**
 * ImageProviderCard：一家「出图厂商」的编辑卡片（纯展示，自己不存状态）。
 *
 * 和上面聊天厂商的 ProviderCard 是同一套写法，但字段更少：
 * 出图端点只需要「地址 + 模型名 + key」，没有上下文预算 / 输出 token 这类
 * 聊天专属参数。密钥输入框同样刻意不受控（defaultValue=""），
 * 绝不把已存的明文 key 填回界面上。
 *
 * 【为什么地址和模型名都有默认值提示】
 * 留空地址 = OpenAI 官方兼容地址，留空模型名 = gpt-image-1；
 * 但用户要接的是自己那家中转站 / 本地出图服务时，改成自己的即可。
 */
function ImageProviderCard({ item, onChange, onRemove }: {
  item: ImageProvider;
  onChange: (next: ImageProvider) => void;
  onRemove: (id: string) => void;
}) {
  // patch：只改一个字段，其余原样保留；展开语法造一份新对象，React 才能发现变化
  const patch = (p: Partial<ImageProvider>) => onChange({ ...item, ...p });
  return (
    <details className="rounded border px-3 py-2 text-sm">
      <summary className="cursor-pointer">
        {item.label || item.id}
        <span className="ml-2 text-xs text-zinc-400">{maskKey(item.apiKey)}</span>
        {!item.enabled && <span className="ml-2 text-xs text-amber-600 dark:text-amber-400">· 已停用</span>}
      </summary>
      <div className="mt-3 flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          显示名
          <input value={item.label} onChange={e => patch({ label: e.target.value })}
            placeholder="例如：我的出图端点" maxLength={40}
            className="rounded border px-2 py-1 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          API key（留空表示不修改，当前 {maskKey(item.apiKey)}）
          <input type="password" defaultValue="" onChange={e => patch({ apiKey: e.target.value })}
            placeholder={item.apiKey ? `当前：${maskKey(item.apiKey)}` : '还没填 key'}
            autoComplete="off" className="rounded border px-2 py-1 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          接口地址 baseURL（留空 = {DEFAULT_IMAGE_BASE_URL}）
          <input value={item.baseURL} onChange={e => patch({ baseURL: e.target.value })}
            placeholder={DEFAULT_IMAGE_BASE_URL} maxLength={300}
            className="rounded border px-2 py-1 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          出图模型名（留空 = {DEFAULT_IMAGE_MODEL}）
          <input value={item.model} onChange={e => patch({ model: e.target.value })}
            placeholder={DEFAULT_IMAGE_MODEL} maxLength={120}
            className="rounded border px-2 py-1 text-sm" />
        </label>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={item.enabled}
              onChange={e => patch({ enabled: e.target.checked })} />
            启用（关掉可保留配置但暂时不用）
          </label>
          <button type="button" onClick={() => onRemove(item.id)}
            className="rounded border px-2 py-1 text-zinc-500 hover:text-red-600 dark:hover:text-red-400">
            删除这家
          </button>
        </div>
        <p className="text-xs leading-relaxed text-zinc-400">
          会去请求这个地址下的 /images/generations，请只填你自己信任的端点。
          尺寸 / 质量 / 张数等参数在「制作图片」页选，上限在下面的「图片制作」组里调。
        </p>
      </div>
    </details>
  );
}

/**
 * LimitRow：一条限制的数字输入框。
 *
 * 【为什么显示值仍用 limitOf() 算】
 * limits 里只存「和默认值不同」的项。界面要显示的是「这次真正生效的数」，
 * 没改过就显示默认值，所以统一走 limitOf(limits, key)，不直接读 limits[key]。
 *
 * 【为什么要有「本地草稿」draft —— 修掉「数字填了就弹回」】
 * 以前输入框的 value 直接绑这个 limitOf 结果：每敲一个字，父级 limits 变了，
 * limitOf 又把值夹回允许区间并写回输入框。想输 20000 先敲的 "2" 会立刻变成 min，
 * 想清空重输时空串会立刻跳回默认值 —— 看起来就是「改不动 / 存不进去」。
 * 现在输入框只绑自己这份字符串草稿，允许空串与中间态；
 * 失焦（onBlur）时才规范成夹范围后的显示值，保存时再由 cleanSettings 最终清洗。
 *
 * editingRef 记「用户此刻是否正盯着这个框」：正在输入时不让外部值覆盖草稿，
 * 避免「恢复默认 / 本组恢复默认 / 导入设置 / 保存回填」与敲字互相打架。
 */
function LimitRow({ def, limits, onSet, onReset }: {
  def: LimitDef;
  limits: LimitOverrides;
  onSet: (key: LimitKey, raw: string) => void;
  onReset: (key: LimitKey) => void;
}) {
  const value = limitOf(limits, def.key);
  const changed = value !== def.fallback;
  const [draft, setDraft] = useState(String(value));
  const editingRef = useRef(false);
  // 外部值变化时同步草稿；和项目其它恢复类副作用一样放进 queueMicrotask，符合 ESLint 规则。
  useEffect(() => {
    queueMicrotask(() => {
      if (!editingRef.current) setDraft(String(value));
    });
  }, [value]);
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b py-2 last:border-b-0">
      <label className="flex w-64 flex-col gap-1 text-xs text-zinc-500">
        {def.label}（{def.unit}）
        <input type="number" value={draft} min={def.min} max={def.max}
          onFocus={() => { editingRef.current = true; }}
          onChange={e => { setDraft(e.target.value); onSet(def.key, e.target.value); }}
          onBlur={() => {
            editingRef.current = false;
            setDraft(String(limitOf(limits, def.key)));
          }}
          className="w-40 rounded border px-2 py-1 text-sm" />
      </label>
      <div className="mt-4 flex-1 text-xs leading-relaxed text-zinc-400">
        <div>默认 {def.fallback} · 可调 {def.min} ~ {def.max} · {def.scope === 'server' ? '服务端环境变量' : def.scope === 'client' ? '仅本机' : '随请求生效'}</div>
        <div>{def.note}</div>
        {def.envName && <div className="mt-1 font-mono text-zinc-500">{def.envName}</div>}
      </div>
      {changed && (
        <button type="button" onClick={() => onReset(def.key)}
          className="mt-4 rounded border px-2 py-1 text-xs text-zinc-500">恢复默认</button>
      )}
    </div>
  );
}

/**
 * LimitsPanel：整个「限制与预算」区，按 limitGroups() 自动生成。
 *
 * 【为什么数据驱动而不是手写几十个 input】
 * 注册表里现在有 51 项（含「图片制作」组与「流中失败自动重试」三项），以后还会加。表单从同一份定义生成，
 * 新增一项只需在 lib/limits.ts 加一条，界面自动出现，不会漏也不会两边对不上。
 *
 * 【server 级项怎么调】
 * 它们不能随请求体走（否则任何人都能把自己的限流放大），所以这一组额外给一段
 * 可复制的环境变量文本：填到 .env.local 或托管平台的面板里，重启后生效。
 * 这仍然算「在设置里调」，同时没有给访客留绕过成本防线的口子。
 */
function LimitsPanel({ limits, onChange }: {
  limits: LimitOverrides;
  onChange: (next: LimitOverrides) => void;
}) {
  const groups = limitGroups();
  const changedCount = Object.keys(limits).length;
  const envText = envLines(limits).join('\n');

  function onSet(key: LimitKey, raw: string) {
    const next = { ...limits };
    // 空串 / 非数字表示「删掉这项覆盖，回到默认」；Number('') 是 0，必须先判空串。
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) delete next[key];
    else next[key] = n;
    onChange(next);
  }
  function onReset(key: LimitKey) {
    const next = { ...limits };
    delete next[key];
    onChange(next);
  }
  function resetGroup(defs: LimitDef[]) {
    const next = { ...limits };
    for (const d of defs) delete next[d.key];
    onChange(next);
  }

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
        <span>共 {groups.reduce((n, g) => n + g.items.length, 0)} 项可调，已改 {changedCount} 项</span>
        <button type="button" onClick={() => onChange({})}
          className="rounded border px-2 py-1">全部恢复默认</button>
      </div>

      {groups.map(g => {
        const changed = g.items.filter(d => limitOf(limits, d.key) !== d.fallback).length;
        const isServer = g.items[0]?.scope === 'server';
        return (
          <details key={g.group} className="rounded border px-3 py-2">
            <summary className="cursor-pointer text-sm">
              {g.group} · {g.items.length} 项
              {changed > 0 && <span className="ml-2 text-xs text-amber-600 dark:text-amber-400">已改 {changed} 项</span>}
            </summary>
            <div className="mt-2">
              {isServer && (
                <p className="mb-2 text-xs leading-relaxed text-zinc-400">
                  这一组是服务端进程级全局状态，不能随请求体走：否则任何访客都能构造请求放大自己的限流。
                  请在下面调好，复制环境变量文本填到 .env.local 或托管平台的环境变量面板，重启后生效。
                </p>
              )}
              {g.items.map(d => (
                <LimitRow key={d.key} def={d} limits={limits} onSet={onSet} onReset={onReset} />
              ))}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {changed > 0 && (
                  <button type="button" onClick={() => resetGroup(g.items)}
                    className="rounded border px-2 py-1 text-xs text-zinc-500">本组恢复默认</button>
                )}
                {isServer && (
                  <button type="button"
                    onClick={() => { void navigator.clipboard?.writeText(envText); }}
                    className="rounded border px-2 py-1 text-xs text-zinc-500">复制环境变量文本</button>
                )}
              </div>
              {isServer && <pre className="mt-2 overflow-x-auto rounded bg-zinc-50 p-2 text-xs dark:bg-zinc-900">{envText}</pre>}
            </div>
          </details>
        );
      })}
    </div>
  );
}

/** 设置页组件本身。Next.js 会把这个默认导出渲染成 /settings 路由 */
export default function SettingsPage() {
  // 整份设置。初始值给一份干净的空设置，真正的读取放在 useEffect 里，
  // 因为 localStorage 是浏览器 API，不能在服务端渲染 / 渲染期直接碰。
  const [settings, setSettings] = useState<UserSettings>(() => cleanSettings(null));
  // 一句中文提示，存/导入/清空后告诉用户结果，3 秒后自动消失
  const [hint, setHint] = useState('');
  // 是否正在保存：接口层是异步的（将来可能是真的网络请求），
  // 按钮据此变灰并显示「保存中…」，避免连点或让人以为点了没反应。
  const [saving, setSaving] = useState(false);
  // 导出时是否包含明文密钥：默认 false（脱敏导出更安全）
  const [withKeys, setWithKeys] = useState(false);
  // 隐藏的文件选择框，由「导入设置」按钮触发
  const fileRef = useRef<HTMLInputElement>(null);

  /** 显示一句提示，3 秒后清掉；不弹窗打断操作 */
  function say(text: string) {
    setHint(text);
    window.setTimeout(() => setHint(''), 3000);
  }

  /** 副作用 ①：页面显示后，走接口层取一次设置（get ≈ HTTP GET） */
  useEffect(() => {
    // settingsClient.get() 是异步的，结果在 .then 回调里才拿到。
    // 把 setState 放进回调，天然符合 ESLint「不许在 effect 同步体里 setState」的规则；
    // 也是「显示后立刻读」，且将来换成真正的网络请求时这里一行都不用改。
    void settingsClient.get().then(res => {
      setSettings(res.settings);   // 失败时接口层也会给一份干净的空设置
      if (!res.ok) say(res.error || '读取设置失败，已显示空设置。');
    });
  }, []);

  /**
   * upsert：新增或替换一家厂商的配置。
   * 这里刻意**不**调用 cleanSettings —— 用户刚点「添加厂商」时地址、模型名还没填完，
   * 一洗就会把这张还没填好的卡丢掉。清洗统一留到「保存」与「请求体」两处做。
   */
  function upsert(next: ProviderSetting) {
    setSettings(prev => ({
      ...prev,
      providers: [...prev.providers.filter(p => p.id !== next.id), next],
    }));
  }

  /** remove：从列表里删掉一家（只改本机 state，点保存才写回 localStorage） */
  function remove(id: string) {
    setSettings(prev => ({ ...prev, providers: prev.providers.filter(p => p.id !== id) }));
  }

  /** 添加一家自定义厂商：给一个合法代号与一组可直接改的默认值 */
  function addProvider() {
    if (settings.providers.length >= MAX_PROVIDERS) {
      say(`最多 ${MAX_PROVIDERS} 家，先删掉不用的再添加。`);
      return;
    }
    // Date.now().toString(36) 是小写字母 + 数字，符合 cleanId 的「只允许 [a-z0-9-]」。
    // 放在点击回调里调用，不在渲染期，符合 react-hooks/purity 规则。
    const id = `custom-${Date.now().toString(36)}`;
    upsert({
      id,
      label: '新厂商',
      baseURL: 'https://api.example.com/v1',
      model: 'model-name',
      apiKey: '',
      contextBudget: DEFAULT_CONTEXT_BUDGET,
      maxOutputTokens: 0,
      enabled: true,
    });
    say('已添加一张空白厂商卡，填好地址、模型名与 key 后点保存。');
  }

  /** upsertImage：新增或替换一家「出图厂商」。和 upsert 一样先不清洗，留到保存时洗 */
  function upsertImage(next: ImageProvider) {
    setSettings(prev => ({
      ...prev,
      imageProviders: [...prev.imageProviders.filter(p => p.id !== next.id), next],
    }));
  }

  /** removeImage：删掉一家出图厂商（只改本机 state，点保存才写回 localStorage） */
  function removeImage(id: string) {
    setSettings(prev => ({ ...prev, imageProviders: prev.imageProviders.filter(p => p.id !== id) }));
  }

  /** 最多能加几家出图厂商：来自限制注册表 imageMaxProviders，设置页可调 */
  function maxImageProviders() {
    return limitOf(settings.limits, 'imageMaxProviders');
  }

  /**
   * addImageProvider(seed)：添加一张出图厂商卡。
   * seed 可选：从聊天厂商复制配置时把地址 / 模型名 / key 预先填进来。
   * 和聊天厂商一样用 Date.now().toString(36) 造合法 id（只允许小写字母数字连字符）。
   */
  function addImageProvider(seed: Partial<ImageProvider> = {}) {
    const cap = maxImageProviders();
    if (settings.imageProviders.length >= cap) {
      say(`最多 ${cap} 家图片厂商（可在「图片制作」组里调），先删掉不用的再添加。`);
      return;
    }
    const id = `${IMAGE_PREFIX}${Date.now().toString(36)}`;
    upsertImage({
      id,
      label: '新出图厂商',
      baseURL: DEFAULT_IMAGE_BASE_URL,
      model: DEFAULT_IMAGE_MODEL,
      apiKey: '',
      enabled: true,
      ...seed,
    });
    say(seed.apiKey
      ? '已从聊天厂商复制配置；请确认模型名是出图模型，再点保存。'
      : '已添加一张空白出图厂商卡，填好地址、模型名与 key 后点保存。');
  }

  /**
   * copyFromChat()：把「第一家已配好 key 的聊天厂商」复制成一家出图厂商。
   * 为什么要有这个按钮：同一家中转站常常同时提供聊天和出图端点，
   * 用户不必把地址与 key 再敲一遍；复制后仍可单独改模型名。
   * 内置厂商的 baseURL 一般是空的（用官方 SDK 自带地址），这时补官方兼容地址。
   */
  function copyFromChat() {
    const source = settings.providers.find(p => p.enabled && Boolean(p.apiKey));
    if (!source) { say('还没有配好 key 的聊天厂商可复制。'); return; }
    addImageProvider({
      label: `${source.label || source.id}（出图）`,
      baseURL: source.baseURL || DEFAULT_IMAGE_BASE_URL,
      model: source.model || DEFAULT_IMAGE_MODEL,
      apiKey: source.apiKey,
    });
  }

  /**
   * save()：走接口层的 put（≈ HTTP PUT 整份覆盖）。
   * 清洗、信封、错误翻译都在 lib/settings-store.ts 里做，本页只负责
   * ① 显示「保存中」② 按返回的 ok / status 给一句中文结果 ③ 把清洗后的值回填界面。
   * 这样将来接云端时，按钮行为、提示文案、界面回填全部不用改。
   */
  async function save() {
    if (saving) return;          // 连点两下只发一次
    setSaving(true);
    try {
      const res = await settingsClient.put(settings);
      if (!res.ok) { say(res.error || `保存失败（${res.status}）。`); return; }
      setSettings(res.settings);   // 让界面显示「清洗后真正存下」的样子
      // base 传空数组，所以数出来的是「自定义厂商」的可用数；内置覆盖项也已保存，
      // 只是它们走注册表清单，不在这份计数里。文案如实分开说，不凑一个含糊的数字。
      const usable = mergeProviderOptions([], res.settings.providers).filter(m => m.configured);
      // 出图厂商单独报数：它走的是另一套清单，不混进上面的自定义厂商数字里。
      const imageUsable = res.settings.imageProviders.filter(p => p.enabled && Boolean(p.apiKey)).length;
      // source 由接口层给：现在是 local，将来接云端会自动说「云端」，不用改这里。
      const where = res.source === 'cloud' ? '云端' : '本机浏览器';
      say(`已保存到${where}：${usable.length} 家自定义厂商可用（内置覆盖项也已保存），${imageUsable} 家出图厂商可用，返回聊天页即生效。`);
    } finally {
      setSaving(false);
    }
  }

  /** 导出：默认脱敏；勾选后才带明文，按钮旁写明风险 */
  function exportFile() {
    downloadText('stardust-settings.json', exportSettings(settings, withKeys));
    say(withKeys ? '已导出含明文密钥的文件，请务必保管好，不要分享。' : '已导出脱敏设置（不含密钥）。');
  }

  /** 导入：只读文本 + 纯函数清洗，坏文件给中文提示，不白屏 */
  async function importFile(file: File) {
    try {
      const parsed = parseSettingsImport(await file.text());
      if (!parsed) { say('导入失败：不是本应用导出的设置文件。'); return; }
      setSettings(parsed);
      say('已读入设置，检查后点「保存」才会写回本机。');
    } catch {
      say('导入失败：文件读不出来。');
    }
  }

  /** 清空：只清内存里的 state，点保存才真正写回，避免误触直接丢数据 */
  function clearAll() {
    setSettings(cleanSettings(null));
    say('已清空编辑区，点「保存」后才会写回本机。');
  }

  // 内置 6 家：从注册表名单生成「已有覆盖」或「空白覆盖」的卡，
  // 空白卡不写进 state，只在界面上临时显示，用户填了任意字段才 upsert。
  // 这样默认设置页不会一打开就往 localStorage 塞 6 条空配置。
  const builtins = BUILTIN_IDS.map(id => {
    const found = settings.providers.find(p => p.id === id);
    return found ?? {
      id,
      label: BUILTIN_LABELS[id],
      baseURL: '',
      model: '',
      apiKey: '',
      contextBudget: DEFAULT_CONTEXT_BUDGET,
      maxOutputTokens: 0,
      enabled: true,
    } satisfies ProviderSetting;
  });
  const customs = settings.providers.filter(p => isCustomId(p.id));
  // 有多少家偏离了默认预算，如实报数，不编造「当前选中厂商」这种设置页并不知道的信息。
  const tunedCount = settings.providers.filter(p => p.contextBudget !== DEFAULT_CONTEXT_BUDGET).length;

  return (
    <main className="mx-auto max-w-3xl p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">设置 · 密钥与模型</h1>
        <div className="flex gap-2">
          <Link href="/image" className="rounded border px-3 py-1 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
            制作图片
          </Link>
          <Link href="/" className="rounded border px-3 py-1 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
            ← 返回聊天
          </Link>
        </div>
      </div>

      <p className="mt-3 text-sm leading-relaxed text-zinc-500">
        这个项目是一个 AI 壳：模型调用与联网搜索的费用都由你自己的密钥承担。
        密钥只保存在当前浏览器的 localStorage，发消息时只把本次用到的那几家随请求发给自己的服务端；
        服务端不写日志、不进证据账本、不进响应头、不进导出文件。界面只显示后四位掩码。
        环境变量里的旧 key 仍然作为兜底：这里没填的项照旧工作。
      </p>

      {/* ① Tavily：联网搜索与网页抓取共用一把 key */}
      <section className="mt-6 rounded border p-4">
        <h2 className="text-base font-medium">联网搜索（Tavily）</h2>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          给「联网搜索」与「网页正文抓取」两个工具用。不填则回退服务端环境变量 TAVILY_API_KEY；
          两处都没有时，模型调用工具会得到一句中文提示，不会让整条回答崩掉。
        </p>
        <label className="mt-3 flex flex-col gap-1 text-xs text-zinc-500">
          Tavily API key（当前 {maskKey(settings.tavilyApiKey)}）
          <input type="password" defaultValue="" autoComplete="off"
            onChange={e => setSettings(prev => ({ ...prev, tavilyApiKey: e.target.value }))}
            placeholder={settings.tavilyApiKey ? `当前：${maskKey(settings.tavilyApiKey)}` : 'tvly-…'}
            className="rounded border px-2 py-1 text-sm" />
        </label>
        {settings.tavilyApiKey && (
          <button type="button" onClick={() => setSettings(prev => ({ ...prev, tavilyApiKey: '' }))}
            className="mt-2 rounded border px-2 py-1 text-xs text-zinc-500">清除这把 key</button>
        )}
      </section>

      {/* ② 内置 6 家的覆盖配置 */}
      <section className="mt-6 rounded border p-4">
        <h2 className="text-base font-medium">内置厂商 · 覆盖配置</h2>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          只填要改的项即可：换一把 key、把官方地址换成中转站、换个模型名，或单独调上下文上限。
          留空表示沿用注册表 / 环境变量；勾选「停用」可暂时屏蔽某家（连环境变量里的旧 key 一起盖掉）。
        </p>
        <div className="mt-3 flex flex-col gap-2">
          {builtins.map(item => (
            <ProviderCard key={item.id} item={item} builtin onChange={upsert} onRemove={remove} />
          ))}
        </div>
      </section>

      {/* ③ 自定义厂商：新增后自动同步进下拉框与圆桌候选 */}
      <section className="mt-6 rounded border p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium">自定义厂商 · {customs.length}/{MAX_PROVIDERS}</h2>
          <button type="button" onClick={addProvider}
            className="rounded border px-3 py-1 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
            添加厂商
          </button>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          填「接口地址 + 模型名 + API key」即可接入任何 OpenAI 兼容端点。
          保存后返回聊天页，新厂商会自动出现在模型下拉框与「多模型协作」的候选里，
          不需要改代码或重新构建。地址会由服务端真的去请求，请只填你自己信任的端点。
        </p>
        <div className="mt-3 flex flex-col gap-2">
          {customs.length === 0 ? (
            <div className="text-sm text-zinc-400">还没有自定义厂商，点右上角「添加厂商」开始。</div>
          ) : (
            customs.map(item => (
              <ProviderCard key={item.id} item={item} builtin={false} onChange={upsert} onRemove={remove} />
            ))
          )}
        </div>
      </section>

      {/* ④ 图片厂商：制作图片专用的另一套清单，和聊天厂商互不干扰 */}
      <section className="mt-6 rounded border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">图片厂商 · {settings.imageProviders.length}/{maxImageProviders()}</h2>
          <div className="flex gap-2">
            <button type="button" onClick={copyFromChat}
              className="rounded border px-3 py-1 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
              从聊天厂商复制
            </button>
            <button type="button" onClick={() => addImageProvider()}
              className="rounded border px-3 py-1 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
              添加图片厂商
            </button>
          </div>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          给「制作图片」用：填 OpenAI 兼容端点的地址、出图模型名与 key，服务端会请求它的
          <code className="mx-1 rounded bg-zinc-100 px-1 dark:bg-zinc-800">/images/generations</code>。
          和上面的聊天厂商完全分开，不会把聊天 key 发到出图端点；同一家中转站两边都要用时，
          点「从聊天厂商复制」即可，再检查一遍模型名是不是出图模型。
          保存后到「制作图片」页就能选到这些厂商。
        </p>
        <div className="mt-3 flex flex-col gap-2">
          {settings.imageProviders.length === 0 ? (
            <div className="text-sm text-zinc-400">
              还没有图片厂商。可以点「添加图片厂商」，或先在内置 / 自定义厂商里配好 key 再复制过来。
            </div>
          ) : settings.imageProviders.map(item => (
            <ImageProviderCard key={item.id} item={item}
              onChange={upsertImage} onRemove={removeImage} />
          ))}
        </div>
      </section>

      {/* ⑤ 限制与预算：所有写死的数值上限都在这里调 */}
      <section className="mt-6 rounded border p-4">
        <h2 className="text-base font-medium">限制与预算 · 最大自由度</h2>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          项目里所有「写死的数」都登记在 lib/limits.ts：默认值与改造前完全一致，不改就是原行为。
          每项都给了比默认值宽得多的允许区间，区间内随便调，越界会在保存时自动夹回边界，不会让功能坏掉。
          「随请求生效」的项在保存后下一次发消息就生效；「仅本机」的项立刻影响这台浏览器的界面；
          「服务端环境变量」那组需要复制文本到部署环境后重启。
        </p>
        <LimitsPanel limits={settings.limits}
          onChange={next => setSettings(prev => ({ ...prev, limits: next }))} />
      </section>

      {/* ⑥ 界面偏好：安静模式开关。
          它是「元功能」：把前面几批做出来的分析卡与统计徽章收进一个可选层，
          打开后聊天页退回纯聊天。只影响渲染、不改任何数据或请求，
          所以关掉开关后界面与记录逐行恢复原样，不会弄巧成拙。
          字段存在 UserSettings 里、随 settingsClient 读写，
          和密钥 / 限制 / 厂商配置是同一条设置通道，将来接云端会一起跟着走。 */}
      <section className="mt-6 rounded border p-4">
        <h2 className="text-base font-medium">界面偏好 · 安静模式</h2>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          打开后，聊天页收起「上下文预算预演 / 证据账本 / 分歧矩阵 / 发送前一眼」这些分析卡，
          并隐藏用量、工具统计、首字延迟、运行统计与事件时间线等统计徽章，界面退回纯聊天。
          只是不渲染：数据照常收集、功能照常可用，关掉立刻全部回来，不丢任何记录；
          钉住、复制、重新生成、目录、导入导出与图片 / 设置入口都保留。
          这里勾选后点「保存设置」生效；聊天页右上角也有同一个开关，会立即写回。
        </p>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={settings.quietMode}
            onChange={e => setSettings(prev => ({ ...prev, quietMode: e.target.checked }))} />
          开启安静模式（默认关闭）
        </label>
      </section>

      {/* ⑦ 保存 / 导入导出 / 清空 */}
      <section className="mt-6 rounded border p-4">
        <h2 className="text-base font-medium">保存到本机</h2>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          编辑只改页面里的临时状态，点「保存」才会写回 localStorage；返回聊天页后重新读取即生效。
          目前有 {tunedCount} 家单独设置了上下文预算（默认 {DEFAULT_CONTEXT_BUDGET} 字符），
          已调整 {Object.keys(settings.limits).length} 项限制；
          聊天页的「预算预演」与服务端真实裁剪会用同一份值。
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => { void save(); }} disabled={saving}
            className="rounded border px-4 py-2 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50">
            {saving ? '保存中…' : '保存设置'}
          </button>
          <button type="button" onClick={() => fileRef.current?.click()}
            className="rounded border px-3 py-2 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">导入设置</button>
          <button type="button" onClick={exportFile}
            className="rounded border px-3 py-2 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">导出设置</button>
          <label className="flex items-center gap-1 text-xs text-zinc-500">
            <input type="checkbox" checked={withKeys} onChange={e => setWithKeys(e.target.checked)} />
            含明文密钥导出（有泄露风险）
          </label>
          <button type="button" onClick={clearAll}
            className="rounded border px-3 py-2 text-sm text-zinc-500">清空编辑区</button>
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) void importFile(f);
              // 每次都清空 value，连选同一个文件也能再次触发 onChange
              e.target.value = '';
            }} />
        </div>
        {hint && <div className="mt-3 text-sm text-zinc-500">{hint}</div>}
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          导出默认脱敏（只留厂商骨架、清空所有密钥），可以放心分享配置结构；
          勾选「含明文密钥导出」后文件里就是完整密钥，务必自己保管。
          导入只认本应用导出的格式，坏文件会被纯函数挡下并给中文提示。
        </p>
      </section>
    </main>
  );
}
