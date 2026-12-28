/**
 * ============================================================
 * 文件：tests/knowledge.test.ts —— 知识库切块与检索联动测试
 * ============================================================
 *
 * 【为什么补这个文件】
 * 部署前核对测试覆盖时发现：lib/retrieve.ts 与 lib/presets.ts 早在
 * tests/logic.test.ts 里就有用例，但真正负责「读文件 + 按 ## 切块」的
 * lib/knowledge.ts 一直没有直接测试。它是 v2 RAG 的第一环，
 * 一旦切块坏了，后面的检索命中全是假象，所以补上。
 *
 * 【为什么敢读真实文件】
 * loadChunks() 用 process.cwd() 拼 content/knowledge.md，npm test 从项目根目录跑，
 * 读到的就是构建时会一起打包进 .nft.json 的那份知识库（README 部署章节有说明）。
 * 断言只检查「形状与不变量」，不写死块数 / 标题文字，
 * 这样以后往知识库里加内容不会把测试弄红，又能挡住「文件丢了 / 切块规则改坏」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadChunks } from '../lib/knowledge.ts';
import { retrieve } from '../lib/retrieve.ts';

test('loadChunks：知识库文件存在，且至少切出一块', () => {
  const chunks = loadChunks();
  assert.ok(Array.isArray(chunks));
  assert.ok(chunks.length > 0, 'content/knowledge.md 应能切出至少一块');
});

test('loadChunks：每块都有连续编号、非空标题与正文', () => {
  const chunks = loadChunks();
  chunks.forEach((c, i) => {
    assert.equal(c.id, `c${i + 1}`, 'id 必须从 c1 连续递增');
    assert.equal(typeof c.title, 'string');
    assert.equal(typeof c.text, 'string');
    assert.ok(c.title.length > 0, '标题不能是空串');
    assert.ok(c.text.length > 0, '正文不能是空串');
    assert.ok(c.text.includes(c.title), '正文要含标题，注入提示词时才有上下文');
    assert.ok(!c.text.startsWith('## '), '切块时行首的 ## 应已被吃掉');
  });
});

test('loadChunks 的结果能直接喂给 retrieve，命中形状正确', () => {
  const chunks = loadChunks();
  // 用第一块的标题当查询词：一定能命中自己，且不会把所有块都命中。
  const hits = retrieve(chunks[0].title, chunks);
  assert.ok(hits.length >= 1, '标题里的词应当命中对应知识块');
  assert.equal(hits[0].chunk.id, chunks[0].id);
  assert.equal(typeof hits[0].score, 'number');
  assert.ok(hits.length <= chunks.length, '命中数不该超过总块数');
});

test('不相关的查询不会硬凑命中', () => {
  const chunks = loadChunks();
  const hits = retrieve('zzzz-qwerty-完全不相关的字符串-123456', chunks);
  assert.equal(hits.length, 0);
});
