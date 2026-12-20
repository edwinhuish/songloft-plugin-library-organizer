/* ============================================================
   fs 桥超时护栏：所有可能落在 music://（用户音乐目录）的
   songloft.fs.* 调用必须经本模块发出（AGENTS §4.20）。

   为什么需要：宿主对每个插件只用 1 个 worker 串行处理消息
   （jsplugin scheduler workerSize=1，HandleMessage 返回后才取下一条），
   而 fs 桥（os.ReadDir 等）没有任何超时。音乐目录若在断开的网络盘 /
   掉线 NAS 上（SMB 挂起分钟级），一次 readdir 会把 worker 占住，
   页面上所有请求排队 5 分钟后统一 504「plugin call failed」，
   表现为目录树空白、统计恒「统计中」。

   原理：宿主 __go_bridge 是真异步（goroutine 执行、结果投递回事件
   循环），挂起的调用不会冻结 VM，所以本模块用 Promise.race 的超时
   定时器提前抛错：HTTP handler 尽快返回、worker 得以释放；被泄漏的
   底层 Promise 之后无论 settle 为何都会被 race 丢弃（race 已为两个
   Promise 都挂上处理器，无 unhandled rejection）。

   logger.ts 的调用落在插件数据目录（宿主本地盘，与 DB 同盘），无挂起
   风险，保持直调不包装。
   ============================================================ */

/** 单次 fs 桥调用的超时上限。本地盘远快于此值；网络盘健康时 readdir
 *  一层也在数秒内，15s 已足够宽裕。 */
export const FS_TIMEOUT_MS = 15_000

/** fs 桥调用超时：message 已含可行动提示，路由层无需再包装文案 */
export class FsTimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(
      `文件系统操作超时（${Math.round(timeoutMs / 1000)} 秒）：${label}。` +
        '音乐目录可能不可达（网络盘断开或 NAS 离线），请检查宿主音乐目录后重试',
    )
    this.name = 'FsTimeoutError'
  }
}

function withFsTimeout<T>(
  promise: Promise<T>,
  label: string,
  timeoutMs = FS_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FsTimeoutError(label, timeoutMs)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export function fsReadDir(path: string) {
  return withFsTimeout(songloft.fs.readdir(path), `读取目录 ${path}`)
}

export function fsReadFile(path: string, options?: { encoding?: 'utf8' | 'base64' }) {
  return withFsTimeout(songloft.fs.readFile(path, options), `读取文件 ${path}`)
}

export function fsWriteFile(
  path: string,
  data: string,
  options?: { encoding?: 'utf8' | 'base64' },
) {
  return withFsTimeout(songloft.fs.writeFile(path, data, options), `写入文件 ${path}`)
}

export function fsAppendFile(
  path: string,
  data: string,
  options?: { encoding?: 'utf8' | 'base64' },
) {
  return withFsTimeout(songloft.fs.appendFile(path, data, options), `追加文件 ${path}`)
}

export function fsUnlink(path: string) {
  return withFsTimeout(songloft.fs.unlink(path), `删除文件 ${path}`)
}

export function fsExists(path: string) {
  return withFsTimeout(songloft.fs.exists(path), `检查文件 ${path}`)
}

export function fsMkdir(path: string, options?: { recursive?: boolean }) {
  return withFsTimeout(songloft.fs.mkdir(path, options), `创建目录 ${path}`)
}

export function fsStat(path: string) {
  return withFsTimeout(songloft.fs.stat(path), `读取属性 ${path}`)
}

export function fsRename(oldPath: string, newPath: string) {
  return withFsTimeout(songloft.fs.rename(oldPath, newPath), `移动 ${oldPath} → ${newPath}`)
}
