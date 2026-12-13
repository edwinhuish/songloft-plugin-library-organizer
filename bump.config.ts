import { defineConfig } from 'bumpp'

export default defineConfig({
  // 插件清单、根包与前端包的版本必须保持同步，打包与发布都依赖这三处一致
  files: ['package.json', 'plugin.json', 'frontend/package.json'],
  commit: 'chore(release): v{version}',
  tag: 'v{version}',
  // 推送分支与标签后，由 .github/workflows/release.yml 自动构建并发版
  push: true,
})
