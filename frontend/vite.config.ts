import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'
import { resolve } from 'node:path'

// 宿主注入 <base href="…/api/v1/jsplugin/{entryPath}/">，且只有
// /api/v1/jsplugin/{entryPath}/static/* 是免认证静态资源路由。产物若以
// ./assets/ 引用资源，会解析到需要 JWT 的 API catch-all，<script>/<link>
// 无法携带 token，安装后 401。此钩子把 HTML 中的 ./assets/ 引用改写为
// static/assets/，使其命中免认证路由；CSS 内部 url() 相对 CSS 自身位置
// 解析，无需改写。
const prefixStaticAssets: Plugin = {
  name: 'songloft-prefix-static-assets',
  transformIndexHtml: {
    order: 'post',
    handler: (html) => html.replace(/(src|href)="\.\/assets\//g, '$1="static/assets/'),
  },
}

// 宿主注入的 theme.css / components.css 是未分层（unlayered）CSS，含全局 reset
// （`* { margin:0; padding:0 }` 等）。CSS 规范规定 unlayered 规则永远压过任何
// @layer 内的规则——Tailwind 的 utilities 全在 @layer 里，会被宿主 reset 整体压掉，
// 表现为卡片/圆角/内边距/配色丢失。此钩子把插件产物 CSS 的 @layer 包装解开，
// 使其同为 unlayered：插件 CSS 在宿主注入之后加载且类选择器特异性更高，稳定胜出。
// 解开 CSS 中所有顶层 @layer 块：去掉 `@layer xxx{` 前缀及其匹配的 `}`，
// 将层内规则提升为 unlayered（含嵌套 @layer 与 @media 内的层也一并处理）。
// 只做括号配对与文本搬移，不改写规则本身。
function unwrapCssLayers(css: string): string {
  let out = css
  // 反复处理直到没有 @layer 块（处理嵌套层）
  for (;;) {
    const start = out.search(/@layer [a-z][a-z0-9, -]*\{/)
    if (start === -1) return out
    const braceOpen = out.indexOf('{', start)
    // 括号配对找到匹配的闭括号
    let depth = 0
    let end = -1
    for (let i = braceOpen; i < out.length; i++) {
      if (out[i] === '{') depth++
      else if (out[i] === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end === -1) return out // 不完整，交给浏览器报错
    const inner = out.slice(braceOpen + 1, end)
    out = out.slice(0, start) + inner + out.slice(end + 1)
  }
}

const unwrapCssPlugin: Plugin = {
  name: 'songloft-unwrap-css-layers',
  generateBundle(_opts, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === 'asset' && file.fileName.endsWith('.css')) {
        file.source = unwrapCssLayers(String(file.source))
      }
    }
  },
}

// 字体是带 hash 的构建产物，HTML 里无法静态引用；在 post 阶段从 bundle 中
// 找出 woff2 产物并注入 preload，让 CJK 字体（约 2MB）与 JS 并行下载，
// 配合 CSS 内已有的 font-display: swap 消除首屏字体闪烁。
// href 直接写 static/assets/…（免认证静态路由），不依赖 prefixStaticAssets。
// 字体预载必须带 crossorigin：浏览器以 CORS 模式取字体，缺了会二次下载。
const preloadFonts: Plugin = {
  name: 'songloft-preload-fonts',
  transformIndexHtml: {
    order: 'post',
    handler: (html, ctx) => {
      const fonts = Object.values(ctx.bundle ?? {})
        .filter((file) => file.type === 'asset' && file.fileName.endsWith('.woff2'))
        .map((file) => `static/${file.fileName}`)
      if (fonts.length === 0) return html
      const links = fonts
        .map(
          (href) => `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`,
        )
        .join('\n    ')
      return html.replace('</head>', `    ${links}\n  </head>`)
    },
  },
}

export default defineConfig({
  base: './',
  // 环境变量统一放仓库根目录的 .env，前后端共用一份配置入口
  envDir: resolve(__dirname, '..'),
  envPrefix: 'VITE_',
  plugins: [react(), tailwindcss(), prefixStaticAssets, unwrapCssPlugin, preloadFonts],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: resolve(__dirname, '..', 'static'),
    emptyOutDir: true,
    // 发布工具链会给部分产物追加二级内容 hash，且只重写 index.html 里的引用；
    // JS 模块之间的 import 路径不会被重写。路由分包（React.lazy 动态 chunk）在
    // 宿主上必然断链：请求原文件名 404 → 宿主回退 HTML → MIME 错误（2026-12
    // 真机复现，logs 页白屏）。强制把动态 import 内联进单一入口 chunk，产物
    // 只保留入口 JS 与 HTML 引用的 css/字体，工具链对这三种引用都能保持一致。
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
