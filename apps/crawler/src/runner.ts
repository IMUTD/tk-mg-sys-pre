import { setTimeout as sleep } from "node:timers/promises"
import { failureLabel } from "./failure"
import type { CrawlQueue } from "./queue"
import type { Result } from "./scraper/model"

export type Collector = {
  collect(username: string): Promise<Result>
  close(): Promise<void>
}
export type RunnerOptions = {
  readonly queue: CrawlQueue
  /** Called once per job. Browsers it opens, restarts included, share one paid-solver cap. */
  readonly startSession: () => () => Promise<Collector>
  /** Longest a browser may take to start, finish an account or close before it is dropped. */
  readonly accountTimeoutMs: number
  readonly intervalMs: number
  readonly heartbeatMs: number
  readonly signal: AbortSignal
  readonly log: (message: string) => void
}

const CLOSE_TIMEOUT_MS = 10_000
const NO_BROWSER = "无法启动浏览器：请在采集进程所在机器安装 Chromium，并检查代理配置。"

const failed = (username: string): Result => ({
  username: username as Result["username"],
  profile: null,
  videos: [],
  status: "error",
  note: "浏览器异常，未能读取该账号。",
  collectedAt: new Date().toISOString(),
})

const pause = async (ms: number, signal: AbortSignal): Promise<void> => {
  await sleep(ms, undefined, { signal }).catch((error: unknown) => {
    if (!signal.aborted) throw error
  })
}

/** A hung browser would otherwise keep its job alive by heartbeat and block every later one. */
const within = async <T>(operation: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("浏览器无响应")), ms)
  })
  try {
    return await Promise.race([operation, expired])
  } finally {
    clearTimeout(timer)
  }
}

/** Runs the oldest waiting job to its end. Returns false when there was none. */
export const runNextJob = async (options: RunnerOptions): Promise<boolean> => {
  const { queue, signal, log } = options
  const job = await queue.claim()
  if (job === null) return false
  const heartbeat = setInterval(() => {
    void queue.heartbeat(job.id).catch(() => log("心跳写入失败。"))
  }, options.heartbeatMs)

  const { accountTimeoutMs } = options
  const openBrowser = options.startSession()
  let collector: Collector | undefined
  const close = async (): Promise<void> => {
    const current = collector
    collector = undefined
    if (current === undefined) return
    await within(current.close(), Math.min(accountTimeoutMs, CLOSE_TIMEOUT_MS)).catch(() =>
      log("关闭浏览器失败。"),
    )
  }
  const open = async (): Promise<Collector | undefined> => {
    const opening = openBrowser()
    try {
      collector = await within(opening, accountTimeoutMs)
    } catch (error) {
      log(`启动浏览器失败：${error instanceof Error ? error.message.split("\n")[0] : "未知错误"}`)
      // A browser that turns up after we stopped waiting must not stay running.
      void opening.then((late) => late.close()).catch(() => {})
    }
    return collector
  }
  // A deadlock or a dropped connection is worth one more try before the result is lost.
  const saveOnce = async (
    target: typeof job,
    item: Parameters<CrawlQueue["save"]>[1],
    result: Result,
  ): Promise<boolean> => {
    try {
      await queue.save(target, item, result)
      return true
    } catch (error) {
      log(`${item.username}: 结果保存失败（${failureLabel(error)}）。`)
      return false
    }
  }
  // Closing the browser is what cuts an account short on shutdown.
  const onAbort = () => void close()
  signal.addEventListener("abort", onAbort, { once: true })
  try {
    if ((await open()) === undefined) {
      await queue.fail(job.id, NO_BROWSER)
      return true
    }
    let item = await queue.nextItem(job.id)
    while (item !== null && !signal.aborted) {
      await queue.begin(job.id, item)
      let result: Result | undefined
      for (let attempt = 1; attempt <= 2 && result === undefined && !signal.aborted; attempt++) {
        const current = collector ?? (await open())
        if (current === undefined) {
          await queue.fail(job.id, NO_BROWSER)
          return true
        }
        try {
          result = await within(current.collect(item.username), accountTimeoutMs)
        } catch {
          log(`${item.username}: 浏览器异常（第 ${attempt} 次）。`)
          await close()
        }
      }
      // A result cut off by shutdown says nothing about the account.
      if (signal.aborted) break
      result ??= failed(item.username)
      if (await saveOnce(job, item, result)) {
        log(`${item.username}: ${result.status}，视频 ${result.videos.length} 条。`)
      } else if (!(await saveOnce(job, item, result))) {
        // A second failure means the data itself is refused. If the database is down,
        // this throws as well and the job is taken over again later.
        await queue.abandon(job.id, item, "采集结果无法保存。")
      }
      if ((await queue.nextItem(job.id)) === null) break
      await pause(options.intervalMs, signal)
      item = await queue.nextItem(job.id)
    }
    if (signal.aborted) await queue.release(job.id)
    else await queue.complete(job.id)
    return true
  } finally {
    clearInterval(heartbeat)
    signal.removeEventListener("abort", onAbort)
    await close()
  }
}
