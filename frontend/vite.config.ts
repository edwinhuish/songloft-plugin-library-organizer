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

export default defineConfig({
  base: './',
  // 环境变量统一放仓库根目录的 .env，前后端共用一份配置入口
  envDir: resolve(__dirname, '..'),
  envPrefix: 'VITE_',
  plugins: [react(), tailwindcss(), prefixStaticAssets],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: resolve(__dirname, '..', 'static'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
})
