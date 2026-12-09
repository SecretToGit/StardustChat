/**
 * 文件：lib/knowledge.ts —— 知识库的「读取与切块」（v2 RAG 第 1 步）
 *
 * 【这一步干什么】
 * 把 content/knowledge.md 读进来，按 "## 标题" 切成一块一块，
 * 每块带一个 id、一个标题、一段正文，方便第 2 步按关键词找相关片段。
 *
 * 【为什么放在 lib/ 且不能在浏览器里 import】
 * 用了 node:fs 读磁盘，只有服务端能跑；客户端 import 会直接报错。
 * 后面只会在 app/api/chat/route.ts 里调用它，那个文件本来就是服务端。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 一个「知识块」：后面检索命中的就是它 */
export type Chunk = {
  id: string;      // 块的编号，如 "c1"
  title: string;   // ## 后面的标题
  text: string;    // 这一块的正文（含标题，注入 prompt 时一起给模型）
};

/**
 * loadChunks()：读文件 → 按 ## 切块 → 返回数组。
 * process.cwd() 是项目根目录，所以路径拼成 <根目录>/content/knowledge.md。
 * 用 split(/^## /m) 按「行首的 ## 」切，比按空行切更稳（正文里可以有空行）。
 */
export function loadChunks(): Chunk[] {
  const raw = readFileSync(join(process.cwd(), 'content', 'knowledge.md'), 'utf8');
  return raw
    .split(/^## /m)                       // 按行首 "## " 切成多段
    .slice(1)                             // 第 0 段是第一个标题之前的内容，丢掉
    .map((part, i) => {
      const [title] = part.split('\n');  // 只取第一行当标题；正文不用单独拆，
                                        // 因为 text 直接用整段 part.trim()（标题+正文一起给模型）
      return { id: `c${i + 1}`, title: title.trim(), text: part.trim() };
    })
    .filter(c => c.text.length > 0);      // 空块不要
}
