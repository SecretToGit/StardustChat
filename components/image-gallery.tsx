'use client';

/**
 * ============================================================
 * 文件：components/image-gallery.tsx —— 图片展示网格
 * ============================================================
 *
 * 【这个组件做什么】
 * 把「一次出图的结果」或「本机历史里的一条记录」渲染成图片网格：
 * 每张图下面给一个下载按钮，有润色后提示词时顺手显示出来。
 * 它只负责展示，不发请求、不存数据 —— 数据由图片工作台 app/image/page.tsx 管。
 *
 * 【为什么用原生 <img> 而不用 next/image】
 * 这里的图是**运行时**才拿到的：可能是厂商给的网址，也可能是 base64 拼出来的
 * data URL。next/image 要提前在 next.config.ts 里登记 remotePatterns 才能加载外链，
 * 也不处理 data URL；对「用户自己填端点、自己选厂商」的 AI 壳来说不合适。
 * 所以这里用原生 <img>，并在下面用一行 eslint-disable 说明是有意为之。
 *
 * 【为什么需要 'use client'】
 * 下载链接用到 imageSrc() 这类客户端函数，组件由客户端页面渲染，标上更明确。
 */
import { imageSrc, imageFileName, type ImageItem } from '@/lib/image';

/** 下载按钮：一个普通的 <a download>，不需要任何 JS 或服务端接口 */
function DownloadLink({ item, index }: { item: ImageItem; index: number }) {
  const src = imageSrc(item);
  return (
    <a href={src} download={imageFileName(index)}
      className="rounded border px-2 py-1 text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800">
      下载第 {index + 1} 张
    </a>
  );
}

/**
 * ImageGallery({ items })：渲染一组图片。
 * 空数组直接返回 null，不占界面空间（和 ToolCards 的做法一致）。
 */
export function ImageGallery({ items }: { items: readonly ImageItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {items.map((item, index) => {
        const src = imageSrc(item);
        return (
          <figure key={index} className="rounded border p-2 text-xs">
            {/* eslint-disable-next-line @next/next/no-img-element -- 运行时网址 / data URL，不适合 next/image */}
            <img src={src} alt={`生成的图片 ${index + 1}`}
              className="max-h-96 w-full rounded bg-zinc-100 object-contain dark:bg-zinc-900" />
            <figcaption className="mt-2 flex flex-wrap items-center gap-2 text-zinc-500">
              <span>第 {index + 1} 张</span>
              <DownloadLink item={item} index={index} />
              {item.url && (
                <a href={item.url} target="_blank" rel="noopener noreferrer"
                  className="break-all text-blue-600 hover:underline dark:text-blue-400">
                  打开原图
                </a>
              )}
            </figcaption>
            {item.revisedPrompt && (
              <p className="mt-1 leading-relaxed text-zinc-400">
                厂商润色后的提示词：{item.revisedPrompt}
              </p>
            )}
          </figure>
        );
      })}
    </div>
  );
}
