# songloft-plugin-library-organizer

Songloft 音乐宿主的「曲库整理」插件：文件夹整理、元数据刮削与周期性批量任务。

- 插件后端 `src/`：TypeScript，运行于宿主 QuickJS 沙箱（无 Node API，UTF-8 编解码手写）
- 插件前端 `frontend/`：React 19 + Vite 7 + Tailwind 4，产物进入 `static/`，由宿主免认证 `/static/*` 路由加载
- 包管理：pnpm workspace（`frontend` 子包），`packageManager` 锁定 `pnpm@12.4.1`

## Development

```bash
pnpm install       # 根 + frontend 依赖；postinstall 自动修复 jsc 可执行位
npm run dev        # watch 构建并上传到本地 Songloft
npm run dev:frontend

npm run verify     # 提交门禁：format:check + lint + typecheck
npm run test       # 14 个 scripts/test-*.cjs 回归脚本（含故障注入），任一失败即失败

npm run build      # 清 dist → 前端构建+产物断言 → 插件构建（main.js → main.jsc）→ 产物断言 → validate
npm run validate   # 在 dist/_build 内校验清单哈希（需先 build）
```

构建产物在 `dist/_build/`（`plugin.json` + `main.jsc` 字节码 + `static/`），zip 在
`dist/<entryPath>.jsplugin.zip`。JSC 启用状态由 `npm run build` 的
`verify:plugin-dist` 步骤显式报告；Linux 上 pnpm/npm 安装的 `@songloft/jsc`
二进制默认丢失执行位，`postinstall` 钩子（`scripts/fix-jsc-perms.cjs`）自动补齐。

## Releasing

`pnpm release`（[bumpp](https://github.com/antfu-collective/bumpp)）同步递增
`package.json` / `plugin.json` / `frontend/package.json` 版本，提交
`chore(release): v<version>` 并推送 `v*` 标签。标签触发
`.github/workflows/release.yml`：

1. 校验标签指向的提交位于 `main` 历史内（分支上打版会被拒绝）；`workflow_dispatch`
   仅允许从 `main` 手动补发。
2. 校验标签与 `plugin.json` 版本一致，写入 `updateUrl` / `download_url`。
3. `verify` + `test` + `build`（含产物断言与 `validate`）+ 冒烟。
4. 发布 GitHub Release 资产，并把更新地址回写 `plugin.json` 到 `main`。

## License

Apache-2.0 © 2026 edwinhuish
