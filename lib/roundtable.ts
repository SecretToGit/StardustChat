/**
 * ============================================================
 * 文件：lib/roundtable.ts —— L4「多模型圆桌」的纯逻辑层
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 普通聊天是「一个模型答一次」。圆桌讨论是「多家模型轮流发言，最后汇总」。
 * 把「选了谁、发几轮、每次发言该带什么上下文、每段发言长什么样」
 * 这些**规则**集中放在这里，接口文件只负责按顺序调模型、把结果推给浏览器。
 *
 * 【L4-B：两种编排模式，共用同一套骨架】
 *   discuss（圆桌讨论）：多家轮流发言 → 交叉回应 → 汇总共识/分歧
 *   pipeline（分工指派）：起草 → 审校 → 定稿，三个阶段分给不同模型，
 *                        后一阶段看得到前一阶段的产出，最后直接给成品
 * 两者只是「计划」和「阶段指令」不同，SSE 片段、组件、接口全都复用，
 * 这正是当初把规则抽成纯逻辑想要的效果。
 *
 * 【为什么必须写成「纯逻辑」】
 * 纯函数 = 不读环境变量、不发网络请求、不碰 process、不 import 服务端模块。
 * 好处有三：
 *   ① 能用 npm test 喂假数据反复验规则（轮数、白名单、截断）；
 *   ② 接口文件 /api/roundtable 可以保持无状态，符合本项目一贯纪律；
 *   ③ 以后 L4-B「分工指派」只是换一份计划，不用重写接口。
 * 所以它连 lib/models.ts 都不 import（那个文件会读 API key），
 * 「哪些模型可用」由调用方当参数传进来。
 *
 * 【一段发言是怎么流到界面的】
 * 服务端把每位发言写成一个 AI SDK 的「数据片段」（type: 'data-roundtable'），
 * 并且给这一位分配固定 id。边生成边用同一个 id 重复写，
 * 客户端 processUIMessageStream 会**更新同一个 part**（不是无限追加新 part），
 * 于是界面上就是「一块发言的内容实时变长」。
 * 这正是 createUIMessageStream 的 writer.write 与 data-* chunk 的原生行为，
 * 不需要第二个 useChat，也不需要在一个流里造多条助手消息。
 */

// ── 类型：只是给编辑器看的「形状说明」，运行时不存在 ──────────

/** 两种编排模式。discuss 是原有的圆桌讨论，pipeline 是 L4-B 的分工指派 */
export type RoundtableMode = 'discuss' | 'pipeline';

/**
 * 分工指派的固定三阶段。顺序就是执行顺序，label 会显示在界面上。
 * 固定三阶段而不是让用户自由拖阶段，是为了不把界面做成「编排器」——
 * 本项目的重点是多模型协作，不是工作流编辑器。
 */
export const PIPELINE_PHASES = [
  { key: 'draft', label: '起草' },
  { key: 'review', label: '审校' },
  { key: 'polish', label: '定稿' },
] as const;

/** 一次圆桌请求被校验通过后剩下的配置 */
export type RoundtableConfig = {
  models: string[];   // 参与的厂商代号，顺序即发言 / 分派顺序
  rounds: number;     // 讨论几轮（1 或 2），pipeline 模式不用
  preset: string;     // 角色预设 id，空字符串表示用通用助手
  mode?: RoundtableMode; // 可选：不传就是 discuss，老请求零改动继续可用
};

/**
 * TurnPlan：一次「发言计划」。
 * 它描述「谁、第几轮、什么阶段」，不含正文 —— 正文是流式生成出来的。
 * index 是这次圆桌里的第几次发言（从 0 开始），用来生成稳定的 part id。
 * phase 只有 pipeline 模式才有，是中文阶段名（起草 / 审校 / 定稿）；
 * discuss 模式是 undefined，所以老消息、旧界面都能照常读。
 */
export type TurnPlan = {
  id: string;
  modelId: string;
  modelLabel: string;
  round: number;
  stage: 'discuss' | 'summary';
  index: number;
  phase?: string;
};

/**
 * RoundtableTurn：前端每个 data-roundtable part 里的 data 长什么样。
 * 服务端每收到一个文字增量，就把它拼进 text 再整块重发（同 id 更新）。
 * status 让界面能区分「正在说 / 说完了 / 这一家失败了」。
 */
export type RoundtableTurn = {
  id: string;
  modelId: string;
  modelLabel: string;
  round: number;
  stage: 'discuss' | 'summary';
  index: number;
  phase?: string;   // pipeline 的中文阶段名，discuss 模式没有
  text: string;
  status: 'streaming' | 'done' | 'failed';
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  error?: string;
};

// ── 上限常量：既是成本防线，也是界面能预期的最坏情况 ──────────

/** 至少 2 家才叫「讨论」，最多 3 家：3 家 × 2 轮 + 1 次汇总 = 7 次模型调用 */
export const MIN_MODELS = 2;
export const MAX_MODELS = 3;
/** 轮数上限。第 2 轮会把第 1 轮的发言当上下文，成本和延迟都翻倍 */
export const MAX_ROUNDS = 2;
/** 本轮问题的字符上限，防止把一整篇文章塞进每一位参与者的上下文 */
export const MAX_QUESTION_CHARS = 4000;
/** 拼进下一位上下文时，单条发言最多保留多少字符 */
export const TURN_TEXT_LIMIT = 1200;
/** 拼好的整段 prompt 上限，兜住「多家 × 多轮」叠加后的膨胀 */
export const MAX_PROMPT_CHARS = 8000;

/**
 * parseRoundtable(body, usable)：把请求体变成一份可信配置。
 *
 * 【为什么要有它】
 * 请求体来自浏览器，任何人都能改。不校验就会出现「选了 50 家模型」
 * 「rounds = 999」这种把额度打爆的请求。这里做三件事：
 *   去重 + 数量限制 + 白名单比对，轮数必须是 1~2 的整数，
 *   mode 只能是 discuss / pipeline（不传默认 discuss）。
 *
 * 【参数 usable】
 * 调用方传「当前确实配好 key 的厂商清单」（来自 available() 过滤），
 * 本函数不自己去读环境变量，保持纯逻辑、可单测。
 * 返回带 ok 的联合类型：调用方必须先判 ok 才能拿到 config，
 * 比「出错就抛异常」更不容易漏掉错误分支。
 *
 * 【参数 maxModels / maxRounds（设置页可调）】
 * 默认仍是上面两个常量，所以老调用、老测试行为一字不差。
 * /api/roundtable 会从 lib/limits.ts 的注册表取用户设的值传进来；
 * 本文件刻意不 import 那个模块，保持零依赖、能被 node:test 直接跑。
 */
export function parseRoundtable(
  body: Record<string, unknown>,
  usable: { id: string; label: string }[],
  maxModels = MAX_MODELS,
  maxRounds = MAX_ROUNDS,
): { ok: true; config: RoundtableConfig } | { ok: false; error: string } {
  const raw = body.models;

  if (!Array.isArray(raw)) {
    return { ok: false, error: '圆桌讨论需要至少选择 2 个模型。' };
  }

  // filter 的类型守卫把非字符串项丢掉；new Set 去重，避免同一家被选两次
  // 导致「自己和自己讨论」还多花一次模型调用。
  const models = [...new Set(raw.filter((x): x is string => typeof x === 'string'))];

  if (models.length < MIN_MODELS) {
    return { ok: false, error: `圆桌讨论至少需要 ${MIN_MODELS} 个模型。` };
  }
  if (models.length > maxModels) {
    return { ok: false, error: `圆桌讨论最多支持 ${maxModels} 个模型。` };
  }

  // 白名单：只有 usable 里出现的代号才放行。
  // 「configured: false」的厂商根本不在 usable 里，所以连 key 没配的也一并挡下。
  const known = new Map(usable.map(u => [u.id, u.label]));
  if (models.some(m => !known.has(m))) {
    return { ok: false, error: '选择的模型中有未配置或不支持的厂商。' };
  }

  // 只把「压根没传」当成默认 1 轮；传了值但不是数字（null / 字符串 / 数组）
  // 一律拒绝，否则 null 会悄悄变成 1 轮，等于校验被绕过。
  // 前端没带 rounds 的旧请求仍然走默认值，不受影响。
  const rounds = body.rounds === undefined ? 1 : body.rounds;
  if (typeof rounds !== 'number' || !Number.isInteger(rounds) || rounds < 1 || rounds > maxRounds) {
    return { ok: false, error: `讨论轮数必须是 1 到 ${maxRounds} 之间的整数。` };
  }

  // preset 不在这里做白名单：lib/presets.ts 的 instructionsOf 已有兜底，
  // 伪造的 id 会被换成通用助手指令，不会注入提示词。
  const preset = typeof body.preset === 'string' ? body.preset : '';

  // mode 可选：不传默认 discuss（老请求零改动）。
  // 传了但值不对要**明确拒绝**，不能用 `|| 'discuss'` 悄悄吞掉 ——
  // 和 rounds: null 那次教训一样，静默兜底会让校验形同虚设。
  const rawMode = body.mode;
  if (rawMode !== undefined && rawMode !== 'discuss' && rawMode !== 'pipeline') {
    return { ok: false, error: '编排模式只能是 discuss 或 pipeline。' };
  }
  const mode: RoundtableMode = rawMode === 'pipeline' ? 'pipeline' : 'discuss';

  return { ok: true, config: { models, rounds, preset, mode } };
}

/**
 * planTurns(config, labels)：把配置展开成「依次要做哪些发言」。
 *
 * 【顺序规则】
 *   第 1 轮：按 models 的顺序，每家基于「原问题」各说一次
 *   第 2 轮：还是按这个顺序，但每家能看到第 1 轮的所有发言
 *   最后  ：一条 summary，由第一家基于全部发言整理结论
 * 顺序固定很重要：界面按 index 排布，服务端按 index 依次 await，
 * 两边看到的是同一条时间线。
 *
 * 【id 为什么用 turn-<index>】
 * 它是 data-* 片段的 id。稳定且互不相同，客户端才会「更新同一块」
 * 而不是每来一个字就新增一块。别用随机数，那会让重放/续传对不上。
 */
export function planTurns(config: RoundtableConfig, labels: Map<string, string>): TurnPlan[] {
  const plans: TurnPlan[] = [];
  let index = 0;

  for (let round = 1; round <= config.rounds; round++) {
    for (const modelId of config.models) {
      plans.push({
        id: `turn-${index}`,
        modelId,
        modelLabel: labels.get(modelId) ?? modelId,
        round,
        stage: 'discuss',
        index,
      });
      index += 1;
    }
  }

  // 汇总固定交给第一家：不新增「再选一个汇总模型」的界面复杂度，
  // 也保证 models 里至少有一家是 configured 的（parseRoundtable 已验过）。
  const modelId = config.models[0];
  plans.push({
    id: `turn-${index}`,
    modelId,
    modelLabel: labels.get(modelId) ?? modelId,
    round: config.rounds + 1,
    stage: 'summary',
    index,
  });

  return plans;
}

/**
 * planPipelineTurns(config, labels)：L4-B「分工指派」的计划。
 *
 * 【和 planTurns 的区别】
 * 讨论是「同一件事大家各说一遍」，分工是「一件事拆成三道工序轮流做」。
 * 计划形状完全一样（TurnPlan），所以接口、SSE 片段、界面组件一行都不用改，
 * 只多了 phase 这个中文阶段名。
 *
 * 【怎么分派】
 * 三阶段按 models 顺序循环：第 1 家起草、第 2 家审校、第 3 家定稿；
 * 只选了 2 家时第 3 阶段回到第 1 家。
 * parseRoundtable 已保证 2~3 家，所以至少两家各干不同的活。
 *
 * 【为什么 round = 阶段序号】
 * 组件按 round 分组，正好「一个阶段一组」；
 * stage 保持 discuss，避免误触发「共识 / 分歧 / 待确认」的汇总样式与指令。
 */
export function planPipelineTurns(config: RoundtableConfig, labels: Map<string, string>): TurnPlan[] {
  return PIPELINE_PHASES.map((phase, i) => {
    const modelId = config.models[i % config.models.length] ?? config.models[0] ?? '';
    return {
      id: `turn-${i}`,
      modelId,
      modelLabel: labels.get(modelId) ?? modelId,
      round: i + 1,
      stage: 'discuss' as const,
      index: i,
      phase: phase.label,
    };
  });
}

/**
 * buildPrompt(question, prior)：给「下一位发言者」拼输入。
 *
 * 【为什么不是直接转发 messages】
 * 圆桌里每次发言都是一次**独立**的模型调用（接口无状态、不续接 UI 消息历史），
 * 所以要显式把「原问题 + 之前谁说了什么」拼成一段文字交给它。
 * 第 1 轮的 prior 是空数组，拼出来就只有问题本身。
 *
 * 【两道截断】
 * 单条发言截到 turnChars，整段再截到 promptChars。
 * 3 家 × 2 轮时上下文会滚雪球，不截断会让后面几家的输入 token 暴涨。
 * 只取 status === 'done' 的发言：失败或还没说完的不该被当成可信依据。
 *
 * 【三个可选参数（设置页可调）】
 * questionChars / turnChars / promptChars 默认等于本文件顶部三个常量，
 * 由 /api/roundtable 从限制注册表取用户设的值传入；老调用零改动。
 */
export function buildPrompt(
  question: string,
  prior: RoundtableTurn[],
  questionChars = MAX_QUESTION_CHARS,
  turnChars = TURN_TEXT_LIMIT,
  promptChars = MAX_PROMPT_CHARS,
): string {
  const q = question.trim().slice(0, questionChars);
  const parts: string[] = [`【本轮问题】\n${q}`];

  const finished = prior.filter(t => t.status === 'done' && t.text.trim());
  if (finished.length > 0) {
    parts.push('', '【圆桌已有发言】');
    for (const t of finished) {
      // 带上「谁、第几轮、是不是汇总」，模型才知道该回应谁的观点
      const tag = `[${t.modelLabel} · 第 ${t.round} 轮${t.stage === 'summary' ? ' · 汇总' : ''}]`;
      parts.push('', `${tag}\n${t.text.trim().slice(0, turnChars)}`);
      if (parts.join('\n').length >= promptChars) break;
    }
  }

  return parts.join('\n').slice(0, promptChars);
}

/**
 * 三段阶段指令。它们是「怎样参与圆桌」的过程要求，
 * 和 preset（回答风格 / 角色）是两件事，可以叠加。
 */
const FIRST_ROUND_INSTRUCTIONS = `
你正在参加一场多模型圆桌讨论，这是第 1 轮独立发言。
请针对问题给出你自己的分析：先给结论，再给 2 到 3 条理由或依据。
保持简明（300 字以内），不要复述问题，不要提到其他模型。
如果你认为这个问题存在明显的分歧点或不确定性，请明确指出。
`.trim();

const LATER_ROUND_INSTRUCTIONS = `
你正在参加一场多模型圆桌讨论，这是第 2 轮回应。
输入里附有前面各家的发言。请针对其中你补充、修正或不同意的地方作出回应，
指出具体是哪一家的哪个观点；不要简单重复自己上一轮说过的话，也不要逐条复述别人的发言。
保持简明（300 字以内），如果已被说服，请直接说明。
`.trim();

const SUMMARY_INSTRUCTIONS = `
你是这场多模型圆桌讨论的汇总人。
输入里附有全部参与者的发言。请先用小标题整理成三部分：
1. 共识：大家一致或互相印证的结论。
2. 分歧：各家不一致的地方，标明是谁的观点。
3. 待确认：仍缺乏依据、需要进一步查证的部分。
不要引入发言里没有的新事实；没有依据的地方明确写「需进一步确认」。
这部分控制在 400 字以内。

最后必须另起一段，原样输出下面这段「结构化收敛清单」，供程序解析成分歧矩阵。
规则：每行一条，用半角竖线 | 分隔；不要加编号、项目符号、加粗或代码块；
阵营里只写输入中出现过的模型显示名，多个用半角逗号分隔；
某一类没有内容就省略该行；最多各 4 条；议题与结论每条不超过 60 字。
若某议题找不到明确的反对方，不要写成「分歧」行，也不要填「无反方」这类占位词，
可改写成「待确认」或省略 —— 程序只会把认识的模型名当成立场，占位词会被丢弃。

【结构化收敛清单】
共识 | 大家一致认同的一条结论
分歧 | 有争议的那个议题 | 持甲方观点的模型名,模型名 | 持乙方观点的模型名,模型名
待确认 | 仍需查证的一条事项
`.trim();

/**
 * 分工指派三个阶段各自的「过程要求」。
 * 和圆桌的阶段指令一样属于「怎么完成这件事」，能与 preset 的风格叠加。
 * 后一阶段看得到前一阶段的产物：接口用 buildPrompt 把 completed 拼进输入，
 * 所以这里的指令会明确要求「针对已有初稿 / 审校意见」而不是另起炉灶。
 */
const PIPELINE_INSTRUCTIONS: Record<string, string> = {
  起草: `
你是流水线的第 1 道工序「起草」。
请针对问题写出一份结构完整、可直接交给别人审校的初稿：先给结论，再给依据与必要细节。
不要评价别人的工作，也不要写「我将如何修改」这类过程说明。
控制在 350 字以内。
`.trim(),
  审校: `
你是流水线的第 2 道工序「审校」。
输入里附有前一阶段的初稿。请只做检查：指出事实错误、逻辑漏洞、缺失依据与表述含糊之处，
逐条给出可执行的修改建议；不要重写全文，也不要重复初稿的内容。
若初稿没有问题，明确说明「未发现需修改之处」并补充仍待确认的地方。
控制在 300 字以内。
`.trim(),
  定稿: `
你是流水线的第 3 道工序「定稿」。
输入里附有初稿与审校意见。请吸收合理建议，输出最终成品，
要求可以直接拿去使用：不解释修改过程、不提「根据审校意见」、不列待办。
审校意见里明显不当的部分可以保留原写法。
控制在 400 字以内。
`.trim(),
};

/**
 * instructionsFor(plan, presetInstructions)：拼这次发言的系统指令。
 * 顺序是「角色风格 → 阶段要求」，后者更重要所以放后面。
 * filter(Boolean) 丢掉空段（没选角色时 presetInstructions 可能是空字符串）。
 *
 * 【L4-B 分支】plan.phase 存在说明是分工指派，改发对应工序的指令；
 * 没有 phase 的旧计划（圆桌讨论）完全走原来的三段逻辑，零回归。
 */
export function instructionsFor(plan: TurnPlan, presetInstructions: string): string {
  if (plan.phase) {
    const identity = `【你的身份】${plan.modelLabel}（分工指派的「${plan.phase}」阶段负责人）`;
    return [presetInstructions, identity, PIPELINE_INSTRUCTIONS[plan.phase] ?? '']
      .filter(Boolean).join('\n\n');
  }

  const stage = plan.stage === 'summary'
    ? SUMMARY_INSTRUCTIONS
    : plan.round === 1
      ? FIRST_ROUND_INSTRUCTIONS
      : LATER_ROUND_INSTRUCTIONS;
  // 把身份名写进指令，模型才知道自己是「谁」在发言，界面上也更好对照
  const identity = `【你的身份】${plan.modelLabel}（圆桌参与者之一）`;
  return [presetInstructions, identity, stage].filter(Boolean).join('\n\n');
}
