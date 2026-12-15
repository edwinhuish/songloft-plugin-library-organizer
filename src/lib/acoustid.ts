/* ============================================================
   AcoustID 反查：宿主声纹指纹 → AcoustID → MusicBrainz → 歌名/歌手/专辑。
   宿主 lookupMetadata 只回传歌词与封面，歌名歌手要靠这里的公开指纹库补。

   两步请求都带 X-Fetch-Timeout-Ms（沙箱内无默认超时，见 AGENTS §4.20）：
   · api.acoustid.org  一次查询，返回该指纹的 AcoustID 与 MusicBrainz recording
   · musicbrainz.org  按 recording id 取标题与艺人名，限速 1 次/秒
   ============================================================ */

/** AcoustID 查询结果里我们只关心这些字段 */
type AcoustIdResult = {
  id: string
  score: number
  recordings?: { id: string; title?: string; artists?: { name: string }[] }[]
}

/** 反查到的歌曲元数据 */
export type AcoustIdMatch = {
  title: string
  artist: string
  album: string
  /** AcoustID 给出的匹配置信度（0-1） */
  score: number
  /** MusicBrainz recording id（便于日志排查） */
  recordingId?: string
}

const ACOUSTID_ENDPOINT = 'https://api.acoustid.org/v2/lookup'
const MUSICBRAINZ_ENDPOINT = 'https://musicbrainz.org/ws/2/recording/'

/** MusicBrainz 要求带可识别的 UA，否则会 403 */
const UA = 'songloft-library-organizer/1.0 (https://github.com/songloft)'

function timeoutHeaders(timeoutMs: number): Record<string, string> {
  // 沙箱内 fetch 不带超时头会被判为永久挂起，这里必须显式传
  return { 'X-Fetch-Timeout-Ms': String(timeoutMs) }
}

/** 指纹缺失或格式不对时 AcoustID 返回 error，这里统一收敛成 null */
export async function lookupAcoustId(
  fingerprint: string,
  durationSec: number,
  apiKey: string,
  timeoutMs = 15000,
): Promise<AcoustIdMatch | null> {
  const params = new URLSearchParams({
    client: apiKey,
    format: 'json',
    meta: 'recordings',
    duration: String(Math.round(durationSec)),
    fingerprint,
  })
  const res = await fetch(`${ACOUSTID_ENDPOINT}?${params.toString()}`, {
    headers: timeoutHeaders(timeoutMs),
  })
  if (!res.ok) return null
  const data = (await res.json()) as { status?: string; results?: AcoustIdResult[] }
  if (data.status !== 'ok' || !Array.isArray(data.results)) return null

  // results 已按 score 降序；取分数最高且带 MusicBrainz recording 的那条
  for (const result of data.results) {
    const recording = result.recordings?.[0]
    if (!recording?.title) continue
    const match: AcoustIdMatch = {
      title: recording.title,
      // AcoustID 的 artists 已是 join phrase 展开后的名字，多个艺人用 / 连接
      artist: (recording.artists ?? [])
        .map((a) => a.name)
        .filter(Boolean)
        .join(' / '),
      album: '',
      score: typeof result.score === 'number' ? result.score : 0,
      recordingId: recording.id,
    }
    // 补专辑名要走 MusicBrainz 二次请求（AcoustID 不返回 release 信息）
    try {
      const album = await fetchRecordingAlbum(recording.id, timeoutMs)
      if (album) match.album = album
    } catch {
      // 专辑补不上不影响主流程，歌名歌手已足够
    }
    return match
  }
  return null
}

/** MusicBrainz 限速 1 req/s：进程内串行排队，避免批量反查被 503 */
let mbQueue: Promise<unknown> = Promise.resolve()
let mbLastAt = 0

function scheduleMusicBrainz<T>(task: () => Promise<T>): Promise<T> {
  const run = mbQueue.then(async () => {
    const wait = 1100 - (Date.now() - mbLastAt)
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait))
    mbLastAt = Date.now()
    return task()
  })
  // 队列本身不因单次失败中断
  mbQueue = run.catch(() => undefined)
  return run
}

/** 从 MusicBrainz 取该 recording 的第一张 releases 标题作为专辑名 */
async function fetchRecordingAlbum(recordingId: string, timeoutMs: number): Promise<string> {
  return scheduleMusicBrainz(async () => {
    const res = await fetch(`${MUSICBRAINZ_ENDPOINT}${recordingId}?inc=releases&fmt=json`, {
      headers: { 'User-Agent': UA, ...timeoutHeaders(timeoutMs) },
    })
    if (!res.ok) return ''
    const data = (await res.json()) as { releases?: { title?: string }[] }
    return data.releases?.[0]?.title ?? ''
  })
}

/** AcoustID key 是否已配置（纯格式校验，真正的有效性在运行时可从日志看到） */
export function hasAcoustIdKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** 校验 AcoustID client key：只带 client + format 探一次。
 *  缺 duration/fingerprint 时服务端返回 HTTP 200 + error code 1（缺参数），
 *  说明 key 已被接受；key 无效则返回 error code 4。
 *  不能伪造指纹探测：指纹与 duration 不匹配时服务端直接回 HTTP 400，
 *  会导致测试误报（此前实测命中）。 */
export async function verifyAcoustIdKey(
  apiKey: string,
  timeoutMs = 15000,
): Promise<{ ok: boolean; message: string }> {
  const key = apiKey.trim()
  if (!key) return { ok: false, message: '未填写 API 密钥' }
  const params = new URLSearchParams({ client: key, format: 'json' })
  try {
    const res = await fetch(`${ACOUSTID_ENDPOINT}?${params.toString()}`, {
      headers: timeoutHeaders(timeoutMs),
    })
    if (res.status === 400) return { ok: false, message: 'API 密钥无效，请到 acoustid.org 核对' }
    if (!res.ok) return { ok: false, message: `AcoustID 返回 HTTP ${res.status}` }
    const data = (await res.json()) as {
      error?: { code?: number; message?: string }
    }
    if (data.error?.code === 4)
      return { ok: false, message: 'API 密钥无效，请到 acoustid.org 核对' }
    // code 1 = 缺参数，说明 key 已被服务端接受
    return { ok: true, message: 'API 密钥有效' }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
