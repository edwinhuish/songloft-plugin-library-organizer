/// <reference types="vite/client" />

/**
 * 项目环境变量（统一放在仓库根目录的 `.env`，由 vite.config.ts 的 `envDir` 指定）。
 * 只有 `VITE_` 前缀的变量会注入前端产物。
 */
interface ImportMetaEnv {
  /** 开发期数据源开关：`true` 时全部数据取自 data/mock-data.ts，不发网络请求 */
  readonly VITE_USE_MOCK?: string
  /** 显式指定数据源模式；`mock` / `local` 仅开发构建生效，生产构建始终走宿主桥接 */
  readonly VITE_API_MODE?: 'host' | 'local' | 'mock'
  /** local 模式下的插件后端地址（如 http://127.0.0.1:8080/api/v1/jsplugin/library-organizer） */
  readonly VITE_API_BASE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
