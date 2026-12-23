'use client';

/**
 * ============================================================
 * 文件：app/image/page.tsx —— 图片工作台 /image
 * ============================================================
 *
 * 【这个页面是干什么的】
 * 项目新增的「制作图片」能力的操作台：写一段画面描述，选厂商、尺寸、质量、
 * 风格、张数，点生成 → 调 /api/image → 看到图片 → 下载。
 * 最近几次的结果还会存在本机，刷新页面不会丢。
 *
 * 【为什么是独立页面，不做成聊天里的一个按钮】
 * 出图是用户主动发起的重操作：参数多、耗时长、一次可能好几张。
 * 独立页面能把这些参数和预览摊开，聊天页 2000 行的主链路一行都不用改，
 * 也就不会出现「为了加功能反而把原本好用的聊天弄坏」。
 * 聊天页左侧栏给一个入口，点进来即可，来回用 Link 客户端导航不丢状态。
 *
 * 【密钥怎么走（和整个项目的 AI 壳口径一致）】
 * 设置页 /settings → localStorage（只存本机）
 *   → 本页用 imageForRequest() 只挑「选中的那一家」放进请求体
 *   → /api/image 清洗后转发给用户自己填的端点，用完即弃。
 * 本页不显示、不保存、不打印任何明文 key，界面只显示厂商显示名。
 *
 * 【为什么状态这么多却不用状态库】
 * 都是这一个页面自己的表单状态，useState 足够。
 * 数据清洗规则一律 import lib/image.ts 与 lib/limits.ts 的纯函数，
 * 本页只负责「读 localStorage + 发请求 + 渲染」，不自己抄一份校验。
 *
 * 【零基础提示】
 * 'use client' 表示这个组件在浏览器里跑；useEffect 是「页面显示之后」
 * 才去做的事（比如读 localStorage），不能直接写在渲染过程中。
 */
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import Link from 'next/link';
// BYOK：读设置、清洗设置、生成「只带这一家图片厂商」的最小请求体。
import { cleanSettings, imageForRequest, SETTINGS_KEY, type UserSettings } from '@/lib/byok';
// 限制注册表：提示词字数、张数、超时、历史条数都从用户设置里现取。
import { limitOf } from '@/lib/limits';
// 图片纯逻辑：白名单、历史清洗、展示用的 src 计算全在这一份里。
import {
  IMAGE_SIZES, IMAGE_QUALITIES, IMAGE_STYLES, IMAGE_HISTORY_KEY,
  cleanSize, cleanQuality, cleanStyle, cleanImageHistory, appendImageHistory,
  type ImageResult, type ImageHistoryItem,
} from '@/lib/image';
import { ImageGallery } from '@/components/image-gallery';

/** 一句提示，3 秒后自动消失；不弹窗打断操作 */
function useHint() {
  const [hint, setHint] = useState('');
  function say(text: string) {
    setHint(text);
    window.setTimeout(() => setHint(''), 3000);
  }
  return { hint, say };
}

/** 图片工作台页面本身。Next.js 会把这个默认导出渲染成 /image 路由 */
export default function ImagePage() {
  // 整份本机设置。初始值给干净空设置，真正读取放在 useEffect 里。
  const [settings, setSettings] = useState<UserSettings>(() => cleanSettings(null));
  // 表单状态：画面描述 / 尺寸 / 质量 / 风格 / 一次几张 / 用哪家
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState('auto');
  const [quality, setQuality] = useState('auto');
  const [style, setStyle] = useState('auto');
  const [count, setCount] = useState(1);
  const [providerId, setProviderId] = useState('');
  // 请求状态：是否正在生成、错误信息、本次结果
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImageResult | null>(null);
  // 本机历史：最近几次生成的记录（含图片数据），限量由设置页决定
  const [history, setHistory] = useState<ImageHistoryItem[]>([]);
  const { hint, say } = useHint();
  // 标记「历史已经从 localStorage 读过」，避免首次渲染把空数组写回去覆盖旧数据
  const loadedRef = useRef(false);

  // 限制值现取现用：没在设置页调过就得到注册表里的默认值。
  const lim = settings.limits;
  const maxPromptChars = limitOf(lim, 'imagePromptChars');
  const maxCount = limitOf(lim, 'imageMaxCount');
  const maxHistoryItems = limitOf(lim, 'imageHistoryItems');
  const timeoutMs = limitOf(lim, 'imageTimeoutMs');
  const maxProviders = limitOf(lim, 'imageMaxProviders');

  // 可用的图片厂商：必须启用且填了 key。没 key 的「骨架」不会出现在下拉框。
  const usable = settings.imageProviders.filter(p => p.enabled && Boolean(p.apiKey)).slice(0, maxProviders);
  // 下拉框没特意选时，默认用清单里第一家；提交时也用这个值。
  const activeId = providerId || usable[0]?.id || '';
  const tooLong = prompt.length > maxPromptChars;

  /** 副作用 ①：页面显示后读一次本机设置，仍走 cleanSettings 全流程清洗 */
  useEffect(() => {
    // 整段放进 queueMicrotask：ESLint 不允许在 effect 同步体里直接 setState，
    // 放到微任务里既是「显示后立刻读」，也符合规则。
    queueMicrotask(() => {
      try {
        const raw = localStorage.getItem(SETTINGS_KEY);
        setSettings(cleanSettings(raw ? JSON.parse(raw) : null));
      } catch {
        setSettings(cleanSettings(null));
      }
    });
  }, []);

  /** 副作用 ②：设置读好后读本机出图历史，按限制值清洗并限量 */
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const raw = localStorage.getItem(IMAGE_HISTORY_KEY);
        setHistory(cleanImageHistory(raw ? JSON.parse(raw) : [], maxHistoryItems, lim));
      } catch {
        setHistory([]);
      }
      loadedRef.current = true;
    });
  }, [maxHistoryItems, lim]);

  /** 副作用 ③：历史变化后写回本机（读历史之前不写，防止覆盖） */
  useEffect(() => {
    if (!loadedRef.current) return;
    try {
      localStorage.setItem(IMAGE_HISTORY_KEY, JSON.stringify(history));
    } catch {
      // 图片数据可能很大，触到浏览器存储上限时安静跳过，不影响页面使用
    }
  }, [history]);

  /**
   * generate()：点「生成图片」时触发。
   * 只做三件事：拼请求体 → fetch /api/image → 把结果放进界面和本机历史。
   * 参数不在本页清洗也能跑（服务端会再洗一次），但提交前先过白名单
   * 能让界面提示和真正发出去的形状一致，避免「看起来选了、其实被丢掉」。
   */
  async function generate(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = prompt.trim();
    if (!text || tooLong || busy || !activeId) return;
    setError('');
    setResult(null);
    setBusy(true);
    try {
      const res = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image: {
            prompt: text,
            size: cleanSize(size),
            quality: cleanQuality(quality),
            style: cleanStyle(style),
            count,
            providerId: activeId,
          },
          // 只带选中的那一家出图厂商；聊天厂商一把都不带
          byok: imageForRequest(settings, activeId),
        }),
      });
      if (!res.ok) {
        // 服务端已经把错误翻成中文纯文本，直接显示即可
        setError((await res.text()).slice(0, 300) || '生成失败，请稍后重试。');
        return;
      }
      const data = await res.json() as ImageResult;
      setResult(data);
      // 把这次结果记进本机历史。id / 时间都在事件回调里算，不在渲染期取随机数。
      const item: ImageHistoryItem = {
        id: `img-${Date.now().toString(36)}`,
        at: Date.now(),
        prompt: data.prompt,
        size: data.size,
        quality: data.quality,
        style: data.style,
        providerId: data.providerId,
        model: data.model,
        images: data.images,
      };
      setHistory(prev => appendImageHistory(prev, item, maxHistoryItems));
      say(`已生成 ${data.images.length} 张，用时 ${(data.elapsedMs / 1000).toFixed(1)} 秒。`);
    } catch {
      setError('连不上本地服务，请确认 npm run dev 正在运行。');
    } finally {
      // 无论成功失败都要把按钮放出来，否则界面会一直卡在「生成中…」
      setBusy(false);
    }
  }

  /** 删一条历史：纯前端，改 state 后由副作用 ③ 写回 localStorage */
  function removeHistory(id: string) {
    setHistory(prev => prev.filter(x => x.id !== id));
  }

  return (
    <main className="mx-auto max-w-3xl p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">制作图片</h1>
        <div className="flex gap-2">
          <Link href="/settings"
            className="rounded border px-3 py-1 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
            设置 · 密钥与模型
          </Link>
          <Link href="/"
            className="rounded border px-3 py-1 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
            ← 返回聊天
          </Link>
        </div>
      </div>

      <p className="mt-3 text-sm leading-relaxed text-zinc-500">
        项目是一个 AI 壳：出图服务的费用由你自己的密钥承担。请先在设置页添加一家支持
        <code className="mx-1 rounded bg-zinc-100 px-1 dark:bg-zinc-800">/images/generations</code>
        的 OpenAI 兼容端点并填好 key，再回到这里生成。密钥只存本机浏览器，服务端不保管、不回显。
        参数默认值与允许范围都能在「设置 · 限制与预算 · 图片制作」里调。
      </p>

      {/* ① 生成表单 */}
      <form onSubmit={generate} className="mt-6 rounded border p-4">
        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          画面描述（提示词）· {prompt.length}/{maxPromptChars} 字符
          <textarea value={prompt} onChange={e => setPrompt(e.target.value)}
            maxLength={maxPromptChars} rows={4}
            placeholder="例如：赛博朋克风格的雨夜街角，霓虹倒影，电影感广角"
            className="rounded border px-2 py-1 text-sm" />
        </label>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            用哪一家（{usable.length} 家可用）
            <select value={activeId} onChange={e => setProviderId(e.target.value)}
              className="rounded border px-2 py-1 text-sm">
              {usable.length === 0 && <option value="">还没有可用厂商</option>}
              {usable.map(p => <option key={p.id} value={p.id}>{p.label}（{p.model}）</option>)}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            尺寸（可在常用值里选，也能自己写 512x768 这样的自定义值）
            {/* datalist 是浏览器原生的「可输入下拉建议」：既给自由度，又提示合法形状 */}
            <input value={size} onChange={e => setSize(e.target.value)} list="image-size-options"
              maxLength={20} className="rounded border px-2 py-1 text-sm" />
            <datalist id="image-size-options">
              {IMAGE_SIZES.map(s => <option key={s} value={s} />)}
            </datalist>
          </label>

          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            质量
            <select value={quality} onChange={e => setQuality(e.target.value)}
              className="rounded border px-2 py-1 text-sm">
              {IMAGE_QUALITIES.map(q => <option key={q} value={q}>{q}</option>)}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            风格（auto = 不传这个参数，兼容更多厂商）
            <select value={style} onChange={e => setStyle(e.target.value)}
              className="rounded border px-2 py-1 text-sm">
              {IMAGE_STYLES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            一次几张（上限 {maxCount}）
            <input type="number" min={1} max={maxCount} value={count}
              onChange={e => setCount(Number(e.target.value))}
              className="w-40 rounded border px-2 py-1 text-sm" />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy || tooLong || !activeId || !prompt.trim()}
            className="rounded border px-4 py-2 text-sm disabled:opacity-40">
            {busy ? '生成中…' : '生成图片'}
          </button>
          <span className="text-xs text-zinc-400">
            超时 {timeoutMs / 1000} 秒 · 按张计费，张数别一次开太大
          </span>
        </div>
        {tooLong && <p className="mt-2 text-xs text-red-600">提示词超过上限，请缩短后再生成。</p>}
        {error && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
        {hint && <p className="mt-2 text-sm text-zinc-500">{hint}</p>}
      </form>

      {/* ② 本次结果 */}
      {result && (
        <section className="mt-6 rounded border p-4">
          <h2 className="text-base font-medium">
            本次结果 · {result.images.length} 张（{result.model}）
          </h2>
          <p className="mt-1 text-xs text-zinc-400">
            尺寸 {result.size} · 质量 {result.quality} · 风格 {result.style} · 用时 {(result.elapsedMs / 1000).toFixed(1)} 秒
          </p>
          <div className="mt-3"><ImageGallery items={result.images} /></div>
        </section>
      )}

      {/* ③ 本机历史：刷新后仍在，条数由 imageHistoryItems 控制 */}
      <section className="mt-6 rounded border p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium">本机出图记录 · {history.length}/{maxHistoryItems}</h2>
          {history.length > 0 && (
            <button type="button" onClick={() => setHistory([])}
              className="rounded border px-2 py-1 text-xs text-zinc-500">清空记录</button>
          )}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          只存在当前浏览器，刷新后仍在；不含密钥。图片本体可能占用较多空间，
          条数或图片大小可在设置页的「图片制作」组里调。
        </p>
        <div className="mt-3 flex flex-col gap-2">
          {history.length === 0 ? (
            <div className="text-sm text-zinc-400">还没有出图记录，生成一次就会出现在这里。</div>
          ) : history.map(item => (
            <details key={item.id} className="rounded border px-3 py-2">
              <summary className="cursor-pointer text-sm">
                {item.prompt.slice(0, 40) || '（无描述）'}
                <span className="ml-2 text-xs text-zinc-400">
                  {item.images.length} 张 · {item.size} · {item.model}
                </span>
              </summary>
              <div className="mt-2 flex flex-col gap-2">
                <ImageGallery items={item.images} />
                <button type="button" onClick={() => removeHistory(item.id)}
                  className="self-start rounded border px-2 py-1 text-xs text-zinc-500">
                  删除这条记录
                </button>
              </div>
            </details>
          ))}
        </div>
      </section>
    </main>
  );
}
