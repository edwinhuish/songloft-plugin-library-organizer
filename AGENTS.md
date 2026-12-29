# AGENTS.md

本文件面向 AI 编码代理，提供本仓库的结构事实与可直接执行的约束。人类贡献者同样适用。

**阅读顺序建议**：新增/修改前端页面前读 §2、§3；改动批量操作栏前读 §4.4；提交前读 §5.3 与 §6。

| 章节 | 内容 |
| --- | --- |
| §1 项目核心概述 | 项目是什么、边界在哪 |
| §2 技术栈说明 | 依赖与版本、什么不存在 |
| §3 代码架构规范 | 目录、分层、命名、TS、ESLint/Prettier、样式、断点 |
| §4 关键模块说明 | 16 个核心模块的行为不变量 |
| §5 开发工作流 | 命令、提交前门禁、手工验证清单、常见任务步骤 |
| §6 代码提交规范 | 提交信息、粒度、发布 |
| §7 常见问题排查 | 现象 → 原因 → 处理 |
| §8 给 AI 代理的执行约束 | 必须做 / 禁止做 |

---

## 1. 项目核心概述

- **项目性质**：Songloft 平台的 JS 插件（宿主内运行于 QuickJS 沙箱），插件名为「曲库整理」，用于音乐曲库的文件夹整理、元数据刮削与周期性批量处理。
- **当前阶段**：前后端均已实装。后端 `src/` 提供全部业务路由与宿主能力封装；前端生产构建只走真实 API（mock 分支被 tree-shaking 剔除并受产物断言保护，见 §4.21 与 C6）。检索类子任务 scrape/garbled/zh-convert 已实装（见 §4.20.1）；split-cue/voiceprint 仍为 placeholder。
- **交付物**：`dist/_build/`（`plugin.json` + `main.jsc` 字节码 + `static/`）与 `dist/<entryPath>.jsplugin.zip`，均由 `songloft-plugin build` 生成；`npm run build` 末尾自动跑产物断言与 `validate`。

**两个入口，职责分离**

| 层 | 路径 | 运行时 | 职责 |
| --- | --- | --- | --- |
| 插件后端 | `src/main.ts` | QuickJS | 路由、`songloft.storage` / `songloft.songs` 等宿主能力 |
| 插件前端 | `frontend/src/` | 浏览器 | React SPA，构建产物进入 `static/` |

> **P0 起后端已实装**（此前是 demo 骨架）；**P2 起检索类子任务已实装**（scrape/garbled/zh-convert，见 §4.20.1；split-cue/voiceprint 仍为 placeholder）。后端改动约束见 §4.20；`plugin.json` 的版本/哈希字段仍只在发版时改。前端默认 mock 模式，接真实后端走 `frontend/src/lib/api.ts` 的三模式判定（见 §4.21）。

---

## 2. 技术栈说明

### 2.1 前端（主要工作面）

| 类别 | 选型 | 版本 | 备注 |
| --- | --- | --- | --- |
| 框架 | React | 19.2 | 函数组件 + Hooks，路由为自建 hash 实现 |
| 构建 | Vite | 7.1 | `@vitejs/plugin-react`，`base: './'` + `transformIndexHtml` 后置钩子把产物引用改写为 `static/assets/`（经宿主免认证 `/static/*` 路由加载）；`inlineDynamicImports` 强制单入口——发布工具链只重写 HTML/CSS 引用、不重写 JS 之间 import 路径，路由分包在宿主必断链（`scripts/verify-plugin-dist.cjs` 有引用自洽断言） |
| 语言 | TypeScript | 5.9 | `strict` + `noUnusedLocals` + `noUnusedParameters` |
| 样式 | Tailwind CSS | 4.1 | 通过 `@tailwindcss/vite`，**无 `tailwind.config.*`** |
| 组件基元 | shadcn/ui (new-york) + Radix | — | 源码在 `frontend/src/components/ui/` |
| 图标 | lucide-react | 0.544 | 唯一图标来源 |
| 动效 | tw-animate-css | 1.4 | `animate-in` / `slide-in-from-*` 等工具类 |
| 提示 | sonner | 2.0 | `toast.success(...)` |
| 字体 | Roboto + Noto Sans SC | — | **本地自托管** woff2 子集，见 §4.10 |
| 代码检查 | ESLint | 9.x | flat config，配置在仓库根 `eslint.config.mjs` |
| 代码格式化 | Prettier | 3.x | 配置在仓库根 `.prettierrc.json` |

### 2.2 后端与工具链

- `@songloft/plugin-sdk`（`createRouter`、`jsonResponse`、全局 `songloft`）
- `@songloft/plugin-builder`（提供 `songloft-plugin` CLI；其依赖 `@songloft/jsc` 在构建时把 `main.js` 编译为 `main.jsc` 字节码，Linux 二进制执行位由根 `postinstall` 的 `scripts/fix-jsc-perms.cjs` 自动修复）
- 包管理：仓库含 `pnpm-workspace.yaml`（`packages: [frontend]`、overrides 与 allowBuilds）与 `pnpm-lock.yaml`；`package.json` 声明 `"packageManager": "pnpm@12.4.1"`（CI 与本地一致）。根脚本用 `npm run` 形式书写，**优先沿用现有 `npm run` 脚本**。
- 代码质量工具链（**配置与依赖均在仓库根目录**）：ESLint 9 flat config（`eslint.config.mjs`）+ Prettier 3（`.prettierrc.json` / `.prettierignore`）。`frontend/` 下不再有独立 lint/format 配置与脚本。

### 2.3 缺失项（不要假设其存在）

- ❌ 无第三方测试框架（无 vitest / jest / playwright 配置）；回归靠仓库自研的 `scripts/test-*.cjs`（ts 转译 + vm 沙箱 + 故障注入，无框架依赖），统一入口 `npm run test`（见 §5.2）
- ❌ 无第三方路由库（页面切换由自建 hash 路由驱动，见 §4.19）

> ESLint / Prettier 已配置，见 §2.2 与 §5.2；**不要**新增路由库或测试框架——包括用 vitest 替换 `scripts/test-*.cjs` 体系，这是刻意的精简决策。

---

## 3. 代码架构规范

### 3.1 目录结构

```
.
├── src/main.ts                  # 插件后端入口（QuickJS）
├── plugin.json                  # 插件清单：权限、入口、版本、哈希
├── scripts/                     # 可执行验证脚本：test-*.cjs 回归（npm test 聚合）、verify-*-dist 产物断言、smoke-host 冒烟、fix-jsc-perms；无框架依赖
├── eslint.config.mjs            # ESLint 9 flat config（全仓库，含前后端）
├── .prettierrc.json             # Prettier 规则
├── .prettierignore
├── static/                      # 前端构建产物（git 忽略，仅保留 .keep）
├── frontend/
│   ├── index.html
│   ├── vite.config.ts           # outDir 指向 ../static
│   ├── components.json          # shadcn/ui 配置
│   ├── tsconfig.app.json        # 主 tsconfig（路径别名在此）
│   └── src/
│       ├── App.tsx              # 顶层组合：ThemeProvider + AppShell + 页面
│       ├── main.tsx             # React 挂载
│       ├── index.css            # 设计令牌 + 全局样式（唯一 CSS 文件）
│       ├── pages/               # 页面级组件（每个 RouteKey 一个文件）
│       ├── components/
│       │   ├── layout/          # 布局骨架（app-shell.tsx）
│       │   ├── ui/              # shadcn 基元，勿写业务逻辑
│       │   └── *.tsx            # 业务组件（扁平，不建子目录）
│       ├── data/mock-data.ts    # 全部演示数据与相关类型
│       └── lib/                 # 纯函数工具（无 React 依赖）
```

### 3.2 分层与边界（强制）

1. `components/ui/*` **只**放 shadcn 基元与变体定义，不引入 `@/data`。
2. `lib/*` 必须是**纯函数或纯类型**，不得 import React、不得访问 `window`。
3. 业务数据与类型**统一**放在 `data/mock-data.ts`；新增实体类型也放这里。
4. 页面不直接实现通用交互，抽到 `components/` 下的业务组件。
5. 所有跨目录引用使用 `@/` 别名；禁止 `../../` 相对路径穿越（同目录相对导入允许）。

### 3.3 命名约定

| 对象 | 规则 | 示例 |
| --- | --- | --- |
| 文件 | kebab-case | `selection-toolbar.tsx`、`folder-tree.tsx` |
| 组件 | PascalCase，具名导出 | `export function SelectionToolbar()` |
| Hook / 工具 | camelCase | `useTheme`、`tracksUnderFolders` |
| 类型 | PascalCase；联合类型可用 `type` | `type Track`、`type AudioFormat` |
| 常量表 | SCREAMING_SNAKE_CASE | `NAV_ITEMS`、`ACTIONS`、`SUBTASK_CATALOG` |
| 页面文件 | `<page>-<role>.tsx` | `library-workbench.tsx` |

- **默认具名导出**；仅 `App.tsx` 使用 `export default`。
- 界面文案、注释统一使用**简体中文**；代码标识符使用英文。

### 3.4 TypeScript 约束（违反即构建失败）

- `verbatimModuleSyntax: true` → 类型导入必须写 `import type { X } from '...'` 或 `import { type X }`。
- `noUnusedLocals` / `noUnusedParameters: true` → 删除改动后未使用的 import 与变量，**不留 `_unused` 占位**。
- 严格模式：禁止隐式 `any`；事件处理器用 `React.ChangeEvent<HTMLInputElement>` 等显式类型。
- 联合类型穷尽处理；`Record<UnionKey, T>` 用于状态映射（参考 `disabledReason`）。

### 3.4.1 ESLint / Prettier 约束（违反即 `npm run lint` 失败）

配置在仓库根，**不要**在 `frontend/` 内重建配置。关键规则：

| 规则 | 级别 | 说明 |
| --- | --- | --- |
| `@typescript-eslint/no-explicit-any` | error | 禁止 `any`，用真实类型或泛型 |
| `@typescript-eslint/no-unused-vars` | error | 允许 `_` 前缀的形参 |
| `react-hooks/rules-of-hooks` | error | Hooks 只能顶层调用 |
| `react-hooks/exhaustive-deps` | error | 依赖数组必须完整 |
| `react-hooks/set-state-in-effect` | error | **禁止在 `useEffect` 内同步 setState** |
| `import/consistent-type-specifier-style` | error | **类型导入必须独立成句**，禁止 `import { foo, type Bar }` |
| `import/order` | warn | react → lucide → 其他外部 → `@/**`，组间不空行 |

- **`set-state-in-effect` 是本仓库最容易踩的规则**。需要「props/开关变化时重置本地表单状态」时，用**渲染期状态调整**模式（对比上一次的值，在渲染中直接 `setState`），不要写 `useEffect` + `setState`；需要在其它派生场景失效状态时，把状态绑定到来源（如 `{ owner, ids }`）并在渲染期判断失效，参考 `library-workbench.tsx` 的 `trackSelection`。
- `src/**/*.ts`（插件后端）单独放宽：关闭 React 相关规则。SDK 类型通过 `tsconfig.json` 的 `types` 注入（全局声明）+ 显式 `import type`（模块作用域类型）获得，**不需要** triple-slash 引用。
- **类型导入写法固定为两行**，不要混写：

```ts
import { jsonResponse, createRouter } from '@songloft/plugin-sdk'
import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'
```

- Prettier：无分号、单引号、`printWidth: 100`、`trailingComma: all`。格式化与逻辑改动**分开提交**。
- 少数既有约定已在 `allowExportNames` 中放行与组件同文件的导出（`buttonVariants`、`useTheme`、`parseSizeToMb`）；新增类似工具导出时应复用现有文件位置，而非改规则。

### 3.5 样式规范（Material 3 令牌体系）

`index.css` 定义 Light/Dark 双套 CSS 变量，并在 `@theme inline` 中映射为 Tailwind 颜色。

- **优先使用语义令牌类**：`bg-surface-lowest`、`bg-surface-container`、`text-muted-foreground`、`border-outline-variant/50`、`bg-primary-container`、`text-on-primary-container`。
- 高度（阴影）用 `elevation-1` / `elevation-2` / `elevation-3`，不要手写 `shadow-*`。
- 圆角：容器 `rounded-2xl`，胶囊 `rounded-full`，浮动条 `rounded-[28px]`。
- **列表行 / 树节点选中层不加圆角（直角）**：文件夹树行底色、曲目表行底色这类「整行平铺的选中高亮」必须是矩形。行高只有 36~48px，`rounded-xl`（16px）的半径接近半高，相邻多行连续选中时会鼓成「糖葫芦」轮廓，看起来像独立的药丸而非连续区块。需要视觉分组时靠层级缩进与底色深浅，不要靠圆角。
- 字号用**半像素精度**字面量：`text-[13px]`、`text-[11.5px]`、`text-[10.5px]`。
- 深色模式：依赖 `.dark` class（由 `theme-provider` 切换），**不要**写 `dark:` 前缀以外的媒体查询。
- **唯一例外**：底部批量操作栏按产品要求固定为白色（`bg-white` + `text-neutral-*`），不随主题变化。
- **表单控件为 Material「描边式（outlined）」**：`Input` / `SelectTrigger` / `MultiSelect` 的触发按钮统一 `border border-outline-variant/70 bg-surface-lowest dark:bg-surface-low`，聚焦 `focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/30`。
  - 浅色下 `--surface-container-lowest` 就是 `#ffffff`，所以输入框取 `bg-surface-lowest` 即为白底 + 描边的 outlined 形态；**深度主题必须叠加 `dark:bg-surface-low`**，否则白底换成近黑后与弹窗背景（`#131318`）几乎同色，边界消失。
  - hover 只改边框（`hover:border-outline-variant`），不要用 `hover:bg-accent` 改背景。
- **其余卡片内部的分段控件轨道与预览框**仍用 `bg-surface-low`（比卡片暗一级），因为它们是「卡片里的凹槽」而不是可编辑输入框，凹下去更符合 Material 的分层语义。
- **不要**把输入框改回「填充式（filled）」：填充式要求容器本身就是 surface-container 级背景，与当前白色表单卡冲突。
- 输入框 / 下拉框的 hover **只改边框**（`hover:border-outline-variant`），不要改背景（`hover:bg-accent` 会让白底控件整块变灰，破坏 outlined 形态）。
- **列表整行 hover 用状态层令牌 `hover:bg-state-hover`**（`--state-hover` → `@theme inline` 的 `--color-state-hover`，浅色 10% 主色 / 深色 14% 主色）：它是主色淡染，与表头 `bg-surface-low`（深色 `#1b1b21`）天然拉开色相与明度。**不要**用 `hover:bg-accent/40`——`accent` 在深色下算出的行 hover（≈`#1b1b22`）与表头几乎同色，悬停后失去层次。
- **禁止整行 `opacity-*` 做「禁用态」**：整行透明度会把 hover 背景一起削弱，同一 hover 在不同行呈现两种深浅。禁用/暂停行改为只降内容不透明度（`*:opacity-70`），背景层保持不透明。
- 禁止新增 `*.css` 文件；新增令牌写进 `index.css` 的 `:root` 与 `.dark`。
- **Tooltip 跟随主题**：`components/ui/tooltip.tsx` 的 `TooltipContent` 用 `bg-popover text-popover-foreground` + `border border-outline-variant/60` + `elevation-2`，浅色下是白底深字、深色下是 `#24242b` 底浅字。**不要用 `bg-foreground text-background`**（反相配色）：深色主题里会变成浅色气泡，与整体暗色界面割裂。新增提示类浮层与此保持一致。
- **禁止用 HTML 原生 `title` 属性做提示**：浏览器原生 tooltip 是黑色系统气泡，不受令牌与主题控制（明亮主题下会突然冒出一块黑底）。需要悬停提示时一律用 `Tooltip` + `TooltipTrigger asChild` + `TooltipContent`（`TooltipProvider` 已在 `App.tsx` 挂载，无需再包）。省略号截断的文本，把触发元素设为被截断的那个 `span` 本身。

### 3.6 响应式断点

- 桌面断点统一用 `lg:`（1024px）：内容区双列布局等。**例外：顶部导航不再绑定 `lg:` 断点**，改为按 header 实际空间动态折叠（机制见 §4.2），避免「还有空位却全折叠进汉堡」。
- 顶部导航栏固定 56px（`h-14`），全宽度常驻；放不下时折叠为汉堡下拉菜单。
- 双列布局用 `md:flex-row`，面板高度限制用 `max-h-[46vh]` / `min-h-[58vh]`。

---

## 4. 关键模块说明

### 4.1 `frontend/src/App.tsx`

顶层组合。用 `useSyncExternalStore` 订阅 `hashchange` 得到 `page: RouteKey`（见 §4.19），配合 `mobileOpen` 渲染 `LibraryWorkbenchPage` / `ScheduledTasksPage` / `ActivityLogPage` / `SettingsPage`。新增页面：扩展 `RouteKey` 与 `ROUTE_PATHS` → 加 `NAV_ITEMS` 项 → 在 `App.tsx` 增加分支。

全局 `Toaster`（sonner）也只在这里配置一次，页面里只调 `toast.*`，**不要**再渲染第二个 `Toaster`：

- 位置 `top-center`，`theme` 跟随 `useTheme()`，卡片样式在 `toastOptions.classNames.toast`（`rounded-2xl` + `border-outline-variant/60` + `bg-surface-lowest` + `elevation-2`）。
- **`closeButton` 常开**，位置骑 toast 右上角边缘（`!left-auto !right-0` + `[transform:translate(35%,-35%)]!` 覆盖 sonner 默认的左上角定位与 `translate(-35%,-35%)` 偏移，等价官方 RTL 布局），但默认不可见不可点：`classNames.closeButton` 用 `[@media(hover:hover)]:pointer-events-none` + `[@media(hover:hover)]:opacity-0` 隐藏，`group-hover:opacity-100` 浮现 —— 因此 `classNames.toast` 必须带 `group`，否则悬停不生效；`focus-visible:` 分支保证键盘可达。
- 用 `hover:hover` 媒体查询包裹隐藏规则，是为了让**触屏设备**上没有悬停态时按钮保持常显，而不是永久看不见。
- 配色不要自己写 `bg-*` / `border-*`：sonner 会给 `[data-close-button]` 按明暗主题填 `--normal-bg` / `--normal-border`，覆盖后暗色下会出现白底白图标。
- 关闭按钮文案由 `toastOptions.closeButtonAriaLabel: '关闭'` 给出；**它是 `toastOptions` 的字段，不是 `Toaster` 的 prop**，写到外层会被 tsc 拒绝。

### 4.2 `components/layout/app-shell.tsx`

布局骨架，接收 `page` / `onPageChange` / `mobileOpen` / `onMobileOpenChange` / `children`。

- **顶部导航栏布局**：`header` 为 `fixed inset-x-0 top-0 z-40 h-14`（56px），半透明表面 + `backdrop-blur-xl`，底边 1px 分隔线。根容器 `flex h-dvh flex-col pt-14` 抵消固定栏高度。
- header 内从左到右：品牌（Disc3 + 曲库管理台）→ 竖线 → 桌面导航 `nav` → `flex-1` spacer → 容量 chip（QueuePanel）→ 主题分段控件 → 移动端汉堡。nav/竖线/主题控件/汉堡四者的显隐全部由 `navFits` 状态驱动，不再使用 `lg:` 类切换。
- 导航由 `NAV_ITEMS` 驱动，激活态为 `bg-primary-container text-on-primary-container` + `aria-current="page"`，桌面端附带 `Tooltip` 显示 `hint`。
- **桌面导航按实际空间动态折叠，不绑定 `lg:` 断点**：`navFits` 状态由 `ResizeObserver` 驱动，**展开态与折叠态共用同一套「展开所需总宽」判定**：`required = outerWidth(品牌) + outerWidth(竖线) + outerWidth(nav) + outerWidth(队列) + outerWidth(主题控件) + EXPANDED_FIXED_ITEMS(5) * BAR_GAP(8)`，`required + bar 左右 padding <= bar.clientWidth` 才展开；`outerWidth` 取 `getBoundingClientRect().width` 并加上左右 margin。折叠态下竖线 / 导航 / 主题控件仍以 `absolute left-0 top-0 invisible pointer-events-none` 留在 DOM 中（并带 `aria-hidden` + `inert`），宽度仍可测，因此不再需要单独的隐形测量副本，也不再用 `bar.scrollWidth > bar.clientWidth` 另算一套展开态判据——**两套判据在临界宽度会来回翻面（约 820px 处导航栏持续闪烁），这是本机制的根因**。nav 必须 `shrink-0` + `w-max`，否则 flex 压缩会吃掉真实需求宽。汉堡按钮、竖线、主题分段控件三者的显隐都跟 `navFits` 走（主题控件不能用 `lg:block`——900px 窗口 nav 显示而 `lg:` 不满足时，主题切换的唯一入口会同时消失）。首帧用 `window.innerWidth >= 1024` 作初始值，RO 初始回调（`recalc()` 同步调用一次）即纠正。`navFitsRef` 初始必须与 state 初始一致（`useRef(navFits)`）——曾硬编码 `useRef(true)`，导致「初始折叠（<1024）但实际放得下」的窗口卡死折叠。**不要**改回纯 `lg:` 断点切换，也不要恢复「展开态判 scrollWidth 溢出、折叠态判自然宽求和」的双判据。
- **移动端**：汉堡按钮打开 Radix `DropdownMenu`（`w-64`，`align="end"`，向栏体下方展开），复用外层 `mobileOpen` 状态受控；菜单内含导航项（激活项右侧 `Check`）、分隔线、容量条、明亮/暗黑切换。
- `main` 为 `relative min-h-0 flex-1 overflow-hidden`，子页面自行滚动；**无侧边栏、无抽屉**。
- 主题切换入口在两处：桌面端 header 分段控件、移动端下拉菜单 —— 均为 `useTheme()`。

### 4.3 `pages/library-workbench.tsx`（曲库工作台）

- **不再有页面级 title / 描述与整库汇总**（顶部导航已是顶栏模式，页面标题重复占用播放器视口高度）：工作台直接以两栏区起头；原来的「曲库汇总」三枚 `StatChip`（歌曲数 / 文件夹数 / 大小·专辑）与「重新扫描」按钮已移到设置页「曲库统计」分区（见 §4.18），组件在 `components/stat-chip.tsx`。整队完成后的 `invalidateLibraryStats()` 仍由工作台触发。
- 状态：`selectedFolderIds`、`selectedTrackIds`、`query`。
- 派生：`visibleTracks`（选中文件夹含子目录的曲目）→ `filteredTracks`（搜索）→ `selectedTracks`。
- `selectedFolders` 只保留**顶层**选中项，避免父子重复统计。
- 曲目选择绑定在产生它的文件夹集合上（`trackSelection = { owner, ids }`），文件夹变化时在**渲染期**失效，不写 `useEffect` 清空。
- **控制栏的显隐由「有无选中」决定，而不是「有无选中曲目」**：`hasSelection = selectedFolderIds.length > 0 || selectedTrackIds.length > 0`。只勾文件夹也会出现（页面默认勾选「华语流行」，所以首屏即显示），此时按文件夹口径工作、覆盖该文件夹下全部曲目；显式勾了曲目则以曲目为准（`tracksSelected` 区分两种口径，`scopedTracks` 是本次操作的实际目标）。
- 控制栏的 × **只收起控制栏，不清空任何选中**（`toolbarDismissed`）；选择指纹（文件夹 id + 曲目 id 拼接）变化时在渲染期把 `toolbarDismissed` 复位，所以再勾一项就又会出现。**不要**改回「× 等于清空选择」。
- **桌面端矮视口也允许整页滚动**：两栏区保住 `md:min-h-[400px]` 最小高度、根容器 `md:overflow-y-auto`，播放器客户端等矮视口下列表区表头/表脚放不下时出页面滚动条而不是被静默截断；搜索栏弹性占位（`sm:min-w-0 sm:max-w-[480px] sm:flex-1`），窄视口下与标题对半分宽，避免定宽搜索栏把左侧标题挤成只剩省略号。**不要**改回 `md:overflow-hidden` + 定宽搜索栏。

### 4.4 `components/selection-toolbar.tsx`（批量操作栏）

关键交互，改动时保持以下不变量：

1. 外层 `fixed inset-x-0 bottom-0 z-40`，水平居中，`pointer-events-none` + 内层 `pointer-events-auto`；已无侧边栏偏移，勿再加 `lg:left-*`。
2. 栏体 `w-fit max-w-full` + `flex-nowrap` + 白色背景：**宽度自适应内容，永不换行**。
3. 折叠逻辑：`ResizeObserver` 监听外层与栏体，`recalc()` 中按 `rest = bar.scrollWidth - actions.offsetWidth` 与 `42px` 单按钮宽度推算可容纳数量，放不下的尾部 `ACTIONS` 收进 ⋯「更多操作」`DropdownMenu`（向上展开）。
4. 重算触发依赖：容器尺寸、栏体尺寸、`selectedCount`、`selectedFolders.length`。
5. 统计区有两种口径：显式选了曲目显示「已选 N 首 / 大小 · 文件夹数」+ `ListMusic` 图标；只选了文件夹显示「已选 N 个文件夹 / 首数 · 大小」+ `FolderSearch` 图标。两种口径的 `selectedCount` 都是本次操作实际覆盖的曲目数。
6. `disabledReason: Record<ActionKey, string | null>` 是按钮可用性的唯一来源；`null` = 可用，字符串 = 禁用原因（同时作为 tooltip / 菜单副标题）。新增操作须同步补 `ActionKey`、`ACTIONS`、`disabledReason` 三处。
   - 「清理文件夹」**恒定可用**（`clean: null`）：不做任何前置目录扫描，是否有可清理目录由执行时遍历得出。**不要**再加回「子树里没有空目录就禁用」之类的预检测——父目录有音乐不代表子目录不是空的，预检测既容易漏判又要多算一遍整棵树。
7. `parseSizeToMb` 为共享尺寸换算工具，改尺寸格式时一并更新。
8. **点击任一操作按钮先打开设置抽屉，不直接提交**：`BatchActionDrawer`（`components/batch-action-drawer.tsx`）浮在操作栏正上方的居中卡片（`max-w-[440px]`、`rounded-2xl`、`elevation-3`、`animate-in slide-in-from-bottom-3`），底部固定「取消 / 开始执行」，只有「开始执行」才回调 `onAction(label)` 触发原来的 toast。
   - 抽屉由 `configuring: BatchActionKey | null` 单状态控制（`null` 即关闭），点击同一个按钮二次点击收起、`Esc` 与右上角 × 关闭。`Esc` 监听挂在 `document` 上（抽屉不抢焦点，元素级 `onKeyDown` 收不到）。
   - 字段复用 `SettingsFields`（`components/settings-fields.tsx`），schema 来自 `BATCH_ACTION_SETTINGS[actionKey]`（`data/mock-data.ts`），**11 个操作都必须有 schema**；能对应到刮削子任务的操作直接复用 `SUBTASK_SETTINGS` 的同一份定义，不要复制一份。
   - 切换操作、选中项数量变化时用**渲染期状态调整**（`renderedKey` / `renderedCount` 对比）重置草稿，不要写 `useEffect` + `setState`。
   - ⋯「更多操作」菜单里的项走**同一个** `openDrawer`，不要绕过抽屉直接 `onAction`。
   - **危险操作有二次确认**：`BatchActionDrawer` 的 `confirm?: (values) => BatchActionConfirmation | null` 是唯一入口——返回非 `null` 时点「开始执行」先弹 `Dialog`（标题 + 一句风险说明 + 要点列表 + 取消 / 确认），确认后才回调 `onConfirm`；返回 `null` 或未传则直接执行，所以默认行为对 11 个操作中的其余 10 个完全不变。确认框里的清理范围等文案由调用方按当前字段值生成（`values` 为空时回落到 schema 的 `defaultValue`），**不要**把文案写死在组件里。「清理文件夹」是首个用例（`selection-toolbar.tsx` 的 `buildCleanConfirmation`）。
   - **弹窗内容与开合状态必须分开存**：`confirmation`（内容）与 `confirmOpen`（开合）是两个 state，关闭时只改后者。若关闭时把内容一起置 `null`，Radix 的 `zoom-out-95` / `fade-out` 退场动画期间标题与要点列表会先卸载，弹窗会**先塌高再消失**（表现为「高度骤减后关闭」）。
   - **抽屉的 Esc 监听要用 `event.defaultPrevented` 判断是否已被消费**：Radix `DismissableLayer` 在 **capture 阶段**处理 Esc 并 `preventDefault()` 后关闭弹窗，等冒泡到抽屉的 `document` 监听时，state 与 DOM（`data-state` 已变 `closed`）都已是关闭后的值，只靠 state / ref / DOM 查询都会把抽屉一并关掉。判据只能是 `if (event.defaultPrevented) return`。

### 4.5 `pages/scheduled-tasks.tsx`（刮削任务）

- 任务状态持久化到 `localStorage['media-library-tasks']`，`loadTasks()` 解析失败或空数组时回退 `initialTasks`；旧数据缺 `schedule` 时补默认「每天 02:00」，并用 `normalizeSubtasks()` 去重、剔除未知类型（**保留用户设定的先后**），同时用 `normalizeSubtaskOrder()` 补齐缺失的 `subtaskOrder`。
- 删除操作为二次确认 `Dialog`，编辑/新建共用 `TaskDialog`。
- **TaskDialog 为整页滚动**：`<DialogContent pageScroll>`（见 §4.14）。卡片自身不设 `max-h` / `overflow-y`，内容超出视口时由 `DialogContent` 整层滚动，头部标题与底部按钮随内容一起移动。**不要**再给 `DialogContent` 加 `max-h-[90dvh] overflow-y-auto`。
- 周期配置为结构化对象 `ScheduleTask.schedule`（`ScheduleSpec`），**不再存文案字符串**；列表展示的周期摘要与 cron 均由 `lib/schedule.ts` 派生。子任务来自 `SUBTASK_CATALOG`，图标映射在 `lib/subtask-icons.ts`（`SUBTASK_ICONS`）。
- **子任务不再分环节、顺序由用户决定**：`SubtaskMeta` 只有 `type` / `label` / `description`，没有 `stage`；`SUBTASK_STAGES` 已删除。`SUBTASK_CATALOG` 的数组顺序仅代表**新建任务时的默认排列**（按依赖关系排好的推荐顺序：乱码修复 → 简繁转换 → 切割CUE音轨 → 同步曲库 → 声纹识别 → 联网检索 → 音量均衡 → 文件整理 → 清理空文件夹）。
  - **位次模型：`subtaskOrder` 存全量顺序，`subtasks` 存启用集合**。`ScheduleTask.subtaskOrder: SubtaskType[]` 连续覆盖全部 9 个子任务（含未启用项，索引不跳过未启用项）；`ScheduleTask.subtasks: SubtaskType[]` 只存已启用项，由 `executionOrder(order, enabled)` 从位次过滤得出，**其数组顺序恒等于位次顺序**，`handleSubmit` 与 `submitSettings` 落库前都会重算，**不要**把 `subtasks` 当成独立可排序的数据。
  - 排序入口只有一处：**任务弹窗子任务列表的指针拖拽**（每张卡勾选框左侧的 `GripVertical` 手柄，`onPointerDown/Move/Up/Cancel` + `setPointerCapture` 的 Pointer Events 实现，**不要**引入 dnd-kit 等第三方库，也**不要**退回 HTML5 DnD——原生 `draggable` 的拖影由浏览器绘制，无法做缩放/阴影浮起与其余卡片的避让动画）。
  - 拖拽不区分启用状态：全部 9 张卡都可拖动（拖动的是位次，与是否启用无关），落点由 `reorderSubtaskOrder(order, from, to)` 把源项取出插入目标位次、其余项顺延。<br>拖拽实现的三条不变量：① `onPointerDown` 立即 `setExpandedType(null)` 并 `setPointerCapture`，手柄必须带 `touch-none`（否则移动端手指滑动会变成页面滚动），同时 `preventDefault()` 阻止文本选择；② 会话数据放 `useRef`（`session.current`：`from` / `to` / `startY` / `offset` / `step`），**不要**只依赖 state——同一轮事件里 `pointerdown` 后紧跟 `pointermove` 时 state 尚未提交，读到的是旧值；③ 位次换算用 `to = clamp(from + Math.round(offset / step), 0, subtaskOrder.length - 1)`，`step` 在 `pointerdown` 时取**最小行高** + `ROW_GAP(6)`（取最小是因为此时可能还有一张卡展开着，它的高度含面板），越过半行即换位。
  - `normalizeSubtaskOrder(order)` 是位次归一入口：保留已有顺序、去重、剔除未知类型，缺失的目录项按目录顺序补到末尾，保证结果恒为 9 项且无空缺。`normalizeSubtasks(types)` 仍负责启用集合的去重与非法值清理，**两者都不重排用户设定的先后**。保存前与 `loadTasks()` 各调一次；**不要**改回强制按目录顺序归位，否则用户调整的顺序会被悄悄还原。
  - 依赖链仍作为**默认顺序**存在（同步曲库紧跟预处理段、在检索之前批量入库未录入文件——声纹/联网检索等后续子任务需要曲目已入库才能处理；音量均衡先按目标响度归一化音频，文件整理随后消费最终元数据归类移动，因此音量均衡排在文件整理之前；文件整理移动/删除目录后可能产生新的空目录，清理空文件夹必须收尾，排在文件整理之后；匹配依赖干净文件名，排在预处理之后；CUE 切割在单曲匹配与入库之前）。新增子任务插到 `SUBTASK_CATALOG` 里语义最接近的位置，用户可在弹窗里改。
  - **声纹识别的工作模式**（`subtasks.ts` voiceprintAdapter）：scope 只有两档——「修正模式」仅处理标题/艺术家/专辑缺失或乱码的歌曲，「全面模式」处理选中范围内全部歌曲；旧数据里的「兜底模式」等未知值回落修正模式。指纹走宿主 `songs.ensureFingerprint`（宿主已有声纹直接复用，没有则计算并更新回宿主）；宿主 `lookupMetadata` 只取歌词（`lookup_cover: false`，插件不回写封面）；配置 AcoustID key 时按指纹反查，命中且分数 ≥ 阈值才**只填充缺失字段**（已有值含乱码一律不覆盖，交给乱码修复子任务）；任务里排在声纹之前的简繁转换同样作用于取回的元数据（`ctx.task.subtasks` 位次比较 + `subtaskSettings['zh-convert'].target`）。阈值：任务级缺省回退设置页 `settings.voiceprint.threshold`（前端任务弹窗经 `voiceprintThreshold` prop 把 bootstrap 值注入 schema 的 `defaultValue`），全局默认 0.9。
  - **环节标签是纯展示元数据，不随任务位次变化**：`SUBTASK_STAGE: Record<SubtaskType, SubtaskStage>`（`'预处理' | '检索' | '整理'`）按目录默认顺序划分——联网检索与声纹识别属「检索」，检索之前的（含同步曲库，其入库是后续子任务能处理全部本地文件的前提）属「预处理」、之后的属「整理」。渲染走共享组件 `SubtaskStageTag`（`components/subtask-stage-tag.tsx`，琥珀/天蓝/翡翠三色圆角小标签，明暗双套配色），出现在两处：列表页子任务 chip 内、任务弹窗卡片名称右侧。新增子任务时**必须**在 `SUBTASK_STAGE` 补一行（`Record` 穷尽映射，漏了 tsc 报错），并按语义归入三环节之一；**不要**把它改回按任务内 `subtaskOrder` 动态计算——同一环节的标签颜色必须在所有任务里恒定，才起「一眼识别子任务类别」的作用。
- **子任务参数在任务弹窗内联展开，不再有独立设置弹窗**：`SubtaskConfigDialog` 已删除（`task-dialog.tsx` 不再 import 它）。卡片头部的折叠/展开图标只有一个 `ChevronDown`，未展开时靠 `-rotate-90` 转为朝右（见下条），切换 `expandedType`，**同一时刻只展开一个**（再次点击同一张卡即收起）；展开面板复用 `SubtaskSettingsFields`，改动直接写入任务草稿，随外层「创建任务 / 保存修改」一起提交。<br>展开面板底部（页脚）固定三件事：① 「恢复默认值」用 `Button variant="ghost"` + `RotateCcw`，`disabled={!settings && !flags}`，点击 `resetSubtask(type)` **同时清空该子任务的 `subtaskSettings[type]` 与 `subtaskFlags[type]`**，让字段回到 `SUBTASK_SETTINGS` schema 预设；② 「出错停止」是单个 `role="switch"` 胶囊按钮（`bg-surface-low` 轨道内，开启 `bg-destructive` 实心红 + Check 对勾），存在 `ScheduleTask.subtaskFlags[type]`（`{ stopOnError }`），与 `subtaskSettings` 分开存放，**不要**把它塞进字段 schema。③ 「文件整理」的 schema 里**不要**再放 `dryRun` 开关——演练语义已由任务级演练开关统一承担，重复一个会让用户困惑。**演练模式是任务级开关，按钮在弹窗底部操作区左下角**（`FlaskConical` + 「演练模式」，`role="switch"`，开启实心主色 `elevation-1`）：`ScheduleTask.demo`（缺省 false）作用整任务全部子任务，executor 以 `demo ?? task.demo` 消费（手动执行 `runTaskApi(task.id)` 不传参即回退任务级）；新建任务时初始值取设置「演练模式默认值 demoByDefault」；`api.ts` `localTaskToRemote` 直传任务级 demo 并把子任务 `subtaskFlags` 重建为仅 `stopOnError`，后端 `sanitizeTaskBody` 重建 `subtaskFlags` 时同样剥离遗留 `demo` 键——**不要**改回子任务页脚里的 per-subtask 演练开关。
- **「清理空文件夹」（clean-dirs）与批量操作「清理文件夹」共用同一份实现**：核心在 `src/lib/clean-dirs.ts` 的 `runCleanDirs`（自底向上扫描删除空目录；「无音乐文件的文件夹」模式先删非音频文件再删空目录；排除目录名支持 `/` 开头的库内相对路径，否则按目录名任意层匹配；`MAX_CLEAN_DEPTH 32`），与 loudness.ts 同为「子任务 + 批量操作共用」模块。子任务侧适配器 `cleanDirsAdapter`（subtasks.ts，已注册进 `SUBTASK_ADAPTERS`）只做范围解析：定时任务取执行目录（`resolveTaskDirectory`，根目录归一为 `''`；解析失败直接 throw「不在音乐根内或无法解析」防误清全库），批量操作取 `params.folderPaths` / `folderExcludedDirs`；`ACTION_TO_SUBTASK.clean = 'clean-dirs'`（actions.ts）让工作台目录树菜单与定时任务走同一条代码路径——actions.ts 里旧的 `case 'clean'` 已删除，**不要**恢复双实现。排除目录设置键为 `excludedDirs`：**schema 类型是 `kind: 'tags'`（`TagsInput`，`components/settings-fields.tsx`），值为 `string[]`，逐个回车 / 中文逗号 / 分号提交为标签，避免自由文本分隔符歧义；`SettingRow` 对旧逗号串值按分隔符切分迁移**。任务侧适配器（`subtasks.ts:1657`）两种形态都收（`string[]` 或原始逗号串），`library-workbench.tsx` 的 `runAction` / `runFolderFileAction` / 目录级确认文案三处消费点同样双形态兼容；`removeNonMusic = settings.target === '无音乐文件的文件夹'`。进度按 indexAdapter 约定报 `0/1 → 1/1`（目录扫描数不进进度分母）；不设 `failed`，目录不可删只进日志（`toolUnsupported` 后汇总报错），与工作台行为一致。
- 列表页的子任务 chip 是**纯展示标签**（`<span>`，无 `onClick`、无 hover 变色、无 title）：子任务参数只能在任务弹窗里内联编辑。`SubtaskSettingsDialog` / `SubtaskOrderList` / `SettingsBadge` 与「更多操作 → 子任务设置」入口均已删除，**不要**恢复独立设置弹窗。字段渲染器已抽成通用组件 `SettingsFields`（`components/settings-fields.tsx`，含 `SettingRow` / `TemplateInput`），**同时被 `TaskDialog` 与批量操作抽屉 `BatchActionDrawer` 复用**（见 §4.4），新增字段类型只改这一个文件。设置值存于 `task.subtaskSettings`，随任务一起持久化；`SUBTASK_SETTINGS[type]` 为字段 schema（`select` / `text` / `directory` / `number` / `switch` / `multiselect` / `template`），新增设置项只改 schema，不改渲染器。`directory` 类的字段（如 `copy.targetDir`）渲染为 `DirectoryInput`（§4.15），整行占满宽度。`template` 是「整理路径」——单一模板字段 `organize.pathTemplate`（P3 起合并旧「根目录 rootDir / 目录层级 levels / 文件名 fileName」三字段；旧数据由 `synthesizeOrganizeTemplate` 迁移，前端 `draftFor` 与后端 `normalizeTask` 双侧兜底）：`/` 分隔目录段与文件名段，段内 `{占位符}` 用**英文键**（`{albumartist}` `{album}` `{artist}` `{year}` `{format}` `{track}` `{title}`，`{filename}` 还原原始文件名），历史中文键由 `ORGANIZE_KEY_ALIASES` 作为解析别名兼容（旧数据可执行、展示时经 `normalizeOrganizeTemplateKeys` 归一），未识别占位符整体删除、相邻同值目录段自动合并、自动保留原扩展名；解析在纯函数模块 `src/lib/organize-name.ts`（`ORGANIZE_LEVEL_RESOLVERS` / `ORGANIZE_KEY_ALIASES` / `ORGANIZE_KEY_LABELS` / `sanitizeSegment` / `resolveOrganizeFileName` / `resolveTemplateText` / `synthesizeOrganizeTemplate`，自 subtasks.ts 迁出），回归 scripts/test-organize-name.cjs。前端渲染走 `TemplateInput`：占位符 chip 在输入框**上方**（顺序与说明来自 schema 的 `placeholderHelp`，悬浮 chip 用 `Tooltip` 显示说明、点击插入光标处），`frontend/src/lib/organize-template.ts` 的 `validateOrganizeTemplate` 实时校验并标红、`previewOrganizeTemplate` 渲染**相对「执行目录」的示例路径（不带「音乐库根/」前缀）**，示例行尾随 `CircleHelp` 悬浮说明，校验失败时保存被 `validateSubtaskSettings` 拦下——**模板键与校验规则在前端 lib/organize-template.ts 与后端 organize-name.ts 各自实现，改动必须两处同步**。字段带 `group` 时，相邻同组字段上方会插一行小节标题（当前仅「音乐洗版」用）；组内**每个**字段都要写同名 `group`，渲染器只在与前一个字段的 `group` 不同时才插标题。
- **页面不再有 title / 描述**：列表页顶部直接是汇总行（任务数 / 已启用数 / 下一次触发），「新建任务」按钮位于该汇总行右侧（`justify-between` 的同一 flex 行）。**行内操作是「立即执行 / 运行日志 / 更多操作」三个按钮**：`ROW_GRID` 的末列宽度为 `112px`（两个 `size-9` 图标按钮 + 一个同尺寸的 `MoreVertical`），改列宽前先确认 4 个 `gap-0.5` 不会让卡片出现横向溢出。**窄于 `lg`（<1024px）时不再按 6 列单列堆叠**：`ROW_GRID` 基础态是 `grid-cols-[minmax(0,1fr)_auto_auto]`，第一行 = 任务名称（`order-1`）+ 启用开关（`order-2`）+ 操作按钮（`order-3`），第二行是 `col-span-3` 的合并容器（`order-4`，内含目录 / 周期 / 子任务，`flex-wrap` 自动换行）；`lg:` 起该容器切 `lg:contents` 重新拆回 6 列（`lg:grid-cols-[minmax(0,1.45fr)_64px_minmax(0,1.15fr)_136px_minmax(0,1.5fr)_112px]`），桌面布局不变。**不要**改回 `grid-cols-1` 让目录/周期/子任务各自独占一行（会浪费右侧大片空间、卡片被拉高）。
  - 行容器 hover 用 `hover:bg-state-hover`（§3.5），暂停行的 `已暂停` 视觉用 `*:opacity-70` 只降内容、不降背景，理由见 §3.5。
  - **「启用状态」列只有 `Switch`，没有「已启用 / 已暂停」文字**：状态由开关本体（开/关）和任务名旁的 `已暂停` 胶囊表达，再加文字是重复。`Switch` 的 `aria-label` 已给出动作（「暂停 XXX」/「启用 XXX」），别删。窄屏下的小标签「启用状态」保留（仅 `lg:hidden`），它是移动端唯一的列名提示。该列宽度 `64px`（`Switch` 本体 `w-12` = 48px + 余量），**不要**再回到 `112px`。
  - 两个图标按钮复用文件底部同文件的 `IconAction`：`size-9` 圆形 + `Tooltip side="top"`，class 与「更多操作」一致（`hover:bg-accent` + `focus-visible:ring-[3px]`），**新增行内操作一律走它**，不要单独写按钮。
  - 「更多操作」`DropdownMenu` 里的「立即执行」「运行日志」与行内按钮调用**同一个** `runTask` / `setLogTask`，两处入口必须同时存在，不要二选一。
  - `runTask` 调 `runTaskApi(task.id)` 入队真实执行（共用串行队列，支持去重与排队状态；「演练模式」经 `demo` 参数，见 §4.3/A 组），不要改回纯前端演示。
  - **队列排序规则（run-queue.ts）**：手动操作（`kind: 'action'`）插到「最后一个未完成手动操作之后、定时任务之前」，同类保持提交顺序；定时任务追加队尾先进先出。工作台页面不再内嵌进度卡，进度统一走顶部队列面板（`queue-panel.tsx`），toast 引导「可在顶部『队列』查看进度」。刮削任务列表上方同样**不渲染**运行进度卡（行内「执行中」为 `Loader2` 转圈图标、「排队 #N」为文字小徽标，两者都只在 `xl:` 以上显示——转圈图标是固定足印，不撑大操作列，**不要**改回文字徽标）；进度统一入口是队列面板，其当前执行项可点击，弹出 `QueueRunDialog`（`components/queue-run-dialog.tsx`）：上半为队列进度（与列表页进度卡同口径），下半为当前批次实时日志（每 2s 轮询 `fetchTaskRuns` 按 `runId` 对齐批次，最新条目在最上面；批量操作同样落运行日志——taskId 为 `action-<key>`，`executeAction` 以与 executor 相同的节流链路写 `appendTaskRunLog`/`appendTaskRunEntries`/`finalizeTaskRunBatch`/`appendRunSummary`）。
  - **队列项可取消（`POST /api/queue/cancel`）**：取消入口有三处——队列面板当前执行项的「取消任务」按钮、每个等待项右侧的 ×、`QueueRunDialog` 头部「取消任务」。等待项 `cancelQueuedJob(queueId)` 直接出队并释放 dedupeKey（可重新入队）；执行中的运行走**协作式取消**：`requestCancelCurrentRun` 只写 `CurrentRun.cancelRequested` 标记，executor / actions 在进度上报检查点（`reportProgress` / `progress` 命中标记即抛 `RunCancelledError`）与子任务边界响应，结束后批次状态为 `cancelled`（`TaskRunStatus` 新值，前端 `STATUS_META` / `RUN_STATUS_META` 均有琥珀色「已取消」条目，日志页与运行日志弹窗同步）。**不要**改成抛异常外的强杀式中断——适配器在文件边界检查点退出，保证单个文件操作原子完成或未开始。
  - **实时日志链路（executor → logger 流式）**：运行开始即写 `status: 'running'` 批次头到「每运行一文件」`logs/runs/<taskId>/<startedMs>-<runId>.jsonl` → 子任务适配器经 `ctx.log`/`emit`（`ctx.log ?? 本地收集`，批量操作上下文无 log 时回落）逐条上报（organize/split-cue/loudness/garbled/zh-convert/voiceprint/scrape 长循环全量逐首，**无任何「其余 N 项省略」截断**）→ executor 以 1s 节流 + 子任务边界强制调用 `appendTaskRunEntries(taskId, runId, delta)` 追加 JSONL（单运行写入量逼近 8MB 时整批丢弃 + 一条 warn 留痕，结果统计不受影响）→ 结束 `finalizeTaskRunBatch` 回填批次头 + `appendRunSummary`；`/api/tasks/:id/runs` 把「JSONL 里 running 但无摘要」的执行中批次并入返回。**不要**改回「运行结束时一次性写整批」或「每任务单文件多批次」布局——前者弹窗等到运行结束才见日志，后者单任务文件会顶到宿主 10MB 单文件上限。宿主 fs 的 10MB 上限是**单文件**级（SDK `index.d.ts` 的 `SongloftFS` 注释「文件大小上限 10MB」，read/write/append 全部适用），`logs/` 目录总量没有宿主约束——文件级护栏（运行文件 8MB 字节守卫 + 操作日志条数/字节双限量）已全部覆盖，**不要**再加目录级总预算；目录总量的长期收敛交给「日志保留天数」按天清理。
  - **队列进度条口径 = 整体进度，不随子任务边界回退**：`CurrentRun.stepCount`（executor 在 `setCurrentRun` 时写入 = 启用子任务数）是分母，`queue-panel.tsx` 的 `QueueProgress` 与 `queue-run-dialog.tsx` 上半进度区都按 `(已完成子任务数 + 当前子任务完成分数) / stepCount` 计算；批量操作（无 `stepCount`）回退为当前子任务自身的 `processed/total`。文本区只保留**当前子任务**的名称 + 当前步 `done/total`，右侧百分比是整体进度——两者口径不同是刻意的，**不要**合并回单一口径。弹窗的 `fetchTasks` 条件是 `!runTaskId || isAction`（`runLabel` 存在也不能短路，否则「第 N/M 步」计数永不显示）；`live=false` 且批次 `success` 时条子补满 100%（失败保持最后快照值）。
- **运行日志是居中弹窗**：`TaskRunLogDialog`（`components/task-run-log-dialog.tsx`）用 `components/ui/dialog.tsx` 的 `DialogContent`，`h-[min(86vh,720px)] max-w-[920px]` + `flex flex-col overflow-hidden p-0`（无 `pageScroll`，滚动交给内部列表）。受控于 `logTask: ScheduleTask | null`（`null` 即关闭），不要用 `open + task` 双状态。**旧的右侧抽屉（`sheet.tsx` / `task-run-log-drawer.tsx`）已删除，不要重新引入**。**弹窗打开期间每 2s 轮询 `fetchTaskRuns` 整批刷新**（`POLL_MS`，与队列进度弹窗同间隔）：执行中的批次实时追加条目、状态与耗时随之更新；首拉失败 toast 一次，轮询失败静默重试；轮询只 `setBatches` 不动 `selectedRunId`（用户选中的批次保持）。**时间线为最新在最上面**（`visible` 倒序为 `ordered` 渲染），换批次/筛选后回到顶部即看到最新——这是「所有日志最新在前」全站约定的一部分，**不要**改回正序贴底。
  - 布局：`DialogHeader`（标题 + 任务名，`shrink-0`）→ `flex min-h-0 flex-1` 的左右两栏。左栏是**批次列表**（`aside`，桌面 `w-[232px]` 纵向可滚，`sm` 以下退化为横向滚动的条带），右栏是当前批次的详情。
  - 右栏自上而下三段：批次概要（状态 + 起止时间 + 耗时 + 条数）→ 工具条（搜索框 + 四个级别筛选 chip，各带计数）→ 日志时间线（`ol`，`min-h-0 flex-1 overflow-y-auto`）。
  - **数据模型是一个任务对应多批次**：`taskRunLogs: Record<string, TaskRunLog[]>`，每个 `TaskRunLog` 有 `id` / `startedAt` / `finishedAt?` / `duration` / `status` / `entries`，数组按开始时间倒序，第一项即最新批次。**不要**退回「一个任务只有一份日志」的写法。批次与条目来自后端 JSONL 轮询（§4.21），mock 分支仅存在于开发构建。
  - 筛选是**多选级别**（`levels: RunLogLevel[]`，空数组 = 全部）+ 关键字搜索（同时匹配 `message`、`time`、`subtaskLabel(subtask)`），两者是 AND 关系。手动执行入队后新批次由后端轮询返回（日志视图是「按任务 / 平铺」两种，见 §4.21 与 A2）。
  - 换任务时用**渲染期状态调整**（`renderedTaskId` 对比）重置 `selectedRunId` 到最新批次并清空 `query` / `levels`，不要写 `useEffect` + `setState`（会被 `react-hooks/set-state-in-effect` 拦下）。
  - 时间线竖线**必须在 `li` 内单独绝对定位**（`top-4 bottom-0`，最后一条用 `index < ordered.length - 1` 条件渲染，`ordered` 是筛选后倒序数组），图标带 `bg-surface-lowest` 才不会把线截成虚线；`last:hidden` 对唯一子元素的 `span` 无效。**竖线长度要跟着可见条目算，不能用 `entries.length`**，否则筛选后最后一条会拖出尾巴。
  - 日志级别用**形状 + 颜色双通道**：`info` = `CircleDot`、`success` = `CircleCheck`、`warn` = `TriangleAlert`、`error` = `CircleAlert`，各自带 `aria-label`（信息/成功/警告/错误），不要只靠 `text-*` 配色区分。
  - 空态有两种：任务没有任何批次 → 「暂无运行记录」引导页；有批次但被筛没 → 「没有匹配的日志」+「清空筛选」按钮。两者不能合并。
- **TaskDialog 是四个同级小节**：`任务名称` → `执行目录` → `执行周期` → `子任务`。
  - **子任务区是一列可折叠卡片，没有环节标题与描述**：按 `subtaskOrder` 渲染，每张卡头部一行（拖拽手柄 → 勾选框 → 序号 → 图标 → 名称 → 已自定义圆点 → 折叠/展开图标），展开后在下方追加参数面板与页脚。三段标题区（环节名 + 说明 + `已启用 n/m`）已按产品要求删除，**不要**恢复任何分组标题、小节说明或空占位容器。
  - **9 张卡按全量位次排列，序号始终显示且连续**：渲染与顺序都来自 `subtaskOrder`（`SUBTASK_CATALOG` 只提供图标的查表依据），序号 = 位次下标 + 1，**未启用项也显示序号**（灰色 `text-muted-foreground/50`），保证「索引分配不跳过未启用项」。
  - **排序统一走拖拽**：上移/下移按钮已从任务弹窗移除（列表页设置弹窗仍保留）。未启用项同样可被拖动——拖动改的是位次，与启用状态无关，这也是「激活项永远排在未激活项之前」这一旧问题的根治方式。
  - **启停切换不重排、不留空**：勾选只增删 `subtasks`（启用集合），`subtaskOrder` 保持原样，因此停用某子任务后它仍在原位次，勾选回来也回到原位次。**勾选框不触碰面板展开状态**：`toggleSubtask` 不得收起已展开的卡（曾有过「勾选当前展开卡时 `setExpandedType(null)`」的逻辑，因勾选时面板塌缩打断参数编辑已按用户要求移除）——展开/收起唯一入口是卡头中间按钮与右下角图标。
  - **每个子任务都是一张卡片**，背景统一 `bg-surface-lowest`，用边框区分状态：启用 = `border-outline-variant`；未启用 = `border-dashed border-outline-variant/60`。**不要**靠改背景色区分（会破坏与上方表单的视觉统一），也不要恢复「未启用不显示卡片」的版本——那样看不出子任务是一个个可操作的单元。
  - **子任务卡片用 `rounded-xl`（12px），不要用 `rounded-2xl`（16px）**：卡片头部行高约 37px，16px 圆角会让两端接近半圆、整体看起来像胶囊药丸，与「Material 圆角矩形」的意图不符。12px 与同表单的 `Input` / `Select` 圆角一致。
  - **弹窗内部的卡片一律不加 `elevation-*`，只用描边分层**：弹窗本身已是 `elevation-3`，再给内部区块加阴影会出现「阴影叠阴影」的脏边，且白卡阴影落在白底上几乎看不出层次。内部卡片的写法统一为 `rounded-2xl border border-outline-variant/60 bg-surface-lowest`（行卡 `rounded-xl`），靠边框深浅（`outline-variant` vs `outline-variant/60`）与虚线/实线区分状态。`elevation-*` 只用于浮在页面之上的元素：弹窗本体（`elevation-3`）、下拉浮层（`elevation-3`）、分段控件的激活块（`elevation-1`）。
  - **卡片可展开，但同一时刻只展开一张**：`expandedType: SubtaskType | null` 单值状态（不是数组），头部中间按钮（序号 + 图标 + 名称）与右下角图标按钮**都能**切换折叠，图标只有 `ChevronDown` 一个，未展开时靠 `-rotate-90` 转到朝右（**不要**再 import `ChevronRight`），按钮带 `aria-expanded` 与 `aria-label={\`${expanded ? '收起' : '展开'}「${label}」\`}`。点击卡片头部任意空白处同样展开（整行除手柄、勾选框、圆点外都被中间按钮覆盖）。展开面板写在卡片内部、头部下方，用 `border-t border-outline-variant/40` 分隔，**不另套边框或背景**（避免卡中卡）。
  - **展开/收起用 `grid-template-rows` 的 `0fr ↔ 1fr` 插值，不用 `max-height`**：外层 `grid overflow-hidden` + `transition-[grid-template-rows]` + `duration-[260ms]` + `ease-[cubic-bezier(0.32,0.72,0,1)]`，内层必须包一层 `min-h-0` 才能正确塌陷；`max-height` 猜高度会因内容差异出现停顿或截断，`height: auto` 又不可过渡。时长落在需求要求的 200–300ms 区间，缓出曲线避免生硬。收起态面板加 `inert={!expanded}`，让折叠内容不可聚焦、不可点击（也是键盘 Tab 不会钻进去的原因）。
  - **拖拽视觉反馈全部走 `transform`（合成层），只用 `translate3d` + `scale`，禁止在拖拽路径上改 `top`/`margin`（会触发重排、掉帧）**：被拖卡片 `translate3d(0, dragOffset, 0) scale(1.02)` + `zIndex: 20` + `elevation-3`（这是 §4.5 中 `elevation-*` 的唯一内部例外：拖拽中的卡片确实是浮起态）；其余卡片按 `avoidOffset(index)` 位移 ±`step`：`from < to` 时 `(from, to]` 的卡上移一格，`from > to` 时 `[to, from)` 的卡下移一格，形成空位跟随。手柄为 `cursor-grab` / `active:cursor-grabbing`。
  - **落位不能生硬跳转，用「补偿位移 + 两帧放开过渡」三段式**：`pointerup` 里先 `setDraft` 提交新顺序，同一帧把被拖卡片的 `dragOffset` 设为 `offset - (to - from) * step`（提交后它的自然位置已前移 delta，补偿掉才能停在原视觉位置），此帧 `transition` 只留 `box-shadow`/`border-color`（不含 `transform`）；`requestAnimationFrame` 连等两帧后才进入 `release` 阶段、把 `dragOffset` 归零并开启 `transform 180ms` 过渡，计时器到期再清 `dragPhase`/`dragType`。**若在提交那一帧就开启 transform 过渡，卡片会从旧位移插值、出现「掉一格再弹回」**。`dragPhase` 取 `'follow' | 'settle' | 'release' | null`，四态缺一不可。
  - 勾选框 `role="switch"` + `aria-checked` + `aria-label={subtaskLabel(type)}`；停用子任务时同步删除其 `subtaskSettings[type]` 与 `subtaskFlags[type]`，但**保留其位次**（不重排、不留空）。
  - 历史演进（不要回退）：五层卡片嵌套 → 单层列表 + 分隔线 → 环节作为可展开节点 → 环节套整块描边盒子 → 「仅启用项成卡片」→「全部成卡片 + 虚线区分未启用 + 单开手风琴」→「全部常驻展开 + 可折叠多开」→「无环节分组 + 一列平铺卡片 + 设置弹窗承载参数」→「任务弹窗列表内直接排序（序号 + 上下按钮）+ 设置弹窗只管参数」→「位次覆盖全部子任务、未启用项占位不可移动、已启用项可跨越」→ 现在的「卡片内联手风琴（单开）+ 页脚恢复默认/出错停止/演练模式 + 勾选框左侧手柄拖拽排序」→ 「展开收起走 grid-template-rows 高度过渡 + 拖拽改为 Pointer Events 跟手浮动、其余卡片 transform 避让、松手补偿位移平滑落位」→ 最新的「页脚两个布尔改为分段式开关组（胶囊轨道 + 图标）+ 移除文件整理 schema 里重复的演练开关」→ 现在的「演练模式提升为任务级（弹窗底部左下角按钮）、页脚只留出错停止单开关」。
- 页面容器 `max-w-[1280px]` 居中。

### 4.6 `data/mock-data.ts`

全部 mock 的唯一来源，导出：

- 类型：`AudioFormat`、`FolderNode`、`Track`、`SubtaskType`、`SubtaskMeta`、`SubtaskStage`、`SettingValue`、`SettingField`、`ReplaceRule`、`FieldCondition`、`SubtaskSettings`、`SubtaskRunFlags`、`SubtaskFlags`、`IntervalUnit`、`ScheduleSpec`、`ScheduleTask`、`RunLogLevel`、`RunLogEntry`、`TaskRunLog`、`OperationSource`、`ActivityLogEntry`、`ScrapeSource`
- 数据：`LIBRARY_ROOT`、`folderTree`、`tracks`、`SUBTASK_CATALOG`、`SUBTASK_STAGE`、`SUBTASK_SETTINGS`、`initialTasks`、`taskRunLogs`、`activityLogs`、`SCRAPE_SOURCES`、`GENERAL_SETTINGS`、`PLUGIN_VERSION`、`SERVER_VERSION`、`FFMPEG_VERSION`
- 工具：`subtaskLabel(type)`、`normalizeSubtasks(types)`、`normalizeSubtaskOrder(order)`、`executionOrder(order, enabled)`、`canMoveSubtask(order, enabled, type, offset)`、`moveSubtask(order, enabled, type, offset)`、`reorderSubtaskOrder(order, from, to)`

`SUBTASK_CATALOG` 的数组顺序仅是**新建任务时的默认顺序**。任务的位次由 `ScheduleTask.subtaskOrder` 决定（恒为 9 项、连续无空缺，含未启用项），实际执行顺序是它的已启用子集，即 `executionOrder(subtaskOrder, subtasks)`；`ScheduleTask.subtasks` 只存启用集合，落库前的顺序恒与位次一致。`normalizeSubtaskOrder()` 补齐缺失项（不重排已有顺序）。`reorderSubtaskOrder(order, from, to)` 是拖拽排序的唯一入口：取出 `from` 位次插入 `to` 位次、其余项顺延，越界或同位原样返回。`canMoveSubtask()` / `moveSubtask()` 是列表页设置弹窗上下按钮用的一对（中间未启用项可跨越，未启用项自身恒返回 `false`），任务弹窗已改用拖拽、不再调用它们。`normalizeSubtasks()` 只去重并剔除未知类型，**不重排**。`FolderNode` 是树结构（`children`），`Track.folderId` 指向**叶子**文件夹；两者一致性由 `lib/library.ts` 的计算函数保证。`ScheduleTask.subtaskSettings` 按子任务 type 分组存字段值，键必须与 `SUBTASK_SETTINGS` 的 `key` 一致；值类型统一为 `SettingValue = string | number | boolean | string[] | ReplaceRule[]`（`multiselect` 用 `string[]`，`rules` 用 `ReplaceRule[]` = `{ from, to }[]`）。所有把 `Array.isArray(value)` 当 `string[]` 用的地方都要加 `value.every((item) => typeof item === 'string')` 元素守卫，否则 `ReplaceRule[]` 混入会失配。`ScheduleTask.subtaskFlags` 存每个子任务的运行开关 `SubtaskRunFlags = { stopOnError: boolean }`（演练模式已提升为任务级 `demo?: boolean`，不再按子任务存放），与 `subtaskSettings` **分开存放**（它们不是 schema 字段），未配置的子任务按全 `false` 处理。`ScheduleSpec` 是判别联合（`kind` 为 `interval` / `daily` / `weekly` / `monthly` / `once`），只存结构化参数，不存文案。

`taskRunLogs: Record<string, TaskRunLog[]>` 是**任务 id → 运行批次数组**，每个 `TaskRunLog` 代表一次运行（`id` / `startedAt` / `finishedAt?` / `duration` / `status` / `entries`），数组按开始时间倒序、首项是最新批次。`entries[].subtask` 缺省表示调度层记录的（如「任务执行完成」「任务执行失败」），有值时必须是合法 `SubtaskType`，展示时统一走 `subtaskLabel(...)`。

`activityLogs: ActivityLogEntry[]` 是**日志页操作日志分区**的数据（曲库工作台 / 刮削任务 / 系统的人工操作与系统事件），字段为 `id` / `time`（展示用文案，非 ISO 时间戳）/ `level`（复用 `RunLogLevel`）/ `source`（`OperationSource`）/ `message` / `detail?`，按新到旧排列。日志页把两个分区统一成内部 `LogRow` 渲染；定时任务日志分区直接摊平 `taskRunLogs`（批次时间 + 条目时间拼接展示）。`clear` 是演示态内存标记（`cleared` state），刷新即恢复，**不要**真的去改 mock 常量。

`GENERAL_SETTINGS: SettingField[]` 复用子任务设置的字段 schema 机制（`SettingsFields` 渲染器），当前为「写回曲库 / 注册歌词提供者 / 注册封面提供者 / 演练模式默认值（默认开启，防误操作写盘）/ 日志保留天数 / 单源检索超时」——写回曲库对应宿主 `songs.write` 权限，两个提供者开关对应宿主 `songloft.lyrics/covers.registerProvider()` 机制，单源检索超时上限 30 秒是宿主 fetch `X-Fetch-Timeout-Ms` 的硬上限，日志保留天数（0–3650，0=不按天清理，默认 7）是日志保留的唯一用户设置，约束运行明细与操作日志的按天清扫；操作日志另有内部固定 5000 条护栏（非设置项），运行日志无条数护栏、完全按天清理。`PLUGIN_VERSION` 应与 `plugin.json` 的 `version` 一致，改版本号时两处同步。`FFMPEG_VERSION` 是宿主机上经 `songloft.command` 探测的 ffmpeg 版本（纯展示 + 「检测 FFmpeg」按钮）。

### 4.7 `lib/library.ts`

纯函数集合：`flattenFolders`、`collectFolderIds`、`findFolder`、`tracksUnderFolders`、`countTracks`、`listFolderPaths`、`suggestDirectories`。所有文件夹与曲目的关联计算必须走这里，**不要在组件内重写递归**。

`suggestDirectories(paths, input)` 是目录补全的唯一来源，**任何情况下都只列一层**：输入**恰好等于**某已知目录时返回其**直接**子目录；否则把输入拆成「父目录 + 末尾片段」，返回父目录下以该片段开头的**直接**子目录（不跨层级前缀匹配）；输入为空时只返回最浅层的目录。末尾 `/` 会被忽略（`/` 根路径除外）。输入是叶子目录时返回空数组（无子目录可建议），由调用方决定是否展示空下拉。**不要**改回「前缀匹配全部目录」——那样会把整棵子树的深层目录一次性铺进下拉。

### 4.8 `components/theme-provider.tsx`

- `localStorage['media-library-theme']` 持久化；缺省读 `prefers-color-scheme`。
- 切换时给 `documentElement` 加 `theme-transition` class 260ms，实现颜色过渡。
- `useTheme()` 在 Provider 外调用会抛错——组合根必须是 `ThemeProvider`。

### 4.9 `src/main.ts`（插件后端）

- `createRouter()` + `router.handle(req)`，挂载 `onInit` / `onDeinit` / `onHTTPRequest` 到 `globalThis`（QuickJS 必须显式暴露）。
- 所有 `songloft.*` 调用**必须 `await`**。
- 现有路由为 SDK 示例：`GET /api/hello`、`GET|POST /api/config`、`GET /api/songs`。
- **类型来源分两类，不要混淆**：
  - `Songloft`、生命周期函数签名等由 SDK 的 `declare global` 提供，靠 `tsconfig.json` 的 `types: ["@songloft/plugin-sdk"]` 自动注入，可直接使用。
  - `HTTPRequest`、`HTTPResponse`、`Router`、`RouteHandler` 等位于 SDK 的**模块作用域**，仅在文件末尾 `export`，**必须显式 `import type`**。`tsconfig.json` 的 `types` 对它们无效，加 `/// <reference types="@songloft/plugin-sdk" />` 也无效（已实测）。

### 4.10 字体（`src/assets/fonts/` + `index.css`）

字体**全部本地自托管**，运行时无任何外部 CDN 请求。

| 文件 | 内容 | 体积 |
| --- | --- | --- |
| `roboto-var.woff2` | Roboto 可变字重（wght 100–900），拉丁字母、数字、常用符号子集 | ~75 KB |
| `noto-sans-sc-var.woff2` | Noto Sans SC 可变字重（wght 100–900），GB2312 全量汉字 + 中文标点子集 | ~2.0 MB |

- `@font-face` 声明位于 [index.css](file:///home/edwin/Code/songloft/songloft-plugin-library-organizer/frontend/src/index.css#L10-L31)，`src` 用相对路径 `url('./assets/fonts/...')`，由 Vite 处理为带哈希的产物。
- 通过 `unicode-range` 分工：拉丁走 Roboto，CJK 走 Noto Sans SC，浏览器按需下载。
- `--font-sans` 的回退链为 `system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif`。
- **禁止**在 `index.html` 重新引入外链字体（`fonts.googleapis.com`、`miaoda.feishu.cn` 等）；离线性是硬性要求。
- **禁止**直接放入未经子集化的完整字体（Noto Sans SC 全量约 17 MB）。新增字符集需重新子集化，做法见 §5.5「更新字体子集」。
- 仅使用 400 / 500 / 700 三档字重（`font-normal` / `font-medium` / `font-bold`）；可变字体已覆盖 100–900，无需按字重拆文件。

### 4.11 `components/ui/multi-select.tsx`（多选下拉基元）

子任务设置里「数据源」「修改范围」使用的自建多选控件（标签化 Select），改动时保持以下不变量：

1. **不能换成 Radix `Select` 或 `DropdownMenuItem`**：两者选中后都会自动关闭菜单，与产品要求的「点其它项不收起」冲突。实现为 `DropdownMenu` + 原生 `<button role="menuitemcheckbox">`，在 `onPointerDown` / `onClick` 里 `preventDefault()` + `stopPropagation()` 阻止 Radix 的关闭行为。
2. **触发区是 `div role="combobox"`（不是 `button`）**：内部要放标签删除按钮与清空按钮，button 不能嵌套 button；因此无法被 `<fieldset disabled>` 原生禁用，改用 `locked()` 读 `closest('fieldset:disabled')` 显式拦截展开，并加 `[fieldset:disabled_&]:` 变体兜底样式。
3. **已选项在触发区以标签展示**：每个标签带一颗 `X` 删除按钮（`aria-label="移除「xxx」"`），末尾一枚圆形 ⊗ 清空全部；空值显示 `placeholder`。不是「已选 N 项」摘要文案。
4. **下拉是一个工具区**：首行 = 搜索框 +「全选」+「反选」横排，**「全选」必须在「反选」左侧**。
5. 选项为**两列网格**（`grid grid-cols-2`），勾选项右侧显示 `Check`，文字颜色不变；**选项格子不加灰色底**，只在 hover / focus 时 `bg-accent`。
6. 搜索词由 `query` 状态控制，收起时清空；无匹配时渲染「没有匹配的选项」空态。
7. `onChange` 输出**按 `options` 顺序**排列（`options.filter(...)`），保证标签顺序与持久化值稳定。全选 = `[...options]`，已全选时再点 = `[]`；反选 = `options.filter((o) => !value.includes(o))`。
8. 通过 `aria-label` 传入字段名（如 `field.label`），否则同类下拉在屏幕阅读器里同名无法区分。
9. `MultiSelect` 只是 UI 基元，**不含**默认值逻辑；「未配置时默认全选」由调用方（`SettingRow` 的 `multiValue`）负责。

### 4.12 `lib/schedule.ts`（执行周期纯函数）

刮削任务周期的唯一计算来源，全部为纯函数，**不要**在组件里重写时间推算：

| 函数 | 作用 |
| --- | --- |
| `describeSchedule(spec)` | 周期的人类可读摘要，用于列表行、toast、对话框提示 |
| `scheduleToCron(spec)` | 生成 cron；`once` 与 `interval` 的「每 N 天」返回空串（cron 无法精确表达） |
| `computeNextRuns(spec, count, from)` | 接下来 N 次执行时间；配置非法或已过期返回 `[]` |
| `validateSchedule(spec, now)` | 返回错误文案，`null` 表示合法 |
| `formatRunTime(date, now)` | 预览格式：`今天 HH:mm` / `明天 HH:mm` / `MM-DD HH:mm` / `YYYY-MM-DD HH:mm` |

关键语义（改动前务必确认）：

1. `interval` 对齐规则与 cron 步进一致：分钟对齐到 N 的倍数、小时对齐整点、天对齐自然日 00:00。
2. 「每 N 天」以 `Date.UTC` 的整数天序号取模作锚点，保证同一配置在任何时刻预览结果一致；该类型不输出 cron。
3. `monthly` 逐月推进，当月不存在的日期（如 2 月 31 日）自动跳过；最多向前找 36 个月。
4. `once` 的时间必须严格晚于 `now`，执行后由业务层暂停任务（本仓库仅前端原型，未实现）。
5. `INTERVAL_UNITS` 的 `max`（分钟 59 / 小时 23 / 天 30）是校验上限，改上限只需改这里。

### 4.13 `components/schedule-editor.tsx`（执行周期编辑器）

- 形态为**「类型下拉 + 参数控件」的单行**（不是标签页，也不是日期网格）：左端 `Select` 选类型（间隔 / 每天 / 每周 / 每月 / 仅一次），右侧按类型渲染参数，`flex-wrap` 兜底窄屏折行。
  - 间隔 = 每 `[数量]` `[分钟/小时/天]`；每天 = `[time]`；每周 = 7 个短标签胶囊（`WEEKDAY_SHORT`）+ `[time]`；每月 = `MultiSelect`（31 天，复用搜索/全选/反选）+ `[time]`；仅一次 = `[datetime-local]`。
  - **本组件不再自带描边卡片**：外层只有 `flex flex-col gap-2`，控件直接平铺在调用方的表单里。它嵌在任务弹窗的白底表单中，再套一层 `border` + `bg-surface-lowest` 会与弹窗内的其它字段形成「卡中卡」，层级冗余。**不要**把 `rounded-2xl border ... p-3` 加回来。
  - 字段权重低，所有类型**同高（约 61px，含预览行）**：这是此前标签页 + 31 格日期网格曾撑到 410px 的直接修正。**不要**恢复标签页或多列日期网格。
  - **左右两侧控件圆角统一为 `rounded-lg`**：`SelectTrigger`（周期类型、间隔单位）、`Input`（数量 / time / datetime-local）、`MultiSelect` 全部显式覆盖为 `rounded-lg`，因为基元默认是 `rounded-xl`（`Input` / `SelectTrigger`）与 `rounded-lg`（`MultiSelect`）。改任意一处宽度或圆角时，四处要一起看，**不要**出现一侧 8px、另一侧 12px 的混排。
- 切换类型时经 `switchKind()` 尽量沿用已有时间点（`time` 字段），避免用户重填；间隔类型重置为「每 1 小时」。
- 每周胶囊为原生 `<button aria-pressed>`，选中态 `border-primary/40 bg-primary/12 text-primary`。
- 底部一行校验/预览：有错误时只渲染 `role="alert"` 的 `text-destructive` 文案；合法时渲染「接下来 3 次执行」与右对齐的 cron（cron 为空则不显示）。
- **不要在调用方（`task-dialog.tsx`）再叠一行「周期摘要 + cron」**：预览行已含 cron，重复会让同一信息在一屏内出现两次并多占约 26px。列表页的周期摘要是 `describeSchedule` 独立渲染，与本组件无关。
- 组件只接收 `value` / `onChange`，不持有内部状态；`now` 可注入，便于固定基准时间。

### 4.14 `components/ui/dialog.tsx`（弹窗基元）

`DialogContent` 有两种排版模式，由 `pageScroll` 开关切换，**默认仍是居中固定弹窗**：

| 模式 | 用法 | 行为 |
| --- | --- | --- |
| 默认 | `<DialogContent>` | `fixed top-1/2 left-1/2` 居中，卡片自带圆角/阴影，适合短内容 |
| 整页滚动 | `<DialogContent pageScroll>` | `Content` 自身 `fixed inset-0 overflow-y-auto`，内层 `min-h-full` 居中容器包住卡片 |

整页滚动模式的关键点：

1. **卡片本体不设高度上限、不加 `overflow-y`**：`max-h-*` / `overflow-y-auto` 会重新引入内部滚动条，与整页滚动目标冲突。
2. 滚动容器用 `DialogPrimitive.Content` 本身（而非额外 div），因为 Radix 的模态滚动锁会把 Content 加入滚动白名单；套一层普通 div 会出现「滚不动」。
3. 卡片样式拆成 `CARD_CLASS` / `ANIMATION_CLASS` 两个常量复用，两种模式视觉一致（圆角 `rounded-3xl`、`elevation-3`、`p-6`）。
4. 内层 `p-4 sm:p-6` 提供小屏边距，`min-h-full` 保证内容不足时仍然垂直居中。
5. 关闭按钮为 `absolute top-4 right-4`，两种模式下都相对卡片定位。

### 4.15 `components/directory-input.tsx`（目录补全输入）

`DirectoryInput({ value, onChange, id, placeholder })`，TaskDialog 的「执行目录」字段专用，把 `Input` + 候选下拉封装为一个受控组件（自身不持有输入值，只持有「是否展开/展开方向/高度上限」）。

1. **候选来源唯一**：`suggestDirectories(listFolderPaths(folderTree), value)`，不要在组件内另写过滤逻辑（见 §4.7）。
2. **展开时机**：`onFocus` / `onClick` / `onChange` 都会展开；`input` 值变化时立即重新计算候选。`expanded = open && (suggestions.length > 0 || isKnownDirectory(...))` —— 选中叶子目录时无候选但仍保持展开，渲染「该目录下没有子目录」空态行。
3. **点击外部或焦点移出收起**：`pointerdown` + `focusin` 两个 document 监听器判断目标是否在 wrapper 内；下拉容器 `onMouseDown` 里 `preventDefault()`，避免点选项时输入框先失焦导致下拉提前关闭。
4. **方向自适应**：`updatePlacement()` 读 wrapper 的 `getBoundingClientRect()`，`spaceBelow = innerHeight - rect.bottom - 16`、`spaceAbove = rect.top - 16`；当 `spaceBelow < 132` 且 `spaceAbove > spaceBelow` 时向上翻转（`bottom-full mb-1`），否则向下（`top-full mt-1`）。`maxHeight` 取可用空间并夹在 `132–264px`。
5. **展开期间随视口更新**：监听 `resize` 与捕获阶段 `scroll`（任何祖先容器滚动，含整页弹窗），重新贴住输入框。
6. **下拉本体 portal 到 `body` + `fixed` 定位**：子任务设置弹窗内部有 `overflow-y-auto` 滚动区，`absolute` 下拉会被裁切。因此必须 `createPortal` 到 `document.body`，坐标由 `updatePlacement()` 用 `getBoundingClientRect()` 换算成视口值。配套三个不可省的细节：
   - `pointer-events-auto`：Radix 模态给 `body` 加了 `pointer-events: none`，portal 出去后要显式放开，否则整个下拉点不动；
   - `z-[60]`：必须高于 Dialog 的 `z-50`；
   - **必须在下拉节点上 `wheel` / `touchmove` 做 `stopPropagation()`**（见第 7 条）。
7. **滚轮滚动必须自行放行**：Radix `Dialog` 的 `RemoveScroll`（react-remove-scroll）在 `document` 冒泡阶段监听 `wheel` / `touchmove`，凡目标不在滚动白名单（`lockRef` + `shards`）内的一律 `preventDefault()`。portal 到 `body` 的下拉正好落在被拦截范围内，滚轮会完全失效。解决方式是在下拉节点的 `useEffect` 里挂 `wheel` / `touchmove` 监听并 `stopPropagation()`，让 `document` 收不到事件，浏览器即恢复原生滚动。**不要**改成给 `DialogContent` 传 `shards`：`shards` 是 Dialog 打开时一次性计算的，下拉是后挂载的 portal，拿不到引用。
8. **点击候选后不收起**：`select()` 只 `onChange(path)` + `updatePlacement()`，让下拉原地刷新为该目录的子目录，用户可继续逐级下钻；收起只由点击外部 / 焦点移出 / Escape 触发。
9. **Escape 必须用 window 捕获阶段**：Radix `DismissableLayer` 在 `document` **捕获**阶段监听 Escape，React 合成事件（根容器冒泡）里 `stopPropagation()` 拦不住，一次 Escape 会连外层弹窗一起关掉。正确写法是在 `useEffect` 里 `window.addEventListener('keydown', handler, true)`，命中后 `preventDefault()` + `stopPropagation()` + `setOpen(false)`。**不要**改成 `onKeyDown` 合成事件。
10. 下拉项为原生 `<button role="option">`，不要换成 Radix `Select`（会与输入框的受控编辑冲突）。

### 4.17 `pages/activity-log.tsx`（日志页）与 `components/log-meta.tsx`

日志页是**列表 + 详情主从布局**：左栏列表每项是一次执行（`flattenRuns` 跨分组摊平、全局按执行时间新到旧，携带所属分组名提供任务/来源上下文），右栏详情展示选中执行的头部概要（状态/演练/耗时/行数）与完整日志行时间线（`LogItem`：图标 → 时间 / 来源胶囊 / 子任务名 → 消息 → `detail` 等宽字体）。**批次内行序也是新到旧**（`log-grouping.ts` 构造 rows/displayRows 时反转，操作日志与任务日志两条路径一致；`filterLogGroups` 保序透传，不要在渲染层再反转一次）。顶部仍是胶囊分段切换（`bg-surface-container` 轨道 + 选中 `bg-surface-lowest` + `elevation-1`）+ 搜索框 + 四个级别筛选 chip（复用 `LEVEL_META`，chip 上带各级别计数）。**没有「按任务/平铺」视图切换**——聚合结构保留在 `log-grouping.ts` 纯函数与导出中，页面只消费摊平后的列表。

1. **级别元数据唯一来源是 `components/log-meta.tsx`**：`LEVEL_META: Record<RunLogLevel, { Icon, className, label }>` + `LEVEL_ORDER`，运行日志弹窗（§4.5）与日志页都从这里取，**不要**在任一处复制图标映射。
2. **换分区必须重置筛选与选中**：用渲染期状态调整（`renderedSection` 对比 `section`，直接 `setState` 清空 `query` / `levels` / `selected`），不要写 `useEffect` + `setState`（§3.4.1）。
3. **筛选语义与运行日志弹窗一致**：级别多选（空 = 全部）AND 关键字搜索；筛选经 `filterLogGroups` 同时作用列表与详情，列表项计数展示筛选后的行数。
4. **导出 / 清空是演示态**：导出用 `Blob` + 临时 `<a download>` 下载当前筛选结果为文本；清空走二次确认 `Dialog`（复用 §4.14），确认后只置 `cleared` 内存标记，刷新恢复，不改 mock 常量。空态分「日志已清空」与「暂无日志」两种文案。**页面不再有 title / 描述**；「导出」「清空」收进左栏列表信息栏（执行次数那一行）右侧的 `Ellipsis` 下拉菜单（`DropdownMenu`，`align="end"`，清空项用 `variant="destructive"`），不再占顶部工具栏。
5. 定时任务日志分区的行 `id` 由 `批次 id + 条目时间 + 消息` 拼接，任务名用 `initialTasks` 查 `taskRunLogs` 的键（任务 id）还原，查不到时回退显示 id。

### 4.18 `pages/settings.tsx`（设置页）

五个分区自上而下：**曲库统计**（`StatCard` × 4 + 根目录/格式分布胶囊行 + 曲库汇总 `StatChip` 行与「重新扫描」按钮，首屏概览）、**网络检索源**（`SCRAPE_SOURCES` 卡片 + 声纹识别同规格卡片，含每源配置与凭据行）、**通用**（`GENERAL_SETTINGS`）、**曲库同步待处理**（host 模式且有批次时）、**关于**（版本行 + 检查更新/服务状态按钮）。

1. **曲库统计走 `useLibraryStats()` 两档拉取**：轻量统计（宿主歌曲表聚合，立即请求，约 1s 内返回）与磁盘概况（文件夹/待整理，整库遍历，首次挂载延后 1.2s）。「文件夹 N · 待整理 M」只在磁盘概况返回后渲染；不要把这两个数字并回轻量统计——那会让 `/api/stats` 重新触发整库遍历，把同 VM 的设置页配置请求拖到十余秒后。统计放在页面最前是因为轻量化后响应恒快，可以承担首屏概览角色；若统计再次变慢，先拆请求而不是挪分区。**曲库汇总 `StatChip` 行（歌曲数 / 文件夹数 / 大小·专辑）与「重新扫描」按钮（`invalidateLibraryStats({ refreshDisk: true })`）就在本分区最上方**，样式沿用工作台原胶囊布局（`components/stat-chip.tsx`）；`useLibraryStats()` 的 `refreshing` 在两档请求都落定后复位，供按钮的「扫描中」态与 `RefreshCw` 旋转动画使用。
2. **声纹识别是全局默认参数**，复用 `SUBTASK_SETTINGS.voiceprint` 的 schema 与 `SettingsFields` 渲染器，值存页面 state（演示态）；**不要**在 mock 里另造一份重复 schema。
3. **通用设置持久化到 `localStorage['media-library-settings']`**，读取失败静默回退空对象；检索源开关只改页面 state 并 toast 反馈。通用设置项必须对照宿主实际能力设计（超时上限 30s、写回走 `songs.write`、提供者注册走 `songloft.lyrics/covers`），不要臆造宿主没有的开关。
4. `PLUGIN_VERSION` / `SERVER_VERSION` / `FFMPEG_VERSION` 来自 mock-data（§4.6），版本行胶囊用 `font-mono tabular-nums`；改 `plugin.json` 版本时同步 `PLUGIN_VERSION`。
5. 页面骨架与日志页一致：`h-full overflow-y-auto` + `max-w-[1280px] mx-auto` + 分区 `SectionTitle`（图标 + 标题 + hint）；**四个页面（工作台 / 刮削任务 / 日志 / 设置）都已在页面级去掉 h1 标题与描述**（顶栏导航已表明当前位置，重复标题在播放器小视口下挤占高度），不要恢复。
6. **源卡片外壳本地优先渲染**：`sources` 以本地 `SCRAPE_SOURCES` 目录初始化（首帧即渲染卡片，不空等 bootstrap），bootstrap 到达后整体替换为后端注册表清单（后端仍是权威，兼容源增删）；必填凭据字段（`sourceMeta`）、凭据值与每源配置仍随 bootstrap 填充，缺省时由各 `DEFAULT_*` 常量兜底。不要把 `SCRAPE_SOURCES` 的演示 `enabled` 值当真值用——设置页不渲染启用开关，启用态由后端按凭据完整性推导。

### 4.19 `lib/router.ts`（自建 hash 路由）

插件以静态产物加载（宿主注入 `<base href="…/api/v1/jsplugin/{entryPath}/">`，无服务端 rewrite），因此用 hash 表达当前页面，**不引入第三方路由库**。

| 导出 | 作用 |
| --- | --- |
| `RouteKey` | 路由键联合类型（当前为 `library` / `tasks` / `logs` / `settings`） |
| `DEFAULT_ROUTE` | 空 hash 或未知路径的落地页 |
| `parseHash(hash)` | 解析 `location.hash` 为 `RouteKey`，未知值回退默认路由 |
| `toHash(route)` | 路由键 → `#/xxx` |

关键约定：

1. `ROUTE_PATHS` 是路由键与 URL 段的唯一映射，新增页面两处都要加（`RouteKey` + `ROUTE_PATHS`）。
2. 本文件只放纯函数；`hashchange` 订阅与 `history` 操作留在 `App.tsx`（`useSyncExternalStore(subscribeHash, getHashSnapshot)`），保持 `lib/*` 无 DOM 依赖。
3. 导航一律写 `window.location.hash`，不要用 `pushState` 手拼，避免与浏览器历史不同步。
4. 地址栏归一化在 `App.tsx` 的 effect 里用 `history.replaceState` 完成（空 hash、未知路径、末尾斜杠都重写为规范形式），**不要**用赋值 hash 归一化，否则会往历史里塞多余记录。
5. hash 不带查询参数与嵌套层级；若将来需要状态化的深链（如选中某个任务），先扩展 `parseHash` 的返回结构，不要在组件里直接 `substring` 解析 hash。

### 4.20 插件后端（`src/`，P0 起实装）

QuickJS 沙箱内运行，SDK `@songloft/plugin-sdk`。**单 VM 单线程**：HTTP handler 与定时器回调共用一把锁，只在 `await` 点交错——批处理必须分片 await，禁止 >50ms 同步循环，否则轮询端点无法插入。

```
src/
├── main.ts            # 入口：生命周期 + onHTTPRequest 分发（含 /lyric-search、/cover-search provider 回调）；ffmpeg/服务端版本探测注入 routes；syncProviders 按设置开关注册歌词/封面 provider
├── lib/
│   ├── types.ts       # 与前端共享类型（LibraryTrack/LibraryStats/GeneralSettings/ScrapeSource/ScheduleTask/ScheduleSpec/RunLogEntry…）
│   ├── storage.ts     # songloft.storage 封装（settings/sources/tasks/runHistory 键控读写 + schema 回退默认值）
│   ├── schedule-due.ts# 调度判定纯函数 isTaskDue/shouldAutoDisable（interval 槽位 + timed 窗口 + once）
│   ├── subtasks.ts    # 子任务适配器：copy / organize / garbled（双重编码还原）/ zh-convert（opencc-js）/ scrape（调 scrape-task）；split-cue、voiceprint 仍为 placeholder
│   ├── scrape-task.ts # scrape 子任务主体：matchMode 三档评分匹配 + skipMatched 过滤 + songs.update 写入（演练模式零写入）
│   ├── scrape-sources.ts # 检索源适配器：netease/kugou/kuwo/migu/itunes/musicbrainz 免凭据可用；qq 需 Cookie、spotify 需 OAuth（凭据存 settings/credentials）；fetchNeteaseLyric 供歌词 provider
│   ├── garbled.ts     # 双重编码还原（UTF-8→Latin-1 误读）：手写 UTF-8 解码器（QuickJS 无 TextEncoder）；GBK/Big5 不支持
│   ├── zh-convert.ts  # opencc-js 封装：cn↔tw 双向转换器惰性创建复用；字典内嵌 bundle（约 2.2MB）
│   ├── executor.ts    # 串行执行队列：enqueueRun→drainQueue→executeTask（分片 await、CurrentRun 状态、run 日志落盘）
│   ├── scheduler.ts   # 30s 心跳 tick：到期任务写 lastRunAt 防重复 → enqueueRun(id,'schedule')
│   ├── logger.ts      # 双通道日志：logs/activity.jsonl（操作）+ logs/runs/<taskId>/<startedMs>-<runId>.jsonl（运行，每运行一文件），按条数与天数轮转
│   ├── music-root.ts  # music_path 推导（localLibrary 桥接 → 设置接口 → songs.list 公共前缀）+ 相对/music:///绝对互转 + 外部命令绝对根推导 resolveCommandRoot（pwd 剥插件数据目录后缀得宿主 cwd，test -d 校验）
│   └── scanner.ts     # 递归 readdir(music://)（MAX_DEPTH=6 防环）→ 文件树 + tracks（host/orphan 合并视图）
└── routes/index.ts    # 薄路由层：参数解析 + 服务调用；registerRoutes(deps) 依赖注入探测函数与 syncProviders（设置 PUT 后重新对齐 provider 注册）
```

路由清单（P0+P1）：`GET /api/bootstrap`（版本+统计+设置+检索源聚合）、`GET/PUT /api/settings`、`GET/PUT /api/sources`、`GET/DELETE /api/logs?type=activity|task`（level/q 过滤在服务端）、`GET /api/library/tree`、`GET /api/library/tracks`、`GET/POST /api/tasks`、`GET/PUT/DELETE /api/tasks/:id`、`POST /api/tasks/:id/run`（手动触发，body 可传 demo）、`GET /api/tasks/:id/runs`（运行批次倒序）、`GET /api/tasks/current`（执行器当前状态）。另有宿主回调端点（不进 createRouter，main.ts onHTTPRequest 前置分发）：`POST /lyric-search`（body `{title, artist, album?}` → `{lyric} | {}`，网易搜索拿 id 再取 LRC）、`POST /cover-search`（→ `{cover_url} | {}`，iTunes 搜索按标题/艺术家/专辑打分）。

关键约束：
1. **fs 10MB 单文件上限**——日志/缓存一律 JSONL 追加 + 条数轮转（`readAndRotate`/`appendTaskRunLog`），不要整块 JSON 堆积。
2. **music_path 推导是启发式**——空曲库或全 remote 歌曲时返回 `null`，调用方必须处理降级（bootstrap 的 `stats.musicPath` 可为 null）。
3. 类型导入两行式、禁 any 等 §3.4 约束对 `src/` 同样生效（React 规则除外）。
4. `scanner.ts` 的 `walk` 是逐目录 await 的 BFS——每次 readdir 之间让出锁，未来加大扫描量时保持该模式。
5. **所有宿主 fs 调用必须走 `lib/fs-guard.ts` 的超时护栏**——宿主 fs 桥对挂死/离线的存储（NFS/SMB 掉线）会永久不返回（无错误也无超时），直接 `await songloft.fs.*` 会把整个 QuickJS VM 挂死。fs-guard 用 `Promise.race` + `setTimeout(15s)` 包装全部 9 个方法（`fsReadDir/fsReadFile/fsWriteFile/fsAppendFile/fsUnlink/fsExists/fsMkdir/fsStat/fsRename`，`FS_TIMEOUT_MS = 15000`），超时抛 `FsTimeoutError`（文案含操作 label、路径与「检查宿主音乐目录是否可达/已挂载」提示）；成功路径 `.finally(clearTimeout)` 不留悬挂定时器。**不要**新增直接调用 `songloft.fs.*` 的代码。错误语义分级：`readDirOnce` 只把超时向上抛（前端目录树显示红字），目录被删/无权限仍按空处理；后台 `walk` 对子目录的 `listMusicDir` 捕获 `FsTimeoutError` → `log.warn('目录读取超时，跳过：…')` + 返回空继续推进（整库扫描不因单目录挂起而失败），其它错误保持上抛；clean-dirs 超时上抛中止任务（宁可不动不可误删）；copy-files / split-cue / 歌词读写维持各自的 catch 语义。回归：`scripts/test-fs-guard.cjs`（可控时钟手动触发超时，不真实等待 15s）。
5. **任务运行日志是「每运行一文件」JSONL**——每次运行在 `logs/runs/<taskId>/` 写一个 `<startedMs>-<runId>.jsonl`（首行 `run-header` + N 条 `run-entry`；executor 流式逐批 `appendTaskRunEntries` 追加，单运行写入量逼近 8MB 时整批丢弃 + 一条 warn 留痕），结束 `finalizeTaskRunBatch` 回填批次头；旧布局 `logs/task-{id}.jsonl` 仅兼容读/裁剪/清空，**不要**回写。运行文件按「startedAt 天数（logRetentionDays）」在启动与写入时清扫，无条数护栏。
6. **调度防重复**——scheduler tick 命中到期任务时**先写 lastRunAt 再入队**（QuickJS 只在 await 交错，30s tick 窗口内重复入队会双跑）；interval 按槽位对齐（分钟/小时对齐 N 倍数、天按 1970 锚点），timed 在心跳窗口命中时:分且 lastRunAt 早于槽位起点才触发，once 成功后自动 `enabled=false`。
7. **执行器串行**——`drainQueue` 一次只跑一个任务，失败即停该任务后续子任务；`getCurrentRun()` 暴露进度（subtaskIndex/processed/total），子任务适配器通过 `reportProgress` 上报。
8. **文件 md5 缓存（hash-cache）**——`md5FileCached` 的 size/mtime 校验以磁盘实际 stat 为准（`md5MusicFileCached` → `statMusicFile`，宿主歌曲记录的 file_size/file_modified_at 在插件改文件后要等扫描才刷新），取不到 stat 才回退歌曲记录值；音量均衡会改写音频流（有损重编码、无损重写 PCM），文件 md5 必然改变，替换成功后会 `dropHashCache` 旧摘要并按新文件 stat 立即 `setHashCache` 新摘要（回滚恢复旧文件时把旧摘要迁回），失败刷新不影响归一化结果；新增任何原地改写音频内容的操作都必须同样处理，避免重复检查 / 音乐洗版沿用旧 hash。

### 4.20.1 P2 子任务实装约束（scrape / garbled / zh-convert）

| 子任务 | 实现 | 关键决策 |
| --- | --- | --- |
| `scrape` | `scrape-task.ts` + `scrape-sources.ts` | 6 源免凭据：网易老接口 / 酷狗 `songsearch.kugou.com/song_search_v2` / 酷我老接口（伪 JSON） / **咪咕 `c.musicapp.migu.cn`（`ua: Ios_migu` 免 Token）** / iTunes / MusicBrainz（字段限定 + 503 重试）；QQ 需 Cookie、Spotify 需 OAuth，**配置缺失时开关禁用、后端 PUT /api/sources 也会拒绝启用**（双重闸门） |
| `garbled` | `garbled.ts` 双重编码还原 | 只支持 UTF-8→Latin-1 误读还原（可逆）；GBK/Big5 需码表且宿主读盘后字节已不可逆，**不做**（日志说明）；手写 UTF-8 解码器因为 QuickJS 无 TextEncoder |
| `zh-convert` | `zh-convert.ts`（opencc-js） | cn↔tw 双向；文件名经 `songs.organize` 重命名 + 标签经 `songs.update`；字典内嵌 bundle 约 2.2MB 是**可接受的**（纯 JS 无 Node builtin） |

实装细节约束：
1. **两套 id 体系，别混用**——任务设置 `sources` 与设置页 `ScrapeSource.name` 存显示名（「网易云音乐」），`findSourceDef(name)` 按 **name** 查；storage / 路由（`/api/sources`、`/api/credentials`）里是 **id**（`netease`），用 `findSourceDefById(id)`。凭据键、`requires` 校验、连通性测试一律走 id。
2. **缺凭据不能启用**——三道闸：设置页开关 `disabled`（`missingFields(id).length > 0`）、`PUT /api/sources` 拒绝并返回 `blocked` 明细、`getSources()` 读盘时把缺凭据的已启用源强制降为停用。破坏任一层都会出现「已启用但永远被跳过」的假状态。
3. **连通性测试**——`POST /api/credentials/test` 用输入框草稿凭据（不落库）真实请求一次，默认关键词「周杰伦 晴天」；`bootstrap.sourceMeta` 由后端 `SCRAPE_SOURCE_DEFS` 推导 `requires`，前端不硬编码源清单，否则加源时两边必须同步改。
2. **fetch 必须带 `X-Fetch-Timeout-Ms` 头**（取自 `general.scrapeTimeout` 秒 × 1000，SDK 限制 ≤30s）——超时是宿主强制的，缺头不等于不限时。
3. **匹配评分**：`matchLevel`（0=全等 1=包含 2=不匹配）× matchMode 阈值（宽松≤2 / 标准≤1 / 严格=0）；标题不匹配直接淘汰。命中取总分最小者。
4. **写入走 `songs.update`**（title/artist/album/coverUrl）——年份/流派等宿主无 API 的字段**不写入**（前端 schema 里有也应保持跳过并在日志说明）；重命名走 `songs.organize`（复用 P1 的冲突/CUE 保护）。
5. **演练模式零写入**——`ctx.demo` 时只记录「将做什么」，`songs.update`/`songs.organize` 都不调用。
6. **每个文件之间 `await new Promise(r => setTimeout(r, 0))` 让出锁**——批处理不能同步循环（§4.20 总则）。
7. **provider 注册时机**——`syncProviders()` 在 onInit 与设置 PUT 后调用；宿主回调端点路径固定 `/lyric-search`、`/cover-search`，响应形状 `{lyric}` / `{cover_url}`，无结果返回 `{}`（不是 404）。
8. **检索源凭据**——存独立凭据键 `settings__credentials`（key=源 id，`getSourceCredentials/setSourceCredentials`），**凭据类数据（检索源凭据 + AcoustID key `settings__acoustid_key`）与用户配置（通用设置 `settings__general`、检索源 `settings__sources`、每源选项 `settings__source_options`、刮削任务定义 `tasks__definitions`，见 `PERSISTENT_KEYS`）必须存 `songloft.persistentStorage`**：普通 `songloft.storage` 随插件重装被清空（用户实测 AcoustID key 丢失、要求卸载重装后配置与刮削任务原样保留），persistentStorage 跨重装保留；读取走 `migratePersistent`（persistent 优先，无值时回读普通键一次性迁入并删旧键——重装已清空的场景无旧值可迁，只能重填），写后尽力删旧键，两座存储键名相同但属不同命名空间；`getTasksStrict` 传 strict=true 让两座存储读失败都抛错；测试 mock 需提供 `persistentStorage` 桥（`test-storage-guard.cjs`）。凭据不并入 general settings；路由 `GET/PUT /api/credentials` 白名单校验（`CREDENTIAL_FIELDS` 仅 qq.cookie / spotify.clientId+clientSecret），其余键一律丢弃；`ScrapeSourceDef.requires` 描述所需凭据字段，`runScrapeSubtask` 启动时按 `requires` 全缺即跳过并 warn「在设置页 → 网络检索源里配置」；部分缺失仍会尝试。QQ Cookie 格式 `qm_keyst=...; uin=...`（浏览器 DevTools 复制整段）；Spotify 走 Client Credentials（POST /api/token，Basic 头**手写 UTF-8→base64**，QuickJS 无 btoa/Buffer），token 内存缓存按 expires_in 过期。设置页凭据输入按 `SOURCE_CRED_FIELDS` 渲染（password 型），前端 800ms 防抖整体 PUT。
9. **免凭据源的实测坑**——酷狗 `mobilecdn.kugou.com` HTTPS 证书 altname 不匹配，必须用 `songsearch.kugou.com/song_search_v2`，且标题/歌手带 `<em>` 高亮需剥离；酷我 `search.kuwo.cn/r.s` 缺 `ft=music&client=kt&strategy=2012` 等参数会命中电台库，封面是相对路径需拼 `img1.kuwo.cn/wmvpic/`；咪咕免 Token 靠 `ua: Ios_migu` + `appid: ce` 等头，响应需 `data.code === '000000'` 判成功；QQ `musicu.fcg` 免 Cookie 命中率极低（风控 code 2001），**不要**再尝试去掉 Cookie 的免凭据方案；MusicBrainz 关键词写成 `recording:"曲名" AND artist:"歌手"` 避免命中同名专辑/艺人，服务端偶发 503 需退避重试一次。

### 4.21 前端 API 层（`frontend/src/lib/api.ts`）

**生产构建只有真实 API 一条路**，开发构建可按根目录 `.env` 切到 mock。

| 模式 | 判定 | 数据来源 |
| --- | --- | --- |
| `host` | **生产构建恒为此模式**；开发构建下未开 mock/local 也是它 | `apiGet/apiPost` 桥接（宿主 WebView 注入，自动鉴权） |
| `local` | 仅开发构建：`VITE_API_MODE=local` | fetch `VITE_API_BASE`（联调后端） |
| `mock` | 仅开发构建：`VITE_USE_MOCK=true` | `data/mock-data.ts`，不发请求 |

环境变量统一放**仓库根目录 `.env`**（`frontend/vite.config.ts` 的 `envDir` 指向仓库根），模板见 `.env.example`，`.env` 本身不入库。生产构建时 `import.meta.env.DEV` 为 `false`，mock 判定分支被 tree-shaking 剔除，产物里不存在 mock 出口。

约定：
1. 页面**不得**直接 import `mock-data.ts` 的假数据（`folderTree` / `tracks` / `initialTasks` / `taskRunLogs` / `activityLogs` / 版本号常量）；mock 只允许出现在 api.ts 的 `apiMode === 'mock'` 分支里。类型与设置项 schema 常量（`FolderNode` / `SUBTASK_CATALOG` / `GENERAL_SETTINGS` 等）不是假数据，正常引用。
2. 新增端点先在 api.ts 加封装 + 类型 + mock 分支，页面只调封装。
3. 数据拉取失败时展示错误空态 + toast，**不得**静默回落本地假数据；页面用 `apiMode === 'mock'` 判断是否需要发请求。
4. 设置页/日志页的远端状态是**覆盖式**（`setRemote(data)` 整体替换），本地编辑仍即时写 localStorage——两层存储并存，宿主模式以后端为准。
5. **字段映射收口在 api.ts**——后端 `ScheduleTask.lastRunAt` ↔ 前端 `lastRun` 展示文案（`describeLastRun`）、运行批次的 `trigger/demo` 元数据并入批次时间文案（`remoteRunToLocal`），页面层不感知后端原始形状。
6. 任务页启停走 `patchTask` 乐观更新（失败回滚 + toast）；运行日志弹窗与日志页 schedule 分区分别走 `fetchTaskRuns(taskId)` 与 `fetchTaskLogs()`（`/api/logs?type=task` 摊平行，含后端拼好的 taskName）。

---

## 5. 开发工作流

### 5.1 环境准备

```bash
npm install                      # 根依赖（plugin-builder / plugin-sdk）
cd frontend && npm install       # 前端依赖（或根目录 pnpm install）

cp .env.example .env             # 开发期环境变量（.env 不入库）
```

`.env` 只有两个开关：

| 变量 | 作用 |
| --- | --- |
| `VITE_USE_MOCK=true` | 开发期用 mock 数据，改界面不用起插件后端 |
| `VITE_API_MODE=local` + `VITE_API_BASE=...` | 开发期让 Vite dev server 直连插件后端联调 |

生产构建忽略这两项，始终走宿主注入的真实 API。

### 5.2 常用命令

| 目的 | 命令 | 位置 |
| --- | --- | --- |
| 前端热更新开发 | `npm run dev:frontend` | 仓库根（等价 `cd frontend && npm run dev`） |
| 仅构建前端 | `npm run build:frontend` | 仓库根 |
| 完整发布构建 | `npm run build` | 仓库根（清 `dist` → 前端构建 → `verify:dist` 前端产物断言 → `build:plugin`（JSC 编译）→ `verify:plugin-dist` 插件产物断言 → `validate`） |
| 插件清单校验 | `npm run validate` | 仓库根（`cd dist/_build && songloft-plugin validate`；**需先 `npm run build`**，已在 build 链末尾） |
| 本地插件联调 | `npm run dev` | 仓库根（watch + 上传到本地 Songloft） |
| 发布打版 | `pnpm release` | 仓库根（bumpp 递增三处版本 → 提交 → 打标签 → 推送） |
| **类型检查（改动后必跑）** | `npm run typecheck` | 仓库根（根 tsconfig + 前端 tsconfig） |
| **Lint（改动后必跑）** | `npm run lint` | 仓库根（`eslint src frontend/src`） |
| Lint 自动修复 | `npm run lint:fix` | 仓库根 |
| 格式化写入 | `npm run format` | 仓库根 |
| 格式化校验 | `npm run format:check` | 仓库根 |
| **提交前全量门禁** | `npm run verify` | 仓库根（format:check → lint → typecheck） |
| **回归测试（统一入口）** | `npm run test` | 仓库根（顺序跑全部 `scripts/test-*.cjs`，任一失败即失败） |
| 宿主桥接冒烟 | `node scripts/smoke-host.cjs` | 仓库根（读 `dist/_build/main.js`；JSC 启用时产物为字节码，脚本自动跳过） |
| jsc 执行位修复 | `pnpm install` 触发 postinstall | 仓库根（`scripts/fix-jsc-perms.cjs`，幂等） |
| 单页生产预览 | `cd frontend && npm run preview` | `frontend/` |

> 前端开发服务器端口默认 5173。lint / format / typecheck 只在仓库根执行，`frontend/` 内无对应脚本。
> `scripts/` 下是可执行的验证脚本，属于项目资产，会入库；改路由、请求解析、复制/移动/删除/CUE、响度替换或日志聚合后必须运行对应脚本（`npm run test` 一键全跑）。CI（`.github/workflows/ci.yml`）在 push main 与全部 PR 上执行 `verify` → `test` → `build` → 冒烟；`v*` 标签发布走 `release.yml`，同样跑这套门禁。
> **`.trae/` 不入库**（已在 `.gitignore`）：它只存放编辑器/代理的本地配置与技能定义。需要长期共享的项目知识写进本文件或 `docs/`，不要放进 `.trae/`。

### 5.3 提交前门禁（pre-commit 强制）

仓库启用了 git `core.hooksPath = .githooks`，**每次 `git commit` 都会自动运行 `npm run verify`**，任一步失败即中止提交。三道门禁依次为：

| 顺序 | 检查 | 命令 | 失败处理 |
| --- | --- | --- | --- |
| 1 | Prettier 格式 | `npm run format:check` | 跑 `npm run format` |
| 2 | ESLint | `npm run lint` | 跑 `npm run lint:fix`，剩余手改 |
| 3 | TypeScript | `npm run typecheck` | 修正类型，禁止 `any` / `@ts-ignore` |

- hook 文件为 [.githooks/pre-commit](file:///home/edwin/Code/songloft/songloft-plugin-library-organizer/.githooks/pre-commit)，`prepare` 脚本在 `pnpm install` 时自动配置 `core.hooksPath`。
- **禁止**用 `git commit --no-verify` 绕过（仅在用户明确要求时例外）。
- 新克隆仓库若未自动生效，手动执行 `git config core.hooksPath .githooks`。
- 想提前自检而不触发提交：`npm run verify`。

### 5.4 手工验证清单（按顺序执行）

1. `npm run verify` —— 必须零输出（覆盖格式、lint、类型三项）。
2. 打开 `http://localhost:5173`，确认改动页面渲染正常、无控制台 error。
3. 若涉及布局/响应式，在 **1440×900** 与 **<1024px** 两个宽度各看一次（顶部导航会折叠为汉堡菜单）。
4. 若涉及深浅色，两种主题各看一次（桌面端 header 分段控件 / 移动端下拉菜单）。
5. 若涉及 `SelectionToolbar` 的宽度逻辑，额外在窄窗口（约 700px 宽）验证 ⋯ 折叠与展开。
6. 若改动影响构建产物（`vite.config.ts`、`index.html`、依赖），追加 `npm run build`——全链含前端 mock 断言、插件产物断言与 `validate`，任一失败即失败。

> **AI 代理验证页面时不得抢占用户焦点。** 用户会在同一台机器上并行工作，弹出的可见浏览器窗口会打断其输入。
>
> - **不要修改全局配置**：`~/.trae-cn/plugins/trae-remote-official/chrome-devtools/0.1.0/.mcp.json` 保持默认（无参数），其他项目需要可见浏览器。**只在项目内生效的改动**优先。
> - **首选**：不启动任何浏览器，只做 `npm run verify` + 静态检查，渲染结果交由用户确认。
> - **需要 DOM 级验证时**：临时启动独立的无头实例，不触碰用户的 Chrome：
>   ```bash
>   npx -y chrome-devtools-mcp@latest --headless --isolated --userDataDir=/tmp/chrome-headless-profile
>   ```
>   用完即终止，不残留进程。
> - 禁止 `open` / `xdg-open` / 有界面 Chrome 验证页面，禁止连接用户已开的调试端口。
> - 无头验证手段：加载 `http://localhost:5173/#/<route>` → 读 `take_snapshot` 的 DOM → 检查控制台 error → 必要时 `take_screenshot`。能力上与有界面模式等价，只是没有可视窗口。

### 5.5 常见任务操作步骤

**新增业务组件**

1. 在 `frontend/src/components/` 建 kebab-case 文件，PascalCase 具名导出。
2. 类型从 `@/data/mock-data` 导入（`import type`）。
3. 样式只用令牌类；移动端优先写 `md:` / `lg:` 覆盖。

**新增页面**

1. `pages/<name>.tsx` 导出 `export function XxxPage()`。
2. `lib/router.ts` 扩展 `RouteKey` 联合类型与 `ROUTE_PATHS` 映射（漏一处 tsc 会报错）。
3. `app-shell.tsx` 的 `NAV_ITEMS` 追加 `{ key, label, hint, icon }`（桌面导航与移动下拉菜单自动共享同一份数据）。
4. `App.tsx` 的条件渲染补分支。
5. 页面根容器需 `h-full` 且自带滚动（`overflow-y-auto`）；不要自行加顶部留白，56px 由根容器 `pt-14` 统一处理。
6. 浏览器实测：直接访问 `#/<新路由>`（冷启动）、点击导航切换、刷新与后退各一次。

**新增批量操作**

1. `BatchActionKey`（`data/mock-data.ts`）加 key。
2. `ACTIONS`（`selection-toolbar.tsx`）加 `{ key, label, icon, hint }`（icon 取自 lucide-react）。
3. `disabledReason` 返回值加同名 key（可用写 `null`）。
4. `BATCH_ACTION_SETTINGS[key]` 补 `SettingField[]`（找不到对应子任务时手写；能复用的直接指向 `SUBTASK_SETTINGS[...]`）。
5. 文案为中文短语，`hint` 说明该操作做什么；字段 `hint` 说明该项怎么影响执行。

**新增 mock 数据字段**

1. 只改 `data/mock-data.ts` 的类型与数据，保持 `id` 唯一、`Track.folderId` 指向已存在的叶子 `FolderNode.id`。
2. 若字段参与统计（如 `size`、`garbled`），检查 `library-workbench.tsx` 与 `selection-toolbar.tsx` 中的派生逻辑。

**新增子任务设置项**

1. 只在 `SUBTASK_SETTINGS[type]` 追加 `SettingField`（`select` / `radio` / `text` / `directory` / `number` / `switch` / `multiselect` / `template` / `rules`），**不要**改 `SettingsFields`（`components/settings-fields.tsx`）。
2. `options` 只写显示文案；`key` 用 camelCase，与 `ScheduleTask.subtaskSettings` 里的字段名一致。需要为每个选项补一句说明时，加 `select` 专属的可选 `optionHints: Record<string, string>`（键为 option 原文），**不要**把选项改造成 `{ value, label }` 对象——持久化值、`MultiSelect` 标签展示、`initialTasks` 都按字符串比对，改结构会连带多处。
   - 说明文字必须经 `SelectItem` 的 `hint` 属性传入，由该基元渲染在 `SelectPrimitive.ItemText` **之外**：Radix 只把 `ItemText` 的内容回填到触发区，写进 `ItemText` 会让收起后也带上描述。这条对单选 Select 与多选下拉同样适用（多选标签只渲染 `option` 原文）。
3. 未配置时的默认值一律由 `SettingRow` 回退，数据里无需预填：`multiselect` 取 `field.defaultValue`（缺省全选）；`radio` / `select` 取 `field.defaultValue`（缺省 `options[0]`）；`template` 取 `field.defaultValue`（缺省空）；`rules` 取 `field.defaultValue`（缺省空数组）；`switch` / `number` 取 `field.defaultValue`（分别缺省 `false` / `min`）。
   - 「联网检索」`scrape` 的 `defaultValue` 是产品定过的：匹配模式 `标准模式`、数据源 `QQ音乐 / 网易云音乐 / Spotify`、修改范围 = 除 `歌词(LRC文件)` 外的全部字段（不默认写 LRC，避免覆盖用户本地歌词）。改这三项前先确认，不要顺手「补齐」。凡是 `multiselect` 想默认全选以外的东西，都必须显式写 `defaultValue`。
   - `select` 与 `multiselect` 都支持 `optionHints: Record<option, 副标题>`：`select` 在 `SelectItem` 的 `hint` 上渲染单行副标题；`multiselect` 在选项下方渲染 11px 灰色说明，且**只要有任一选项带 hint，整个下拉就切成单列**（双列塞不下副标题）、勾选框左移到文案上方对齐。「重复文件检查 → 比对方式」是首个用例。
4. 成组设置（如自动整理里的「音乐洗版」六项规则）给首个字段加 `group: '音乐洗版'`，后续同组字段也写同名 `group`；`SettingsFields` 在组切换处插一行 11px 小节标题，不要为此加描边盒子或折叠容器。`template` / `multiselect` / `radio` / `directory` 都会整行占满，不需要额外布局处理。
   - 若该组需要一个总开关控制整组显隐，把开关本身写成组内**第一个**字段、加 `kind: 'switch'` + `group`（同名）+ `groupToggle: true`，并显式 `defaultValue`（如「音乐洗版」取 `false`，默认不开启）。此时开关行自己承担分组标题职责（不再额外渲染 11px 小节标题），关闭时组内其余字段整块不渲染（不是禁用）。这套机制在 `SettingsFields` 内部按 `groupToggle` 判定，新增分组无需改组件。
5. 条件显隐用 `SettingField.showWhen = { key, is }`：被引用字段当前值等于 `is` 时本行才渲染（未配置时回落到该字段的 `defaultValue`），不满足时整行不渲染、也不参与分组总开关判断。用例：「替换文本 → 区分大小写」只在 `{ key: 'mode', is: '全文替换' }` 时出现。
6. 替换规则用 `kind: 'rules'` + `modeKey`（指向决定「全文 / 正则」的字段 key）。`RulesInput` 按 `modeKey` 的当前值切换占位文案，并在正则模式下对 `from` 做 `new RegExp()` 合法性校验、非法时标红并给错误提示；规则按行序依次执行。**不要**为规则行新增独立组件或把规则拍平成两个 `string[]`。
7. 补 `initialTasks` 中示例任务的对应值，保持与 schema 一致。
8. `npm run verify`，再在浏览器打开该子任务设置面板确认渲染。

**新增子任务类型**

1. `SubtaskType` 追加类型 → `SUBTASK_CATALOG` 插入一项并**放到依赖关系上合适的位置**（数组顺序即新建任务的默认顺序）→ `SUBTASK_STAGE` 按语义补环节（预处理 / 检索 / 整理）→ `SUBTASK_SETTINGS` 加同名分组 → `SUBTASK_ICONS` 加图标（见 §4.5 的依赖链说明）。
2. `Record<SubtaskType, ...>` 是穷尽映射，漏一处 tsc 直接报错，别用 `as` 绕过。
3. `TaskDialog` 按 `subtaskOrder` 渲染（`SUBTASK_CATALOG` 提供默认位次与图标），新类型会被 `normalizeSubtaskOrder()` 自动补到位次末尾、无需改渲染逻辑；排序能力是任务弹窗子任务列表的原生拖拽（手柄 + `reorderSubtaskOrder`）与列表页设置弹窗左列的上移/下移，**不要**引入 dnd-kit 等第三方拖拽库。

**新增执行周期类型**

1. 在 `data/mock-data.ts` 的 `ScheduleSpec` 联合类型追加一个分支（带专属字段）。
2. 在 `lib/schedule.ts` 补全 `describeSchedule`、`scheduleToCron`、`computeNextRuns`、`validateSchedule` 四处 `switch`——判别联合会强制你补全，缺一个就 tsc 报错。
3. 在 `components/schedule-editor.tsx` 的 `KINDS` 加一项、补右侧参数控件区块，并同步 `switchKind()` 的默认值。新参数须能在同一行内与类型下拉并列放下，**不要**为它单独开一整块区域。
4. 校验上限/枚举（如可选单位）放 `lib/schedule.ts` 的常量表，不要散落在组件里。
5. 浏览器实测：切换、预览、非法输入三条路径各走一次，并确认新类型的卡片高度与其余类型一致。

**更新字体子集（新增大量生僻字/新字符时）**

1. 收集项目实际用到的字符集（含 GB2312 全量表），导出为 UTF-8 文本文件。
2. 用 `fonttools` 对上游可变字体做子集化：
   ```bash
   pyftsubset NotoSansSC.ttf --text-file=chars.txt --flavor=woff2 \
     --layout-features='*' --desubroutinize --output-file=noto-sans-sc-var.woff2
   ```
3. 覆盖 `frontend/src/assets/fonts/` 下同名文件，确认 `@font-face` 的 `unicode-range` 仍覆盖目标码位。
4. `npm run build` 确认产物中字体以带哈希文件名生成，体积无明显膨胀。
5. 校验渲染：页面中文无豆腐块，拉丁字符仍为 Roboto 字形。

---

## 6. 代码提交规范

### 6.1 提交信息格式

Conventional Commits，**描述用中文**：

```
<type>(<scope>): <简述>

[可选正文]
```

- `type` 取值：`feat` `fix` `refactor` `style` `build` `chore` `docs` `perf` `test`
- `scope` 建议：`frontend`、`toolbar`、`layout`、`plugin`、`deps`、`release`
- 示例（与仓库历史风格一致）：`build: 配置 Vite 构建输出到 static 目录并调整相关设置`、`feat(toolbar): 溢出操作折叠进更多菜单`

### 6.2 提交粒度

- **每个任务完成（含验证通过）后必须立即提交**，不必等待用户提醒。
- 一次提交只做一件事；格式化/重排与逻辑改动分开。
- 提交前门禁由 git `pre-commit` hook 自动执行（`npm run verify`：Prettier → ESLint → tsc），**任一失败则提交被拒**。按 §5.3 处理失败项后重新提交。
- **不得**用 `--no-verify` 跳过 hook，也不得用 `git commit -a` 顺带提交未审阅的改动（会连带已暂存的其他任务内容）。
- **不得**提交：`dist/`、`static/` 构建产物（除 `.keep`）、`node_modules/`、日志文件；`.uploads/`（用户拖入的临时文件，未被 gitignore）同样不得入库。
- `plugin.json` 的 `version` / `download_url` / `entryHash` / `zipHash` 由 CI 与构建工具维护，**手工改动前先征询用户**。

### 6.3 发布流程

本地打版（bumpp）：

```bash
pnpm release          # 交互选择版本类型，等价 pnpm bumpp
pnpm release minor    # 直接指定类型或版本号
```

`bump.config.ts` 配置了三件事：`package.json` / `plugin.json` / `frontend/package.json` 三处版本同步递增、提交信息 `chore(release): v{version}`、标签 `v{version}`，随后自动 push 分支与标签。

`.github/workflows/release.yml` 只接受两类触发：`v*` 标签推送，以及 **`main` 分支上的 `workflow_dispatch` 手动补发**；普通分支无法进入发布流程。标签触发时还要求标签指向的提交是 `origin/main` 的祖先（防止分支打版），并校验标签名与 `plugin.json` 版本一致：

1. 读 `plugin.json` 版本，校验标签提交在 main 历史内、标签名与版本一致（任一不符直接失败）。
2. 写入 `updateUrl`（`main` 分支上的 `plugin.json`）与 `download_url`（本版本 Release 资产），使打进 zip 的清单自带更新信息。
3. `pnpm run verify` → `pnpm run test` → `pnpm run build`（含前端/插件产物断言与 `validate`）→ 冒烟（JSC 字节码构建时自动跳过）。
4. 创建/覆盖 GitHub Release，上传 `dist/<entryPath>.jsplugin.zip`。
5. 提交回写后的 `plugin.json`（`chore(release): 回写 v<version> 更新地址`），宿主据此检查更新。

push 到 `main` 与全部 PR 的日常门禁由 `.github/workflows/ci.yml` 执行（同一套 verify/test/build，标签不重复跑）。

`plugin.json` 的 `entryHash` / `zipHash` 由构建工具生成，**不要手填**。

---

## 7. 常见问题排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `tsc` 报 `Cannot find name 'HTTPRequest'` / `'HTTPResponse'` | 这两个类型在 SDK 的**模块作用域**，不是全局声明；`tsconfig.json` 的 `types` 与 triple-slash 均无效 | 单独写 `import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'`，见 §4.9 |
| `git commit` 无响应或报 `pre-commit: 运行 … 检查` 后中止 | `pre-commit` hook 的 `verify` 未通过 | 按提示跑 `npm run format` / `lint:fix` / 修类型；本地可先 `npm run verify` 自检 |
| `git commit` 未触发任何检查 | 新克隆仓库未配置 `core.hooksPath` | 执行 `git config core.hooksPath .githooks`（或 `pnpm install` 触发 `prepare`） |
| `tsc` 报 `'X' is declared but its value is never read` | `noUnusedLocals` 生效 | 删除未使用的 import/变量，不要加下划线前缀规避 |
| 报 `... is a type and must be imported using a type-only import` | `verbatimModuleSyntax` | 改为 `import type { X }` |
| `Cannot find module '@/...'` | 别名只在 `tsconfig.app.json` 与 `vite.config.ts` 中定义 | 确认导入路径以 `@/` 开头且文件存在；不要用 `../../` 穿越到别名外 |
| `npm run lint` 报 `set-state-in-effect` | 在 `useEffect` 内同步重置 state | 改为渲染期状态调整模式，见 §3.4.1；不要加 `eslint-disable` |
| `npm run lint` 报 import 顺序 warning | `import/order` 按组排序 | 跑 `npm run lint:fix` 自动修复 |
| `npm run lint` 报 `Only export components` | 同文件导出了非组件值 | 已有约定在根配置 `allowExportNames` 放行；新工具函数放 `lib/`，勿改规则 |
| 根目录执行 `npx eslint` 找不到 `@eslint/js` | 依赖装在了 `frontend/` 而非根 | 在仓库根 `pnpm add -D -w` 安装；配置与依赖都归属根目录 |
| 修改后页面无变化 | Vite HMR 失联或端口被占 | 查看控制台是否 `[vite] server connection lost`；重启 `npm run dev:frontend` |
| 构建后页面加载 401 | 产物资源引用缺少 `static/` 前缀，落到宿主需 JWT 的 API catch-all | 保持 `frontend/vite.config.ts` 的 `prefixStaticAssets` 钩子把 `./assets/` 改写为 `static/assets/`；勿直接改 `base`（非 `'./'`/`'/'` 的 base 会被 Vite 归一化成根绝对路径） |
| 插件加载失败 / 清单校验不通过 | `plugin.json` 哈希或 `entryPath` 与实际产物不符 | 先 `npm run build` 再 `npm run validate`（在 `dist/_build` 内校验，旧产物会报 "hash required"）；哈希由 `songloft-plugin build` 生成，勿手填 |
| 构建输出 `jsc not available, keeping main.js` | `@songloft/jsc` 平台二进制缺执行位（pnpm/npm 安装 mode 为 0644）或未安装 | `pnpm install` 重跑 postinstall（`scripts/fix-jsc-perms.cjs`）补执行位；`npm run build` 的 `verify:plugin-dist` 会显式报告 JSC 状态 |
| `npm run validate` 报 `entryHash and zipHash are required` | 在仓库根运行（旧习惯）或 `dist/_build` 不存在 | 脚本已改为 `cd dist/_build` 执行；先跑 `npm run build` 生成产物 |
| 前端请求接口 404 | `src/main.ts` 未实现对应路由，或前端封装路径与后端不一致 | 检查后端 `createRouter` 路由表与 `frontend/src/lib/api.ts` 封装是否成对；新增端点先加封装与类型 |
| 刮削任务刷新后丢失/异常 | `localStorage['media-library-tasks']` 内容非法 | `loadTasks()` 会回退 `initialTasks`；排查时清空该 key 即可复位 |
| 子任务顺序与保存前不一致 | 顺序由用户拖拽（任务弹窗）或上下移动（列表页设置弹窗）设定，`normalizeSubtaskOrder()` / `normalizeSubtasks()` 只去重且不重排；未启用项也占位次，因此「启用项变少但序号不连续跳位」是预期 | 清空 `localStorage['media-library-tasks']` 复位，或在任务弹窗里重新拖动排序后保存 |
| 旧任务周期显示为「每天 02:00」 | 旧版本只存 `cycle` / `cron` 字符串，无 `schedule` 字段 | `loadTasks()` 已补默认值；需要保留原周期时重建该任务 |
| 周期预览时间与预期差一天 | 间隔类按 cron 步进对齐（分钟取模、小时整点、天按 UTC 天序号），不是「从创建时刻起算」 | 属预期语义；如需「从创建时刻起算」需另加字段，不要改 `computeNextRuns` 的既有对齐 |
| 深色模式下局部颜色不跟随 | 使用了硬编码颜色而非令牌 | 替换为 `bg-surface-*` / `text-muted-foreground` / `border-outline-variant` 等 |
| 批量操作栏换行或撑满整行 | 误加了 `w-full` 或 `flex-wrap` | 保持 `w-fit max-w-full flex-nowrap`，折叠交给 `recalc()` |
| 多选下拉点一下就收起 | 用了 Radix `Select` / `DropdownMenuItem`，选中即关闭 | 保持 `DropdownMenu` + 原生 `<button>` + `preventDefault`/`stopPropagation`，见 §4.11 |
| 窄屏看不到菜单入口 | 汉堡菜单未渲染或被 header 遮挡 | 汉堡为 `lg:hidden`，位于 header 右侧；header 为 `h-14` 固定层，勿调整其层级低于内容 |
| 中文显示为豆腐块/方框 | 字符不在字体子集内（超出 GB2312） | 按 §5.5「更新字体子集」重新裁剪 `noto-sans-sc-var.woff2`，并确认 `unicode-range` 覆盖该码位 |
| 字体请求 404 或页面用系统字体 | `index.css` 中 `url('./assets/fonts/...')` 路径错误，或字体文件被删除 | 确认两文件存在于 `frontend/src/assets/fonts/`；路径是相对 `index.css` 的 |
| 首屏字体加载慢 | `noto-sans-sc-var.woff2` 约 2 MB 且无预加载 | 可加 `<link rel="preload" as="font" type="font/woff2" crossorigin>`；不要删 `unicode-range` 分工 |
| AI 验证页面时弹出浏览器窗口、抢走输入焦点 | chrome-devtools MCP 默认以有界面模式启动并激活标签页 | 全局 `.mcp.json` 保持默认；需要 DOM 级验证时临时起 `--headless --isolated` 独立实例，见 §5.4 |

---

## 8. 给 AI 代理的执行约束

**必须做**

- 改代码前先读目标文件；改动限定在任务范围内。
- 每次代码改动后执行 `npm run verify`（Prettier + ESLint + tsc），报告结果。
- **每个任务完成（改动已验证）后立即 `git commit`**，无需用户提醒；粒度与信息格式遵循 §6。`pre-commit` hook 会自动复跑 `verify`，不要绕过。
- UI 相关改动在浏览器中实测（至少桌面 + 窄屏各一次）；**浏览器自动化一律无头运行，不得抢占用户焦点**（见 §5.4 末尾说明）。
- 新增依赖前先确认现有依赖能否满足；能复用 `components/ui/` 基元就不要自造。
- lint / format / typecheck 配置与脚本只维护在仓库根；`frontend/package.json` 不承载这些脚本。
- 提交前用 `git status` 确认暂存区只含本次任务的改动。

**禁止做**

- 不要为「将来可能用到」新增抽象、配置项或封装层。
- 不要给未改动代码补注释、类型或格式化。
- 不要引入路由库、状态管理库或测试框架（本项目刻意精简，lint/format 已就位）。
- 不要在 `frontend/` 下新建 `eslint.config.*` / `.prettierrc*` / `.eslintignore`，避免配置分叉。
- 不要用 `eslint-disable` 注释压制规则来「修好」问题；应调整代码或（确有既有约定时）在根配置里显式放行。
- 不要手动编辑 `static/`、`dist/`、`node_modules/`。
- 不要用 `git commit --no-verify` 跳过提交前门禁。
- 不要删除或重写 `.githooks/` 下的 hook 文件。
- 不要执行 `git push` / `git reset --hard` / `git rebase` 等写操作，除非用户明确要求；`git commit` 属于任务收尾的必需动作，不受此限。
- 不要用 `any`、`@ts-ignore`、`@ts-expect-error` 绕过类型错误；应修正类型本身。
- 不要改 `plugin.json` 的权限列表或哈希字段（`permissions` 影响宿主授权）。
- 不要把非本次任务产生的遗留改动顺手提交，先询问用户。
- 不要用可见浏览器窗口（含 `open` / `xdg-open` / 有界面 Chrome）做页面验证，也不要连接用户已开的调试端口；见 §5.4。
