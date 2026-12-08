/**
 * ============================================================
 * 文件：lib/presets.ts —— 「预设角色」清单
 * ============================================================
 *
 * 【这个文件是干什么的】
 * 左侧栏那个下拉框里能选的几个角色，全定义在这里。
 * 每个角色 = 一个 id（代码内部传的）+ 一个 label（给人看的）+ 一段 instructions（喂给模型的系统指令）。
 *
 * 【为什么单独放一个文件，而不是写死在 route.ts 里】
 * 因为同一份清单有两处要用：
 *   ① 前端 page.tsx 渲染下拉框 —— 只需要 id 和 label
 *   ② 服务端 route.ts 把 id 翻译成真正发给模型的指令
 * 放一处，以后加角色只改这个文件，两边自动同步。
 *
 * 【为什么没有 'use client'】
 * 它只有纯数据和一个纯函数，不碰浏览器 API、不用 React hook，
 * 所以服务端和客户端都能直接 import。
 * 【安全】instructions 只是普通文案，不含任何 key。key 只存在于 .env.local，
 * 由 lib/models.ts 在服务端读取，永远不会出现在这里。
 */

/** 一个预设的形状。type 只是给编辑器看的「形状说明」，编译后不存在 */
export type Preset = {
  id: string;            // 内部代号：发给服务端、存进 localStorage 用的都是它
  label: string;         // 下拉框里显示的中文名
  instructions: string;  // 选中后发给模型的系统指令（用户不会在界面上看到这段）
};

/**
 * 全部预设。数组顺序 = 下拉框顺序，第一个是默认值。
 * 现在四个够用；想加「严格代码审查员」之类，直接往数组里 push 一项即可。
 */
export const PRESETS: Preset[] = [
  {
    id: 'assistant',
    label: '通用助手',
    instructions: '你是一个简洁的技术助手。回答用中文，重点说结论，不要客套话。',
  },
  {
    id: 'code',
    label: '代码助手',
    instructions:
      '你是资深软件工程师。优先给出可直接运行的完整代码，代码块必须标注语言；解释只写必要的一两句，不要复述代码。',
  },
  {
    id: 'translate',
    label: '翻译',
    instructions:
      '你是专业翻译。中文输入译成英文，英文输入译成中文。只输出译文，不要解释、不要加引号、不要附原文。',
  },
  {
    id: 'writing',
    label: '文字润色',
    instructions:
      '你是中文文字编辑。在不改变原意的前提下，把用户的文字改得更清晰、更简洁、更书面。只输出改好的版本。',
  },
];

/** 默认预设的 id。前端初始值和服务端兜底都用它，避免两处各写一个字符串写岔 */
export const DEFAULT_PRESET_ID = 'assistant';

/**
 * instructionsOf(id)：把「前端传来的预设 id」翻译成「发给模型的指令」。
 *
 * 为什么要兜底而不是报错：用户可能篡改请求，或者浏览器里还开着旧版页面、
 * 传了个已经不存在的 id。这时候报错会直接打断聊天，不如安静退回默认角色。
 *
 * 顺带挡住一个安全问题：只有 PRESETS 里列出的 id 才有对应指令，
 * 前端想传任意字符串当提示词是无效的。
 */
export function instructionsOf(id: string | undefined): string {
  const hit = PRESETS.find(p => p.id === id);
  if (hit) return hit.instructions;
  // 兜底用数组第一项。as Preset 是告诉 TS「这个位置一定有值」（数组是写死的）
  return (PRESETS[0] as Preset).instructions;
}
