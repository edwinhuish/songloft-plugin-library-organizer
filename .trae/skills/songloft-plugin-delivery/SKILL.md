---
name: songloft-plugin-delivery
description: 以真实 Songloft 宿主契约为准开发、审计并发布本插件。用户要求修复生产运行问题、接入 API、实装子任务或批量操作、构建发布 zip 时使用。不要用于纯 UI 原型或无关项目。
---

# Songloft 插件交付

把「类型检查通过」与「能在宿主中正确运行」分开验证。本技能用于本仓库的后端、前端真实 API、文件操作和发布工作。

## 工作流程

1. 用 TodoWrite 拆成可独立验证的小任务；每完成一项立即跑质量门禁并提交，只 commit，不 push。
2. 先读当前实现与 SDK 类型，再判断 API 是否存在。不要凭字段名猜宿主行为；必要时检索旁边的宿主源码 `../songloft/internal`。
3. 一个提交只做一件事。路由修复、路径修复、功能实现、格式化不要混在同一提交。
4. 提交前运行 `npm run verify`，必须检查命令退出码，不能只 `tail` 日志后继续。
5. 涉及构建或发布时运行 `npm run build`，再校验实际打包目录 `dist/_build`。
6. 不提交 `dist/`、`static/`、`.env`、日志或临时测试文件；不使用 `--no-verify`。
7. 最终说明已验证项与未做的真机验证，不要把静态检查说成宿主实测。

## 宿主路径契约

以下事实已由宿主源码核实，修改文件操作前必须遵守：

- `songs.list()` 返回的 `Song.file_path` 是宿主机绝对路径，不是 `music://` 相对路径。
- `songs.organize()` / `organizePreview()` 的 `target_path` 必须是相对 `music_path` 的路径，且不能包含 `..`。
- `organize` 成功时宿主会更新 `Song.FilePath`，不必再发扫描；但必须按请求 ID 核对 `status` 与返回的 `file_path`，不能把错误/缺失结果算成功。宿主数据库更新失败后的文件回滚错误会被忽略，异常时登记源/目标目录扫描并提示人工核对重复记录。
- 宿主没有 `songs.scan/rescan` 桥接，但 `getHostUrl()+getToken()` 的插件 JWT 可调用主 API `POST /api/v1/scan`，body `{ paths: [绝对目录], reimport:false }`。200 仅代表受理，409 代表本次 paths 未入队；两者都不等于数据库同步完成。
- 转码/CUE 后删源必须使用 `library-sync.ts` 的延迟删除：一组 `newPaths` 全部在重新 `songs.list()` 中确认后才能删除对应 `oldPath`，删后再请求扫描清理旧记录。扫描失败、部分入库、删除失败都保留源并持久化批次；设置页可重试。禁止转码成功后立即 `unlink` 源文件。
- 响度同路径替换先把原文件移到唯一 `.bak`，再移新文件；第二步失败必须尝试把备份移回，回滚失败要报告备份绝对路径。不要用固定 `.tmp` 或依赖非原子覆盖。
- `songs.list()` 空页必须直接返回；`break` 后落到最大页数异常会把空曲库误报为分页超限。
- `songloft.command.exec()` 直接启动进程，不解析 `music://`。传给 ffmpeg、`mv`、`rm`、`rmdir`、`cat` 的必须是绝对路径。
- `songloft.fs` 的 `music://` 才由宿主解析到音乐目录，可用于 `readdir` / `readFile`，但仍受 fs 权限和大小限制。
- 优先调用 `songs.localLibrary({ includeTracks: false })` 读取真实 `{ root }`；该方法可能不在当前 SDK 类型声明中，用局部交叉类型并兼容老宿主。失败时才回退到歌曲路径公共目录启发式，空曲库时允许为 `null`。
- 路径转换统一使用 `src/lib/music-root.ts`，不要在各适配器里重复 `replace(/^music:\/\//)` 或字符串拼接。
- 选中曲目可能来自绝对路径、相对路径或 `music://` 路径。过滤宿主歌曲时使用 `buildTrackPathVariants()` 生成所有等价形式，并对 `file_path` 做 `normalizePath()`。
- `normalizePath()` 必须保留开头的 `scheme://`，不能把 `music://` 合并成 `music:/`。
- `HTTPRequest.body` 是 `Uint8Array`，QuickJS 没有 `TextDecoder`。必须用 `utf8BytesToString()` 解码，禁止 `String(req.body)`（会变成 `"123,34,..."`，导致所有 POST/PUT 静默解析为空对象）。
- `songs.list()` 不传 `limit` 时宿主默认只返回 20 首；当前宿主也没有 10000 条硬上限。所有需要全量歌曲的流程统一使用 `listAllHostSongs()`，显式 `orderBy: 'id', order: 'asc'` 并按原始页长推进 `offset`；按歌曲 ID 去重，检测异常宿主忽略 offset，禁止再写单次 `limit: 10000` 后直接处理。
- 工作台 tree/tracks/bootstrap 会并发扫描，使用 `getOrScanLibrary()` 合并 Promise 和 5 秒短缓存；任务或批量操作结束必须 `invalidateScanCache()`。前端目录补全另有模块级缓存，目录结构变化后调用 `invalidateFolderPaths()`。

## 路由与 HTTP 契约

- 路由按注册顺序匹配，`/api/tasks/current`、`/api/actions/current` 等静态路径必须注册在 `/:id` 之前。
- 新增端点时同时检查 method、path、body 字段、query 字段、响应包装和前端类型。
- 前端统一经 `frontend/src/lib/api.ts` 请求；页面不得直接读 mock 假数据。生产构建必须只有真实 API 出口。
- mock 分支只允许在 `apiMode === 'mock'` 内，且仅开发构建可进入。
- 批量操作使用独立 `/api/actions` 通道，不伪造定时任务写入任务表。运行态与任务执行器各自互斥。
- 请求校验失败返回 400；业务上的「未选择」「已有操作运行」可返回 `{ ok, started: false, message }`，不要误报为 HTTP 系统错误。

## QuickJS 执行约束

- 宿主是单 VM 单线程，长同步循环会饿死轮询端点。逐文件处理时在 await 点之间让出执行权，必要时 `await new Promise((resolve) => setTimeout(resolve, 0))`。
- 所有网络请求带宿主要求的超时头；`command.exec` 显式设置合理 timeout，单次上限以 SDK 为准。
- 日志走既有 JSONL 与轮转机制，不要向插件 storage 写无限增长的大数组。
- 批量操作和任务运行都要通过 `reportProgress` 更新 `processed` / `total`；总数为 0 时前端显示不确定进度。
- 定时任务与批量操作共用 `run-lock` 互斥；调度器遇锁时不能写 `lastRunAt`，否则该轮会被永久跳过。调度周期判断使用 cron 槽位与心跳窗口，不要用「上次运行时间 + 固定间隔」覆盖小时/天任务。
- 日志必须限量：批量 activity detail 只保留尾部约 200 行/40KB；任务单批次最多约 1200 条并保留 header 与 warn/error，避免 JSONL 轮转后丢失整批开头。
- 演练模式必须保证零写入：不得调用 `songs.update`、`songs.organize`、ffmpeg 输出替换、`mv`、`rm`、`rmdir` 或删除清单。任务级 `demo` 不能覆盖所有子任务，必须读取 `subtaskFlags[type].demo/stopOnError`；批量操作则使用本次请求的 demo。
- 表单未触碰字段不会出现在 values 中。提交前按 `BATCH_ACTION_SETTINGS` 补齐与控件一致的默认值；危险操作尤其检查 `keepSource`、`deleteSource`、`caseSensitive`。
- 删除、覆盖、移动类能力默认必须保守。不要把「未传参数」解释成删除源文件。
- `songs.update` 只支持标题、艺术家、专辑、URL、封面、时长、视频标记等声明字段；不要传 `file_path`。重命名优先走 `songs.organize`，未入库文件才考虑 shell `mv` 并提示下次扫描同步。

## 前端约定

- 操作 key 与后端子任务 key 可能不同，例如 `split` → `split-cue`、`zh` → `zh-convert`，映射集中在页面提交函数。
- 批量抽屉的 `onConfirm` 必须回传表单值和演练标记；清理空目录允许只提交文件夹而不提交曲目。
- 轮询 effect 依赖布尔运行状态，不要依赖每次都会变化的 run 对象。
- 页面重新挂载时恢复 `/api/actions/current` 或 `/api/tasks/current`；操作结束后再刷新曲目数据。
- 使用 Material 3 令牌类，不引入新的颜色体系或第三方组件库。

## 验证与发布

```bash
npm run verify
npm run build
cd dist/_build && ../../node_modules/.bin/songloft-plugin validate
node .trae/skills/songloft-plugin-delivery/scripts/smoke-host.cjs
node .trae/skills/songloft-plugin-delivery/scripts/test-copy-files.cjs
node .trae/skills/songloft-plugin-delivery/scripts/test-library-sync.cjs
node .trae/skills/songloft-plugin-delivery/scripts/test-loudness-rollback.cjs
node .trae/skills/songloft-plugin-delivery/scripts/test-log-grouping.cjs
```

- 冒烟脚本在 Node `vm` 中加载真实构建产物并模拟宿主桥接，覆盖请求体 UTF-8 解码、静态路由顺序、任务 CRUD、设置/凭据保存、批量操作启动、歌词回调与完整歌曲分页；它不执行真实 ffmpeg，也不写真实曲库。修改路由或请求解析后必须运行。
- 复制测试转译真实 `copy-files.ts`，用虚拟 `cp`/PowerShell 验证路径边界、同名策略和失败计数，不执行真实文件复制。复制不得经 `fs.readFile/writeFile` 中转整首音乐（10MB 限制），源/目标目录重叠必须拒绝。
- 同步故障注入覆盖扫描 500、空歌曲页、只入库部分 CUE 新轨、全部确认后删整轨/CUE、删除失败、二次清理扫描、JWT/目录参数和 organize 路径不一致。修改移动、删除、转码或 CUE 后必须运行。
- 响度回滚测试覆盖备份失败、新文件移入失败、备份恢复成功/失败、备份删除失败；不执行真实 ffmpeg。
- 日志页默认按「操作类型 → 单次执行」「任务 → 每次运行」聚合，同时保留时间平铺。新操作日志写入 `runId/groupId/groupLabel/action/taskId/entries`；旧 JSONL 无这些字段时按来源和消息兼容归组，不能要求迁移历史日志。级别筛选后只保留命中行，搜索组名/任务名应保留对应运行上下文。

- 根目录 `npm run validate` 只检查根 `plugin.json`；构建工具把 `entryHash` / `zipHash` 写入 `dist/_build/plugin.json`，因此以实际打包目录的校验结果为准，除非工具链以后修复该行为。
- 检查 zip 内包含最新 hash 的前端资源、`main.js` 和非空 `entryHash` / `zipHash`，且不含 `.env`。
- 可对纯函数（尤其路径转换、周期计算、CUE 解析）用临时目录中的 Node 断言做快速验证，临时文件放在 `/tmp`，不要留在仓库。
- 无真实宿主时，明确标注 ffmpeg、文件移动、数据库写入和宿主桥接尚未端到端实测；建议用户先在小范围测试目录运行演练。

## 常见高危回归

- 把绝对 `file_path` 再拼一次音乐根，得到 `/music//music/...`。
- 把绝对路径当 `organize.target_path`，导致宿主拒绝或路径穿越。
- 静态路由落在 `/:id` 后面，轮询被当成 id 查询。
- 只按原始选择字符串过滤宿主歌曲，绝对/相对形式不一致导致选中 0 首。
- 批量操作复用任务适配器却没有传 `trackPaths`，结果处理全库。
- 表单缺省值与后端零值不一致，导致默认删源、默认忽略大小写或默认错误格式。
- 清理目录时把 `music://` 传给 `rmdir`，或未限制在音乐根内。
- 构建校验只看 `tail`，忽略前置命令实际失败。
