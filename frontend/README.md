# 曲库整理 · Library Organizer

React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui + lucide 的曲库整理前端。Material Design 3 视觉风格，支持明亮 / 暗黑主题。

## 技术栈

| 项 | 版本 / 说明 |
| --- | --- |
| 构建 | Vite 7 |
| 框架 | React 19.3 + TypeScript 5.9（严格模式） |
| 样式 | Tailwind CSS v4（`@theme` + CSS 变量，无 config 文件） |
| 组件 | shadcn/ui 风格组件（Radix 原语 + cva），`components.json` 已配置，可直接 `npx shadcn add <comp>` |
| 图标 | lucide-react |
| 主题 | Material 3 设计令牌（primary / surface 分层 / 状态层 / elevation） |
| 提示 | sonner（toast） |

## 运行

```bash
npm install
npm run dev      # 开发，默认 http://localhost:5173
npm run build    # 类型检查 + 生产构建到 dist/
npm run preview  # 预览构建产物
```

## 页面

### 1. 曲库工作台 `/`（src/pages/library-workbench.tsx）

- 左侧文件夹树：支持多选，父级勾选会连带全部子文件夹；父级在部分选中时显示半选态。
- 右侧曲目列表：展示所选文件夹**及其所有子文件夹**的音乐（并集），可按曲名 / 歌手 / 专辑搜索。
- 勾选任意曲目后浮出底部控制栏，包含 12 个操作，均为纯图标 + tooltip：
  联网检索、整理文件、清理文件夹、格式转换、切割音轨、替换文本、同步曲库、重复文件检查、简繁转换、乱码修复、音量均衡、关闭。
- **禁用按钮同样有 tooltip**，内容会说明禁用原因，例如：
  - 切割音轨 → “需选中 .cue 分轨文件”
  - 重复文件检查 → “至少选择 2 首音乐才能比对”
  - 乱码修复 → “选中项未检测到乱码文件名”
  - 清理文件夹 → “所选文件夹内仍有音乐，没有可清理的空目录”

### 2. 刮削任务 `/tasks`（src/pages/scheduled-tasks.tsx）

- 列表字段：任务名称、启用状态（Switch，可即时启停）、执行目录、执行周期（周期名 + cron 表达式）、子任务、操作。
- 新建 / 编辑弹窗：任务名称、执行目录、执行周期（5 种周期模板，自动带出 cron），子任务按固定三环节分组，
  **预处理**（乱码修复、简繁转换、切割CUE音轨）→ **匹配**（联网检索、声纹识别）→
  **文件整理**（文件整理、复制文件），全部子任务按固定顺序一次列出，点亮即启用，不开放自定义排序。
- 支持立即执行、暂停、删除（二次确认），任务状态持久化在 localStorage（演示用）。

## 目录结构

```
src/
├── components/
│   ├── ui/                  # shadcn 风格基础组件（button/checkbox/switch/tooltip/dialog/select/dropdown-menu/input/label）
│   ├── layout/app-shell.tsx # 侧边导航 + 顶栏 + 移动端抽屉 + 主题切换
│   ├── folder-tree.tsx      # 文件夹树（多选）
│   ├── track-table.tsx      # 曲目列表
│   ├── selection-toolbar.tsx# 底部批量操作栏（图标 + tooltip）
│   └── task-dialog.tsx      # 刮削任务表单
├── pages/                   # 两个页面
├── data/mock-data.ts        # 演示数据（文件夹树、曲目、任务、子任务目录）
├── lib/
│   ├── library.ts           # 文件夹 / 曲目派生逻辑
│   ├── subtask-icons.ts     # 子任务图标映射
│   └── utils.ts             # cn()
├── App.tsx
└── index.css                # Material 3 设计令牌 + Tailwind v4 主题
```

## 说明

- 数据全部为前端 mock（`src/data/mock-data.ts`），接口接入时替换 `tracks` / `folderTree` 与任务 CRUD 即可。
- 批量操作为演示：点击后只弹出 toast 提示，未接后端任务队列。
- 主题跟随系统偏好，切换结果存入 localStorage（key: `media-library-theme`）。