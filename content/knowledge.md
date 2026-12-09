## Next.js 16 Cache Components
Cache Components 是围绕 "use cache" 指令的显式缓存模型，编译器自动生成 cache key。

## StardustChat 的 key 约束
API key 只在 .env.local 由服务端读取，禁止 NEXT_PUBLIC_ 前缀，禁止回显前端。
