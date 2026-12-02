import { setTimeout as sleep } from "node:timers/promises"
import postgres from "postgres"
import { z } from "zod"
import { chromiumCollectorsForJob } from "./collector"
import { parseCrawlerConfig } from "./config"
import { failureLabel } from "./failure"
import { createPostgresCrawlQueue } from "./queue"
import { runNextJob } from "./runner"
import { ApiKey, SadCaptcha } from "./scraper/sadcaptcha"

const IDLE_POLL_MS = 5000
const HEARTBEAT_MS = 15_000
// On top of the scraper's own per-account limit, which only closes the page.
const WATCHDOG_GRACE_MS = 60_000
const log = (message: string): void => console.log(`${new Date().toISOString()} ${message}`)

const checkCaptcha = async (): Promise<void> => {
  const key = ApiKey.parse(Bun.env["SADCAPTCHA_API_KEY"])
  const credits = await new SadCaptcha(key, 1).credits(AbortSignal.timeout(20_000))
  console.log(`SadCaptcha Key 有效，剩余识别额度：${credits}。`)
}

const run = async (): Promise<void> => {
  if (Bun.argv.includes("--captcha-check")) return checkCaptcha()
  const config = parseCrawlerConfig(Bun.env)
  const client = postgres(config.databaseUrl, { max: 3, connect_timeout: 5 })
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  const queue = createPostgresCrawlQueue(client, crypto.randomUUID())
  log(
    `采集进程已启动：${config.headed ? "显示浏览器" : "无界面"}，代理${config.proxy === null ? "未设置" : "已设置"}，验证码服务${config.captcha === null ? "关闭" : `开启（每个任务最多 ${config.captcha.maxCalls} 次）`}。`,
  )
  while (!controller.signal.aborted) {
    let worked = false
    try {
      worked = await runNextJob({
        queue,
        startSession: () => chromiumCollectorsForJob(config),
        accountTimeoutMs: config.settings.timeoutMs + WATCHDOG_GRACE_MS,
        intervalMs: config.intervalMs,
        heartbeatMs: HEARTBEAT_MS,
        signal: controller.signal,
        log,
      })
    } catch (error) {
      // Never log connection strings or SQL errors that may carry them.
      log(`任务处理失败：${failureLabel(error)}`)
    }
    if (!worked) await sleep(IDLE_POLL_MS, undefined, { signal: controller.signal }).catch(() => {})
  }
  await client.end({ timeout: 10 })
  log("采集进程已停止。")
}

if (import.meta.main) {
  await run().catch((error: unknown) => {
    if (error instanceof z.ZodError)
      console.error(
        `配置错误，请检查环境变量：${error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
      )
    else console.error(error instanceof Error ? error.message : "采集进程启动失败")
    process.exitCode = 1
  })
}
