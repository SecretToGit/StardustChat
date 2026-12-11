/**
 * 文件：tests/logic.test.ts —— 第一批「能反复跑」的自动化测试
 *
 * 【这个文件是干什么的】
 * 把以前靠临时脚本跑完就删的断言，变成仓库里固定存在的一组检查。
 * 以后改了检索或预设的代码，跑一句 npm test 就知道有没有改坏。
 *
 * 【为什么不用装测试框架】
 * Node 22 自带 node:test（写用例）和 node:assert/strict（判对错），
 * 再加 --experimental-strip-types 就能直接运行 .ts 文件：它只把类型语法擦掉，
 * 不做类型检查、不编译、不打包，所以零新依赖、零配置成本。
 *
 * 【怎么跑】在项目根目录执行 npm test
 */
import { test } from 'node:test';           // 注册一个「用例」的函数
import assert from 'node:assert/strict';    // 断言：条件不成立就抛错，用例算失败

// 命令行跑 TS 时 Node 不帮忙补扩展名，所以这里必须写完整的 .ts 后缀
import { retrieve } from '../lib/retrieve.ts';
import { instructionsOf, PRESETS } from '../lib/presets.ts';

/** 自造的两块知识：不读真实文件，测试就不受知识库内容改动影响 */
const chunks = [
  { id: 'c1', title: 'A', text: 'Cache Components' },
  { id: 'c2', title: 'B', text: 'API key 只在 .env.local 由服务端读取' },
];

test('命中：英文词大小写不敏感，score 应为 1', () => {
  const hits = retrieve('CACHE COMPONENTS', chunks);
  assert.equal(hits.length, 1);                       // 只该命中 c1
  assert.equal(hits[0]?.chunk.id, 'c1');              // ?. 是「没有就返回 undefined」，不报错
  assert.equal(hits[0]?.score, 1);                    // 2 个词全命中 → 2/2
  assert.deepEqual(hits[0]?.matched, ['cache', 'components']);
});

test('覆盖率打分：3 个词命中 2 个得 2/3', () => {
  const hits = retrieve('Cache Components 怎么用', chunks);
  // 「怎么用」里的「怎么」是停用词，只剩「么用」，故 qTokens 共 3 个
  assert.equal(hits.length, 1);
  assert.ok(Math.abs((hits[0]?.score ?? 0) - 2 / 3) < 1e-9); // 浮点不能直接比相等
});

test('无命中 / 全停用词 / 空问题 → 空数组', () => {
  assert.deepEqual(retrieve('今天天气怎么样', chunks), []);
  assert.deepEqual(retrieve('的 了 是 什么', chunks), []);
  assert.deepEqual(retrieve('', chunks), []);
});

test('minScore 阈值能挡下低分块', () => {
  assert.deepEqual(retrieve('Cache Components', chunks, 2, 1.01), []);
});

test('topK 截断 + 同分按 id 稳定排序', () => {
  const three = [
    { id: 'b', title: 'B', text: 'cache' },
    { id: 'a', title: 'A', text: 'cache' },
    { id: 'c', title: 'C', text: 'cache' },
  ];
  assert.deepEqual(retrieve('cache', three).map(h => h.chunk.id), ['a', 'b']);
  assert.deepEqual(retrieve('cache', three, 1).map(h => h.chunk.id), ['a']);
  assert.deepEqual(retrieve('cache', three, 3).map(h => h.chunk.id), ['a', 'b', 'c']);
});

test('instructionsOf 白名单 + 伪造 id 兜底', () => {
  assert.equal(instructionsOf('translate'), PRESETS.find(p => p.id === 'translate')?.instructions);
  assert.equal(instructionsOf('__fake__'), PRESETS[0]?.instructions); // 篡改请求不能注入提示词
  assert.equal(instructionsOf(undefined), PRESETS[0]?.instructions);
});
