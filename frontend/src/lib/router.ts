/* ------------------------------------------------------------
   极简 hash 路由：插件前端是静态产物（Vite base 为 './'），
   宿主内没有服务端 rewrite，只能用 hash 表达当前页面。
   这里只放纯函数，DOM 相关逻辑在 App.tsx 的 useHashRoute。
   ------------------------------------------------------------ */

/** 顶层路由键，与 NAV_ITEMS 一一对应 */
export type RouteKey = 'library' | 'tasks' | 'logs' | 'settings'

/** 路由键 → hash 中的路径部分 */
const ROUTE_PATHS: Record<RouteKey, string> = {
  library: '/library',
  tasks: '/tasks',
  logs: '/logs',
  settings: '/settings',
}

/** 空 hash 或未知路径时的落地页 */
export const DEFAULT_ROUTE: RouteKey = 'library'

/** 去掉开头的 `#` 与多余斜杠、结尾斜杠，得到可比较的路径 */
function normalize(hash: string): string {
  const path = hash.replace(/^#/, '').replace(/\/+$/, '')
  return path.startsWith('/') ? path : `/${path}`
}

/** 解析 location.hash；未知或空值回退默认路由 */
export function parseHash(hash: string): RouteKey {
  const path = normalize(hash)
  const hit = (Object.keys(ROUTE_PATHS) as RouteKey[]).find((key) => ROUTE_PATHS[key] === path)
  return hit ?? DEFAULT_ROUTE
}

/** 路由键 → 可直接赋给 location.hash 的字符串 */
export function toHash(route: RouteKey): string {
  return `#${ROUTE_PATHS[route]}`
}
