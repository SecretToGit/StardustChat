/**
 * 文件：lib/retrieve.ts —— 知识库的「关键词检索」（v2 RAG 第 2 步）
 *
 * 【这一步干什么】
 * 用户问一句话，从第 1 步切好的所有知识块里，挑出「最可能相关」的几块。
 * 这就是 RAG 里那个 R（Retrieval，检索）。
 *
 * 【为什么先用关键词，不用向量 / embedding】
 * 向量检索要调接口把文字变成数字、再算余弦相似度，还要装库、配 key，
 * 概念一次太多。关键词检索本质最直白：「两边有没有一样的词」。
 * 以后想升级，只要把下面 score 的算法换掉，其他文件都不用动 ——
 * 这也是这步单独放一个文件的原因。
 *
 * 【为什么用 @/ 别名、且能被命令行直接跑】
 * 项目里统一用 @/lib/... 引用 lib 下的文件，这里保持一致。
 * 注意 import type 是「只借类型」，编译后这一行会被整行擦掉，
 * 所以命令行验证时 Node 不会真的去解析这个路径，不会报错。
 */
import type { Chunk } from '@/lib/knowledge';

/** 一条命中结果：哪一块、多相关、靠哪些词命中的 */
export type Hit = {
  chunk: Chunk;       // 命中的知识块（含 id / title / text）
  score: number;      // 相关度 0~1，越大越相关
  matched: string[];  // 两边都出现的词，用来解释「为什么选中它」；
                      // 第 4 步展示引用来源时会用到它
};

/**
 * STOP_WORDS：停用词 —— 几乎每句话都有、没有区分度的词。
 * 留着「的」「是」「the」「is」，会让不相干的块也莫名得分。
 * 表里既有单字（中文会切出单字）也有常见双字词（如「什么」「怎么」）。
 * 这是张很小的表，够用就行；以后想更准可以扩充或换成熟分词库。
 */
const STOP_WORDS = new Set([
  '的', '了', '是', '在', '和', '与', '有', '我', '你', '它', '这', '那',
  '吗', '呢', '吧', '请', '把', '被', '也', '都',
  '什么', '怎么', '怎样', '如何', '关于', '一下', '可以', '哪些',
  'a', 'an', 'the', 'is', 'are', 'to', 'of', 'in', 'on', 'for',
  'and', 'or', 'with', 'how', 'what', 'why', 'do', 'does',
]);

/**
 * tokenize(text)：把一句话切成「词」的集合（分词）。
 *
 * 【中文的难点】
 * 英文有空格，split(' ') 就能切开；中文没有空格，整句连在一起。
 * 这里用最朴素但好用的办法：把连续汉字按「相邻两个字」切（叫 bigram）。
 *   例：「缓存模型」→ 缓存 / 存模 / 模型
 * 这样问题里的「缓存」能和正文里的「缓存」对上，又不引入中文分词库。
 *
 * 【英文 / 数字】
 * 用正则 [a-z0-9]+ 把连续字母数字抓成一个词，并全部转小写，
 * 这样「Cache」和「cache」算同一个词。
 *
 * 【为什么最后要 Set 去重】
 * 同一个词在长文本里出现三次，不该算命中三次，否则长块会靠刷字取胜。
 */
function tokenize(text: string): string[] {
  const lower = text.toLowerCase();

  // 1) 抓出所有英文 / 数字词，如 cache、components、16
  const words = lower.match(/[a-z0-9]+/g) ?? [];

  // 2) 抓出所有「连续汉字串」，每段按相邻两字切开
  const hanRuns = lower.match(/[\u4e00-\u9fff]+/g) ?? [];
  const bigrams: string[] = [];
  for (const run of hanRuns) {
    if (run.length === 1) {
      bigrams.push(run);                        // 只有一个字，就直接用这个字
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        bigrams.push(run.slice(i, i + 2));      // 相邻两字，如「缓存」「存模」
      }
    }
  }

  // 3) 合并 → 去停用词 → 去重（Set 展开回数组）
  return [...new Set([...words, ...bigrams])].filter(t => !STOP_WORDS.has(t));
}

/**
 * retrieve(query, chunks, topK, minScore)：检索主函数。
 *
 * 【打分办法：覆盖率】
 *   score = 命中的词数 / 用户问题里的词数
 * 例：问题切出 5 个词，某块含有其中 3 个 → score = 0.6。
 * 为什么不用「命中数」直接比？长问题天然会命中更多，
 * 除以自己的词数做归一化，长短问题才公平。
 *
 * 【参数】
 *   query    用户这一轮输入的问题
 *   chunks   loadChunks() 返回的全部知识块
 *   topK     最多返回几块，默认 2（塞进 prompt 的资料不宜太多）
 *   minScore 最低分，默认 0.1 —— 只碰上一个无关词的块不值得注入。
 *            宁可不注入，也别用无关资料把模型带偏。
 *   后两个都有默认值，第 3 步直接 retrieve(text, chunks) 就行。
 *
 * 【返回】
 *   按 score 从高到低排好的 Hit[]；一块都不达标就返回空数组。
 *   空数组是正常结果，第 3 步会据此决定「不注入任何资料」。
 */
export function retrieve(
  query: string,
  chunks: Chunk[],
  topK = 2,
  minScore = 0.1,
): Hit[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];   // 问题全是停用词，无从检索

  return chunks
    .map(chunk => {
      const cTokens = new Set(tokenize(chunk.text));
      const matched = qTokens.filter(t => cTokens.has(t));
      return { chunk, score: matched.length / qTokens.length, matched };
    })
    .filter(hit => hit.score >= minScore)
    // 同分时按 id 排：同样的输入永远得到同样的顺序，方便调试和比对
    .sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id))
    .slice(0, topK);
}
