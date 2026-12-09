'use client';

/**
 * ============================================================
 * 文件：app/page.tsx —— 聊天页面（用户看到的整个界面）
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 左侧是会话列表（新建 / 切换 / 删除），右侧是消息区和输入框。
 * 它负责：选厂商、发消息、把模型一个字一个字蹦出来的过程显示出来、
 * 停止生成、把对话存到浏览器里（刷新不丢）、显示 token 用量和首字延迟。
 *
 * 【'use client' 是什么意思】
 * Next.js 默认把组件放在服务端渲染。但这里要用 useState、useEffect、
 * localStorage、事件点击，这些都只能在浏览器里跑，所以第一行必须写
 * 'use client'，把本文件标记成「客户端组件」。
 * 注意：父级 app/layout.tsx 仍是服务端组件，两者并不冲突。
 *
 * 【数据是怎么流动的】
 *   用户打字 → submit() → useChat 的 sendMessage()
 *     → DefaultChatTransport 发 POST 到 /api/chat（带上选中的 model / preset / mode）
 *     → 服务端边生成边用 SSE 把片段推回来
 *     → useChat 自动更新 messages，界面随之重渲染
 *     → 一轮结束（status 变 ready）后把消息写进 localStorage
 *
 * 【几个新手名词】
 * - hook：useXxx 开头的函数，是 React 提供的「能力」，只能在组件里调用。
 * - useState：一个「值变了就自动刷新界面」的变量，返回 [当前值, 修改函数]。
 * - useRef：一个「改了不会刷新界面」的小盒子，适合记时间戳、记标记位。
 * - useEffect：界面渲染完之后要做的「副作用」，比如发请求、读写本地存储。
 *   末尾的 [...] 是依赖数组：只有里面的值变了，这个 effect 才重新执行。
 * - localStorage：浏览器自带的小仓库，只能存字符串，刷新页面也不会丢。
 *   JSON.stringify 把对象变成字符串，JSON.parse 把字符串变回对象。
 * - 泛型 <ChatUIMessage>：给「消息」这个类型附加我们自定义的字段类型，
 *   写错字段时编辑器会提醒。
 *
 * 【为什么好几个 setState 都包在 queueMicrotask 里】
 * 本项目打开的 ESLint 规则禁止「在 useEffect 里同步调用 setState」
 * （会造成多余的连续渲染）。把更新放进回调里就合规了。
 * 这不是业务需求，是工具链要求，别随手删掉。
 */

// ── 依赖 ──────────────────────────────────────────────────
// react：界面基础能力。SyntheticEvent 是表单提交事件的类型，
//        用来替代已被标记为弃用的 FormEvent（用法一样，都是 e.preventDefault()）。
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
// @ai-sdk/react：useChat 是 AI SDK 提供的「聊天状态管理器」。
// 注意 7.x 里它不再管输入框，也不再提供 append()/handleSubmit，
// 发消息要用 sendMessage({ text })，消息内容要读 message.parts。
import { useChat } from '@ai-sdk/react';
// ai：DefaultChatTransport 负责「把请求发到哪个接口」；UIMessage 是一条消息的类型。
import { DefaultChatTransport, type UIMessage } from 'ai';
// 自己写的 Markdown 渲染组件：把模型返回的 Markdown 源码变成带样式的标题/列表/代码块。
// 路径里的 @/ 指向项目根目录（tsconfig.json 的 paths 已配置）。
import { Markdown } from '@/components/markdown';
// 工具调用卡片：把流式返回的 webSearch 片段显示成「搜索中 / 完成 / 来源」
import { ToolCards } from '@/components/tool-card';

// 预设角色清单：PRESETS 是下拉框的选项，DEFAULT_PRESET_ID 是初始值。
// route.ts 用的是同一份文件，保证前后端认的是同一批 id，不会写岔。
import { PRESETS, DEFAULT_PRESET_ID } from '@/lib/presets';


// ── 类型定义：只是给编辑器看的「形状说明」，运行不存在 ──────

/** 下拉框里的一项：内部代号、显示名、这家有没有配好 key */
type ModelOption = { id: string; label: string; configured: boolean };

/** 左侧会话列表里的一项：唯一 id、标题、最后更新时间（毫秒时间戳） */
type ChatSession = { id: string; title: string; updatedAt: number };

/**
 * 挂在「一条助手消息」上的额外信息（metadata）。
 * 服务端在生成结束时把这些塞进流里，随消息传回前端并一起存进 localStorage。
 *
 * 【为什么每个字段都带问号（可选）】
 *   ① 有些厂商不返回 token 用量，那就是 undefined；
 *   ② 更重要：这里在给以后的多模型功能预留位置。
 *      你现在浏览器里存着的旧会话，消息里压根没有 model/round/preset/toolStats/citations，
 *      加了问号才不会一读历史就报错（缺了就是 undefined）。
 *
 * 【每个字段各自干什么】
 *   usage     这条回答花了多少 token（输入 / 输出 / 合计）
 *   model     这条回答是哪个厂商生成的 —— 以后「多模型并排」靠它区分谁是谁
 *   round     第几轮发言 —— 以后「圆桌讨论」靠它把同一轮的话归到一起
 *   preset    生成这条回答时用的哪个角色 —— 切角色不回溯历史，
 *             留着它才能在界面上标出「这条是翻译模式答的」
 *   toolStats 这条回答背后的工具调用账单（调了几次、读了多少正文、有没有被预算挡下、
 *            是不是用「深度研究」模式生成的）
 *   citations 这条回答引用了哪些本地知识块 —— 界面上的「引用资料」区块读它，
 *            老消息没有这个字段就不显示，同样靠可选问号兼容
 */
type ChatMetadata = {
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  model?: string;
  round?: number;
  preset?: string;
  toolStats?: {
    toolCalls?: number;
    webSearch?: number;
    webFetch?: number;
    fetchedChars?: number;
    blocked?: number;
    budget?: number;
    research?: boolean;
  };
  // v2 RAG：这条回答引用了哪些本地知识块。
  // 带问号是必须的 —— 升级前存下的老消息没有这个字段，
  // 不加问号一读历史会话就会报错。
  citations?: {
    id: string;        // 知识块编号，如 "c1"
    title: string;     // 块标题，界面上显示它
    score: number;     // 相关度 0~1，显示时保留两位小数
    matched: string[]; // 命中了哪些词，用来解释「为什么引用它」
  }[];
};


/** 把上面的 metadata 类型「贴」到标准消息类型上，这样写 message.metadata.usage 才有提示 */
type ChatUIMessage = UIMessage<ChatMetadata>;

// ── localStorage 的三个键 ─────────────────────────────────
// 为什么要分三个：会话列表、当前选中哪个会话、每个会话的消息，各存各的，互不覆盖。
const INDEX_KEY = 'stardust-chat:sessions';   // 存「所有会话的目录」（ChatSession[]）
const ACTIVE_KEY = 'stardust-chat:active';    // 存「当前会话的 id」这个字符串
/** 每个会话的消息单独一个键：stardust-chat:messages:<会话id> */
const msgKey = (id: string) => `stardust-chat:messages:${id}`;
/** 生成一个短随机 id：Math.random 转 36 进制后取一小段，够本地使用 */
const newId = () => Math.random().toString(36).slice(2, 10);
/** 用第一条用户消息的前 20 个字当会话标题；内容为空就回退成「新会话」 */
const titleOf = (text: string) => text.trim().slice(0, 20) || '新会话';
/**
 * presetLabel(id)：把预设 id 翻译成中文名，用来在消息下方标「这条是哪个角色答的」。
 * 找不到就返回空字符串 —— 早期存下来的消息没有 preset 字段，界面上自然不显示。
 * 写成一个纯函数放组件外面，因为它不需要任何状态，每次重新创建反而浪费。
 */
const presetLabel = (id?: string) => PRESETS.find(p => p.id === id)?.label ?? '';
/**
 * toolSummary(stats)：把服务端的工具统计拼成一句短文字。
 * 没有统计、或一次工具都没调时返回空字符串 —— 普通聊天不显示这一行。
 * 写成纯函数放组件外，不需要任何状态，也不会参与重新渲染的计算。
 */
function toolSummary(stats?: ChatMetadata['toolStats']) {
  if (!stats || !stats.toolCalls) return '';
  const parts = [`工具 ${stats.toolCalls}/${stats.budget ?? '—'} 次`];
  // 只有真的读过网页才显示字符数，纯搜索时这行更短
  if (stats.webFetch) parts.push(`读取 ${stats.fetchedChars ?? 0} 字符`);
  // 被预算挡下时明确写出来，避免用户以为「工具 6/6 次」是正常完成
  if (stats.blocked) parts.push(`${stats.blocked} 次因预算未执行`);
  return parts.join(' · ');
}


/**
 * textOf(message)：把一条消息里所有文本片段拼成一个字符串。
 * AI SDK 7.x 的一条消息由多个 part 组成（文本、图片、工具调用……），
 * 聊天场景下我们暂时只关心文本，所以过滤掉其他类型。
 * 渲染 Markdown 时传整段文本比分段渲染更准确（代码块不会被切断）。
 */
const textOf = (message: ChatUIMessage) =>
  message.parts.map(part => (part.type === 'text' ? part.text : '')).join('');
/**
 * errorText(error)：前端侧的最后一层翻译。
 * 服务端已经给了中文，但有一种情况它管不到：
 * 请求根本发不出去（dev server 没启动 / 断网），此时 error.message
 * 是浏览器给的 "Failed to fetch"，得在这里换成人话。
 */
const errorText = (error: Error) =>
  /failed to fetch|networkerror|load failed/i.test(error.message)
    ? '连不上服务器：请确认 npm run dev 仍在运行、网络是否正常。'
    : error.message;

/**
 * Home()：整个页面组件。Next.js 会把 app/page.tsx 的默认导出渲染成首页 "/"。
 * 下面先声明一堆状态和副作用，最后 return 一段 JSX（长得像 HTML 的界面描述）。
 */
export default function Home() {
  // ── 状态（值一变，界面就重新渲染）──────────────────────
  const [input, setInput] = useState('');                    // 输入框里当前的文字
  const [options, setOptions] = useState<ModelOption[]>([]); // 可用的厂商列表
  const [selected, setSelected] = useState('deepseek');       // 下拉框当前选中的厂商
  const [preset, setPreset] = useState(DEFAULT_PRESET_ID);     // 选中的角色（只影响之后新发的消息）
  // 运行模式：'chat' = 普通聊天，'research' = 深度研究（后端会先查证再回答）。
  // 用字符串字面量类型，写错值 TypeScript 会直接报错，比 boolean 更容易扩展第三种模式。
  // 和 preset 一样是「只影响之后新发的消息」，不改历史，所以不需要存进 localStorage。
  const [mode, setMode] = useState<'chat' | 'research'>('chat');

  const [sessions, setSessions] = useState<ChatSession[]>([]); // 左侧会话列表
  const [activeId, setActiveId] = useState('');               // 当前正在看的会话 id
  const [ttft, setTtft] = useState<number | null>(null);     // 首字延迟（毫秒），null = 还没测到
  const [copiedId, setCopiedId] = useState('');                // 刚复制过的那条消息 id，用来把按钮临时变成「已复制」

  // ── ref（改了不会触发渲染，只用来「记住」某件事）────────
  const restoredRef = useRef(false);              // 标记「历史是否已经恢复过」，防止重复执行
  const startedAtRef = useRef<number | null>(null); // 记下这一轮点「发送」的时刻，用来算首字延迟
  const listRef = useRef<HTMLDivElement>(null);    // 消息滚动容器，自动滚到底部要用它
  const stickRef = useRef(true);                   // 用户是否「贴着底部」看（往上翻历史时不要强行拉回去）

  /**
   * 副作用 ①：页面一打开，去 /api/models 问「哪些厂商能用」。
   * 依赖数组是 []，表示只在组件第一次挂载时跑一次。
   * .then / .catch 里的 setState 在回调中，符合 lint 规则。
   * 请求失败时给个兜底项，保证页面至少还能发消息，不至于白屏。
   */
  useEffect(() => {
    fetch('/api/models')
      .then(r => r.json())
      .then((list: ModelOption[]) => {
        const usable = list.filter(m => m.configured);   // 只留配好 key 的
        setOptions(usable);
        if (usable.length > 0) setSelected(usable[0].id); // 默认选中第一个
      })
      .catch(() => setOptions([{ id: 'deepseek', label: 'DeepSeek（默认）', configured: true }]));
  }, []);

  /**
   * transport：告诉 useChat「把消息发到哪个接口」。
   * useMemo 让它只创建一次；如果每次渲染都 new 一个新的，
   * 会打断正在进行的流式请求。
   */
  const transport = useMemo(
    () => new DefaultChatTransport<ChatUIMessage>({ api: '/api/chat' }),
    [],
  );

  /**
   * useChat 是聊天的大脑，一次帮我们管好：
   *   messages    当前会话的全部消息
   *   setMessages 手动替换消息（切换/恢复会话时用）
   *   sendMessage 发一条新消息
   *   stop        中断生成
   *   status      当前状态：submitted(已提交) / streaming(流式输出中) / ready(空闲) / error(出错)
   *   error       最近一次错误
   */
    const { messages, setMessages, sendMessage, stop, regenerate, clearError, status, error } =
    useChat<ChatUIMessage>({ transport });

  /** 只要还在提交或输出中，就禁用发送、新建、切换、删除，避免消息写错会话 */
  const busy = status === 'submitted' || status === 'streaming';

  /**
   * 副作用 ②：挂载时从 localStorage 恢复「会话列表 + 当前会话的消息」。
   *
   * 为什么整段包在 queueMicrotask 里：ESLint 禁止在 useEffect 同步体里 setState，
   * 放进回调就合规了（见文件顶部说明）。
   * 为什么用 restoredRef：这个 effect 可能被执行多次，只恢复一次，
   * 否则用户刚发的新消息会被旧数据覆盖回去。
   *
   * 兼容处理：如果找到了早期版本用的单键 'stardust-chat:messages'，
   * 就把它迁移成一个叫「历史会话」的会话，避免升级后旧对话凭空消失。
   */
  // ① 恢复
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    queueMicrotask(() => {
      try {
        const list = JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]') as ChatSession[];
        if (list.length > 0) {
          const id = localStorage.getItem(ACTIVE_KEY) ?? '';
          const valid = list.find(s => s.id === id)?.id ?? list[0].id; // id 失效就退回第一个
          setSessions(list);
          setActiveId(valid);
          const raw = localStorage.getItem(msgKey(valid));
          if (raw) setMessages(JSON.parse(raw) as ChatUIMessage[]);
          return;
        }
        const legacy = localStorage.getItem('stardust-chat:messages');
        const first: ChatSession = {
          id: newId(), title: legacy ? '历史会话' : '新会话', updatedAt: Date.now(),
        };
        if (legacy) {
          localStorage.setItem(msgKey(first.id), legacy);
          localStorage.removeItem('stardust-chat:messages');
          setMessages(JSON.parse(legacy) as ChatUIMessage[]);
        }
        setSessions([first]);
        setActiveId(first.id);
      } catch {
        // 存储里的 JSON 坏了、或浏览器禁用了 localStorage：当成全新会话，别让页面崩
        const first: ChatSession = { id: newId(), title: '新会话', updatedAt: Date.now() };
        setSessions([first]);
        setActiveId(first.id);
      }
    });
  }, [setMessages]);

  /**
   * 副作用 ③：把当前会话的消息写回 localStorage。
   *
   * 三个守卫条件：
   *   !restoredRef.current → 还没恢复完，别写（否则空数组会把历史清空）
   *   !activeId            → 还没选中会话
   *   status !== 'ready'   → 只在「一轮生成结束」时写一次。
   *                          流式过程中 messages 每个字都变，逐帧写会卡。
   *
   * messages 为空时改成 removeItem：这样「新建会话 / 删除会话」后
   * 旧历史不会残留、刷新也不会又冒出来（这是早期版本的已知遗留，已修）。
   *
   * 注意：本 effect 里只有 localStorage 操作，没有任何 setState —— 这是刻意的，
   * 为了不触发 set-state-in-effect 那条 lint 规则。
   */
  // ② 保存消息
  useEffect(() => {
    if (!restoredRef.current || !activeId || status !== 'ready') return;
    try {
      if (messages.length === 0) localStorage.removeItem(msgKey(activeId));
      else localStorage.setItem(msgKey(activeId), JSON.stringify(messages));
      localStorage.setItem(ACTIVE_KEY, activeId);
    } catch { /* ignore */ }
  }, [messages, status, activeId]);

  /**
   * 副作用 ④：会话列表本身也要持久化（标题、新建、删除都靠它）。
   * 同样只写 localStorage、不 setState，理由同上。
   */
  // ③ 会话索引
  useEffect(() => {
    if (!restoredRef.current || sessions.length === 0) return;
    try { localStorage.setItem(INDEX_KEY, JSON.stringify(sessions)); } catch { /* ignore */ }
  }, [sessions]);

  /**
   * 副作用 ⑤：测「首字延迟」——从点发送到第一个字出现过了多久。
   * status 变成 streaming，就说明服务端第一个片段已经到了。
   * 用 performance.now()（高精度计时，单位毫秒）减去发送时刻。
   * setTtft 放进 queueMicrotask 回调，同样是为了满足 lint 规则。
   * ttft !== null 的判断保证一轮只测一次；下一轮 submit 会把它重置为 null。
   */
  // ④ 首字延迟：status 变 streaming 即首个 chunk 到达；setState 放进回调
  useEffect(() => {
    if (status !== 'streaming' || startedAtRef.current === null || ttft !== null) return;
    const ms = Math.round(performance.now() - startedAtRef.current);
    queueMicrotask(() => setTtft(ms));
  }, [status, ttft]);

  /**
   * 副作用 ⑥：消息一变就把滚动条移到底部。
   *
   * 为什么依赖 messages：流式输出时每来一个字 messages 都会变，
   * 它天然就是「有新内容」的信号，不需要额外监听事件。
   *
   * 为什么先看 stickRef：如果用户正往上翻看历史，强行拉到底会让他读不下去。
   * 只有他本来就在底部附近（120px 内）才自动跟随。
   * 本 effect 只改 DOM 的 scrollTop，不 setState，符合 lint 规则。
   */
  useEffect(() => {
    const el = listRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  /**
   * handleScroll()：用户手动滚动时，更新「是否贴着底部」这个标记。
   * scrollHeight = 内容总高度，scrollTop = 已滚动的距离，clientHeight = 可视高度，
   * 三者相减就是「距底部还有多少像素」。改的是 ref，不会触发重新渲染。
   */
  function handleScroll() {
    const el = listRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  /**
   * submit(e)：点「发送」或按回车时触发。
   * e.preventDefault() 阻止表单默认的整页刷新（否则单页应用会重载）。
   * 守卫：空内容、正在生成、还没选中会话，都直接返回。
   * 然后记开始时间、重置上一轮的首字延迟、把消息交给 useChat，清空输入框。
   * body 里要带三个「当前选中的值」：model（厂商）、preset（角色）、mode（模式），
   * 它们会原样进 POST /api/chat 的请求体；不传服务端就收不到。
   * 最后更新会话标题：只有还叫「新会话」时才用第一句话覆盖，之后不再改。
   */
  function submit(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy || !activeId) return;
    clearError();   // 清掉上一轮残留的错误，否则旧提示会一直挂在界面上
    startedAtRef.current = performance.now();
    setTtft(null);
    // body 里的字段会原样进 POST /api/chat 的请求体。
    // model / preset / mode 都必须在每次 sendMessage 时传 ——
    // 它们不属于 transport 的固定配置，不传服务端就收不到。
    // ⚠️ 不能把 mode 写进上面的 transport：它用 useMemo([]) 只创建一次，
    // 闭包会锁死第一次渲染的 'chat'，之后切换下拉发出去的还是旧值。
    void sendMessage({ text }, { body: { model: selected, preset, mode } });

    setInput('');
    setSessions(prev => prev.map(s => s.id === activeId
      ? { ...s, title: s.title === '新会话' ? titleOf(text) : s.title, updatedAt: Date.now() }
      : s));
  }
  /**
   * retry()：点「重试」时触发。
   * regenerate() 会丢掉最后一条助手消息（如果失败时压根没生成出助手消息，
   * 就保留最后一条用户消息），带当前选中的厂商 / 角色 / 模式重新请求一次。
   * 必须传 { body: { model, preset, mode } } —— 不传 model 的话服务端收到的是
   * undefined，会被 resolveModel 判成「未知厂商」。
   */
  function retry() {
    if (busy) return;
    clearError();
    startedAtRef.current = performance.now();
    setTtft(null);
    // ⚠️ 这里最容易漏：regenerate 是「重发上一轮」。
    // 只传 model 不传 preset，用户选了「翻译」重试出来的却是通用助手；
    // 只传 model 不传 mode，用户选了「深度研究」重试却退回普通聊天。
    // sendMessage 和 regenerate 两个调用点必须同时改，
    // 否则会出现「同样的消息，重试前后风格 / 查证流程不一样」。
    void regenerate({ body: { model: selected, preset, mode } });
  }
  /**
   * copyMessage(message)：把一条助手消息的纯文本复制到剪贴板。
   *
   * 复制的是「Markdown 原文」而不是屏幕上的样子：
   * textOf() 只是把 parts 里的 text 拼起来，所以 # 标题、``` 代码块这些符号都在。
   * 这样粘到笔记软件或 GitHub 里还能保留结构，比复制一堆纯字更有用。
   *
   * navigator.clipboard 只在「安全上下文」可用（https 或 localhost）。
   * 如果用户是用 http://192.168.x.x 这种地址打开的，会走进 catch，
   * 这时不弹窗打扰，只在控制台留一条，按钮文字保持原样。
   */
  async function copyMessage(message: ChatUIMessage) {
    try {
      await navigator.clipboard.writeText(textOf(message));
      setCopiedId(message.id);
      // 1.5 秒后恢复成「复制全文」，给用户一个「点到了」的反馈
      setTimeout(() => setCopiedId(''), 1500);
    } catch {
      console.warn('复制失败：当前页面不在安全上下文，浏览器不允许访问剪贴板。');
    }
  }



  /**
   * switchTo(id)：点左侧某个会话时切换过去。
   * 先记新的 activeId，再从 localStorage 读出那个会话的消息并整批替换。
   * busy 时禁止切换：否则正在流出的字可能写进另一个会话的键里。
   * 读不到或数据坏了就当成空会话，保证不会崩。
   *
   * clearError()：error 是 useChat 的全局状态，不会随会话切换自动清空。
   * 不主动清的话，切到一个正常的会话里还会挂着上一个会话的错误提示，
   * 看起来像「这个会话也坏了」。
   */
  function switchTo(id: string) {
    if (id === activeId || busy) return;
    clearError();
    setActiveId(id);
    try {
      const raw = localStorage.getItem(msgKey(id));
      setMessages(raw ? (JSON.parse(raw) as ChatUIMessage[]) : []);
      localStorage.setItem(ACTIVE_KEY, id);
    } catch { setMessages([]); }
  }

  /**
   * createSession()：新建一个空会话，插到列表最前面，并切换过去。
   * 用 setMessages([]) 清空当前显示的消息；副作用 ③ 会顺带把旧键删掉，
   * 所以刷新后不会「复活」旧对话。
   *
   * setSessions(prev => [fresh, ...prev]) 用的是「函数式更新」：
   * 它拿到的是 React 手上最新的列表，而不是本次渲染时闭包里的旧 sessions。
   * 如果写成 [fresh, ...sessions]，极快连点两次「新建」时，
   * 第二次会基于旧列表覆盖第一次的结果，凭空丢掉一个会话。
   */
  function createSession() {
    if (busy) return;
    clearError();
    const fresh: ChatSession = { id: newId(), title: '新会话', updatedAt: Date.now() };
    setSessions(prev => [fresh, ...prev]);
    setActiveId(fresh.id);
    setMessages([]);
    try { localStorage.setItem(ACTIVE_KEY, fresh.id); } catch { /* ignore */ }
  }

  /**
   * removeSession(id)：删除一个会话。
   * 先删掉它单独存的消息键，再从目录里移除。
   * 如果删光了，就直接补一个全新的空会话（列表不能是空的）。
   * 如果删的正是当前会话，就自动切到剩下的第一个。
   * 同样先 clearError()：删掉的如果是出过错的那个会话，
   * 错误提示不该留在一个已经不存在的会话上。
   */
  function removeSession(id: string) {
    if (busy) return;
    clearError();
    try { localStorage.removeItem(msgKey(id)); } catch { /* ignore */ }
    const next = sessions.filter(s => s.id !== id);
    if (next.length === 0) {
      const fresh: ChatSession = { id: newId(), title: '新会话', updatedAt: Date.now() };
      setSessions([fresh]);
      setActiveId(fresh.id);
      setMessages([]);
      try { localStorage.setItem(ACTIVE_KEY, fresh.id); } catch { /* ignore */ }
      return;
    }
    setSessions(next);
    if (id === activeId) switchTo(next[0].id);
  }

  /**
   * ── 下面是界面（JSX），分左右两栏 ──────────────────────────
   *
   * <main>   最外层，横向排列（flex），占满整屏高度
   * <aside>  左栏固定宽度 12rem：
   *           「＋ 新建会话」按钮 → 会话列表（每项含切换按钮 + 删除 ×）→ 厂商下拉框
   * <section> 右栏占剩余宽度：
   *           标题栏（右侧显示首字延迟）→ 可滚动的消息区 → 输入表单
   *
   * className 里那些短词是 Tailwind CSS 的样式类，例如：
   *   flex = 弹性布局、gap-4 = 间距、rounded = 圆角、
   *   text-sm = 小字号、dark:bg-zinc-800 = 深色模式下的背景色、
   *   disabled:opacity-40 = 禁用时变半透明、overflow-y-auto = 内容多了可滚动。
   *
   * 消息渲染的两个关键点：
   *   - 文本要遍历 message.parts，只显示 type === 'text' 的片段（7.x 没有 message.content）
   *   - 助手消息若带 metadata.usage，就在气泡下方显示输入/输出/合计 token；
   *     厂商没返回时显示「—」，不会出现 undefined
   * 生成中（busy）把「发送」按钮换成「停止」，点击 stop() 会连带取消服务端请求
   * （因为 /api/chat 里传了 abortSignal: req.signal）。
   */
  return (
    <main className="mx-auto flex h-screen max-w-5xl gap-4 p-6">
      <aside className="flex w-48 shrink-0 flex-col gap-2">
        <button type="button" onClick={createSession} disabled={busy}
          className="rounded border px-3 py-2 text-sm disabled:opacity-40">＋ 新建会话</button>
        <div className="flex-1 space-y-1 overflow-y-auto">
          {sessions.map(s => (
            <div key={s.id}
              className={`flex items-center gap-1 rounded border px-2 py-1 text-sm ${s.id === activeId ? 'bg-zinc-200 dark:bg-zinc-700' : ''}`}>
              <button type="button" onClick={() => switchTo(s.id)} disabled={busy}
                className="flex-1 truncate text-left disabled:opacity-40" title={s.title}>{s.title}</button>
              <button type="button" onClick={() => removeSession(s.id)} disabled={busy}
                className="text-zinc-400 hover:text-red-600 disabled:opacity-40" aria-label="删除会话">×</button>
            </div>
          ))}
        </div>
               {/* 角色：决定「用哪种身份回答」，只影响之后新发的消息 */}
        <div className="flex flex-col gap-1">
          <label htmlFor="preset-select" className="text-xs text-zinc-500">角色</label>
          <select id="preset-select" value={preset} onChange={e => setPreset(e.target.value)}
            className="rounded border px-2 py-1 text-sm">
            {PRESETS.map(p => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </div>

        {/* 模型：决定「用哪家厂商答」 */}
        <div className="flex flex-col gap-1">
          <label htmlFor="model-select" className="text-xs text-zinc-500">模型</label>
          <select id="model-select" value={selected} onChange={e => setSelected(e.target.value)}
            className="rounded border px-2 py-1 text-sm">
            {options.length === 0 && <option value={selected}>加载中…</option>}
            {options.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div>
        {/* 模式：决定「这一轮要不要先查证再回答」。
            普通聊天 = 直接答；深度研究 = 后端叠加查证指令，并放宽超时与工具预算。
            选中的值由 submit() / retry() 放进请求体的 mode 字段发给 /api/chat。 */}
        <div className="flex flex-col gap-1">
          <label htmlFor="mode-select" className="text-xs text-zinc-500">模式</label>
          <select id="mode-select" value={mode}
            onChange={e => setMode(e.target.value as 'chat' | 'research')}
            className="rounded border px-2 py-1 text-sm">
            <option value="chat">普通聊天</option>
            <option value="research">深度研究</option>
          </select>
        </div>

      </aside>

      <section className="flex min-w-0 flex-1 flex-col gap-4">
        <header className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">StardustChat</h1>
          {ttft !== null && <span className="text-xs text-zinc-500">首字 {ttft} ms</span>}
        </header>
        <div ref={listRef} onScroll={handleScroll} className="flex-1 space-y-4 overflow-y-auto rounded border p-4">
          {messages.length === 0 && <p className="text-sm text-zinc-500">还没有消息，问点什么吧。</p>}
               {/* 第二个参数 i 是数组下标，用来判断「是不是最后一条」 */}
          {messages.map((message, i) => (

            <div key={message.id} className={message.role === 'user' ? 'text-right' : 'text-left'}>
              <div className="mb-1 text-xs text-zinc-500">{message.role === 'user' ? '你' : '助手'}</div>
              {message.role === 'assistant' ? (
                /* 助手：走 Markdown 渲染 —— 标题、列表、表格、代码块都会变成真正的样式，
                   代码块右上角还会浮现「复制」按钮（在 components/markdown.tsx 里实现） */
                               <div className="inline-block max-w-[85%] rounded border border-zinc-200 px-3 py-2 text-left dark:border-zinc-700">
                  {/* 工具卡片放在回答上方：先看到搜索过程，再看到基于结果生成的回答 */}
                  <ToolCards parts={message.parts} />

                  {/* 没有纯文本时不渲染空 Markdown，避免搜索期间多出一块空白 */}
                  {textOf(message) && <Markdown text={textOf(message)} />}

                  {/* 引用资料：只在真的检索命中时显示，放在回答下方、同一张卡片里。
                      为什么不塞进底部操作栏：那一行已经放了用量 / 工具 / 按钮，
                      引用属于「这条回答的依据」，跟着正文更合理。
                      [1] [2] 用下标 +1，和后端 ragBlock 注入的编号严格对应；
                      score.toFixed(2) 把 0.6666… 收成 0.67，纯显示层的事。 */}
                  {message.metadata?.citations && message.metadata.citations.length > 0 && (
                    <div className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-500 dark:border-zinc-700">
                      <div className="mb-1">引用资料</div>
                      <ul className="space-y-1">
                        {message.metadata.citations.map((c, idx) => (
                          <li key={c.id}>
                            <span className="opacity-70">[{idx + 1}]</span> {c.title}
                            <span className="opacity-60"> · 相关度 {c.score.toFixed(2)}</span>
                            {c.matched.length > 0 && (
                              <span className="opacity-60"> · 命中 {c.matched.join(' / ')}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

              ) : (
                /* 用户：保持纯文本 + whitespace-pre-wrap。
                   不用 Markdown 是有意的 —— 用户输入里的 * 和 # 应该原样显示，不该被当语法解析 */
                <div className="inline-block max-w-[85%] whitespace-pre-wrap rounded bg-zinc-100 px-3 py-2 text-left text-sm dark:bg-zinc-800">
                  {textOf(message)}
                </div>
              )}
              {/* 助手消息的底部操作栏：用量 · 工具统计 · 复制全文 · 重新生成 · 角色 · 研究模式标记 */}
              {message.role === 'assistant' && (
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-400">
                  {/* 用量：厂商没返回时整块不显示，比显示一排「—」干净 */}
                  {message.metadata?.usage && (
                    <span>
                      累计 {message.metadata.usage.totalTokens ?? '—'} tokens（输入 {message.metadata.usage.inputTokens ?? '—'} / 输出 {message.metadata.usage.outputTokens ?? '—'}）
                    </span>
                  )}

                  {/* 工具调用统计：普通聊天（没调工具）时整块不显示 */}
                  {toolSummary(message.metadata?.toolStats) && (
                    <span>{toolSummary(message.metadata?.toolStats)}</span>
                  )}

                  {/* 复制全文：拿 message.parts 里的文本，不读 DOM */}
                  <button type="button" onClick={() => void copyMessage(message)}
                    className="hover:text-zinc-600 dark:hover:text-zinc-200">
                    {copiedId === message.id ? '已复制' : '复制全文'}
                  </button>

                  {/* 重新生成：只画在最后一条助手消息上。
                      因为 regenerate() 只会重发「最后一轮」—— 如果每条都放这个按钮，
                      用户点中间那条却重发了最后一条，会以为是 bug。
                      它调用的 retry() 里已经把 preset / mode 带上了，所以重试不会丢角色和模式。 */}
                  {i === messages.length - 1 && (
                    <button type="button" onClick={retry} disabled={busy}
                      className="hover:text-zinc-600 dark:hover:text-zinc-200 disabled:opacity-40">
                      重新生成
                    </button>
                  )}

                  {/* 这条回答是哪个角色生成的。老消息没有 preset 字段就不显示 */}
                  {message.metadata?.preset && (
                    <span className="opacity-60">· {presetLabel(message.metadata.preset)}</span>
                  )}

                  {/* 研究模式标记：服务端在 finish 时回写 toolStats.research，
                      普通聊天是 false、老消息没有这个字段，两种情况都不显示。
                      为什么还要单独标：工具统计只在「真的调过工具」时才出现，
                      而深度研究也可能一轮就答完（没调工具），
                      这时候光看统计行会以为它是普通回答，标一句更准确。 */}
                  {message.metadata?.toolStats?.research && (
                    <span className="opacity-60">· 研究模式</span>
                  )}
                </div>
              )}

            </div>
          ))}
                    {error && (
            <div className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
              <p className="whitespace-pre-wrap">{errorText(error)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" onClick={retry} disabled={busy}
                  className="rounded border border-red-400 px-2 py-1 text-xs disabled:opacity-40">重试</button>
                {options.length > 1 && (
                  <span className="text-xs opacity-70">
                    或换一家模型：{options.filter(m => m.id !== selected).map(m => m.label).join(' / ')}
                  </span>
                )}
              </div>
            </div>
          )}

        </div>
        <form onSubmit={submit} className="flex gap-2">
          <input value={input} onChange={e => setInput(e.target.value)} placeholder="输入消息…"
            className="flex-1 rounded border px-3 py-2 text-sm" />
          {busy ? (
            <button type="button" onClick={() => stop()} className="rounded border px-4 py-2 text-sm">停止</button>
          ) : (
            <button type="submit" disabled={!input.trim()}
              className="rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-40 dark:bg-white dark:text-black">发送</button>
          )}
        </form>
      </section>
    </main>
  );
}
