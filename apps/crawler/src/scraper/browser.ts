import type { BrowserContext, Page, Response } from "playwright"
import { z } from "zod"
import {
  completion,
  DataError,
  type Profile,
  parseVideo,
  type Result,
  readHydration,
  type Username,
  type Video,
} from "./model"
import { navigateProfile } from "./navigation"
import { PaginationResponses } from "./pagination"
import { type VerificationHandler, waitForVerification } from "./verification"

export type Settings = {
  readonly timeoutMs: number
  readonly scrollDelayMs: number
  readonly maxScrolls: number
  readonly idleRounds: number
  readonly manual?: boolean
  readonly verify?: VerificationHandler
  /** Receives the cause when the account's note can only say the page was unreadable. */
  readonly onUnexpectedError?: (detail: string) => void
}

/** One log line. Query strings are dropped because request URLs can carry API keys. */
export const describeError = (error: Error): string =>
  `${error.name}: ${error.message.split("\n", 1)[0]}`.replace(/\?[^\s"')]+/g, "?…").slice(0, 300)

async function waitForHydration(
  page: Page,
  username: Username,
  manual: boolean,
  deadline: number,
  verify?: VerificationHandler,
): Promise<ReturnType<typeof readHydration>> {
  const until = manual || verify ? deadline : Math.min(deadline, Date.now() + 20000)
  const scripts = page.locator("script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE")
  while (Date.now() < until) {
    await waitForVerification(page, username, manual, until, verify)
    for (const text of await scripts.allTextContents()) {
      try {
        return readHydration(text, username)
      } catch (error) {
        if (error instanceof DataError && error.status !== "blocked") throw error
        if (
          !(
            error instanceof DataError ||
            error instanceof z.ZodError ||
            error instanceof SyntaxError
          )
        )
          throw error
      }
    }
    await page.waitForTimeout(Math.min(300, Math.max(1, until - Date.now())))
  }
  throw new DataError("主页数据缺失或加载超时。", "blocked")
}

export async function collectAccount(
  context: BrowserContext,
  username: Username,
  settings: Settings,
  origin = "https://www.tiktok.com",
): Promise<Result> {
  const collectedAt = new Date().toISOString()
  const page = await context.newPage()
  const videos = new Map<string, Video>()
  const pagination = new PaginationResponses()
  const pending: Promise<void>[] = []
  let profile: Profile | null = null
  let ended = false
  const unparsed = new Set<string>()
  let invalidWithoutId = 0
  let responseProblem = ""
  let verificationPendingUntil = 0
  let idle = 0
  const deadline = Date.now() + settings.timeoutMs
  let timedOut = false
  let phase = "navigation"
  const timeout = setTimeout(() => {
    timedOut = true
    pending.push(
      page.close().catch((error: unknown) => {
        if (error instanceof Error) {
          responseProblem = "关闭超时页面失败。"
          return
        }
        throw error
      }),
    )
  }, settings.timeoutMs)
  timeout.unref()
  const invalidCount = () => unparsed.size + invalidWithoutId
  const consume = (items: readonly unknown[]) => {
    for (const item of items) {
      const video = parseVideo(item, username, collectedAt)
      if (video) {
        videos.set(video.id, video)
        unparsed.delete(video.id)
      } else {
        const id = z.object({ id: z.string() }).safeParse(item)
        if (id.success) unparsed.add(id.data.id)
        else invalidWithoutId += 1
      }
    }
  }
  const observe = async (response: Response): Promise<void> => {
    const url = new URL(response.url())
    if (url.origin !== new URL(origin).origin || url.pathname !== "/api/post/item_list/") return
    if (settings.verify && response.headers()["bdturing-verify"])
      verificationPendingUntil = Math.min(deadline, Date.now() + 30000)
    await pagination.observe(response)
  }
  page.on("response", (response) => {
    pending.push(
      observe(response).catch((error: unknown) => {
        if (error instanceof Error) {
          responseProblem = "视频列表响应不可解析。"
          return
        }
        throw error
      }),
    )
  })
  const pump = async () => {
    await Promise.all(pending.splice(0))
    if (!profile) return
    for (const payload of pagination.take(profile.secUid)) {
      consume(payload.itemList)
      ended = !payload.hasMore
    }
  }
  try {
    const response = await navigateProfile(page, `${origin}/@${username}`, deadline)
    if (response?.status() === 404) throw new DataError("主页返回 HTTP 404。", "not_found")
    if (response && response.status() >= 400)
      throw new DataError(`主页返回 HTTP ${response.status()}。`, "blocked")
    phase = "profile"
    const parsed = await waitForHydration(
      page,
      username,
      settings.manual ?? false,
      deadline,
      settings.verify,
    )
    profile = parsed.profile
    if (profile.private) throw new DataError("账号为私密；仅保留可见账号统计。", "private")
    consume(parsed.items)
    phase = "videos"
    await pump()
    for (let round = 0; round < settings.maxScrolls && Date.now() < deadline; round += 1) {
      if (!pagination.problem && completion(profile, [...videos.values()], ended, invalidCount()))
        break
      const previous = videos.size
      const viewport = page.viewportSize() ?? { width: 1280, height: 900 }
      await page.mouse.move(Math.floor(viewport.width * 0.7), Math.floor(viewport.height * 0.7))
      const links = page.locator(`a[href*="/@${username}/video/"]`)
      if (await links.count())
        await links
          .last()
          .scrollIntoViewIfNeeded({ timeout: Math.min(5000, Math.max(1, deadline - Date.now())) })
      await page.mouse.wheel(0, 1600)
      await page.waitForTimeout(
        Math.min(settings.scrollDelayMs, Math.max(1, deadline - Date.now())),
      )
      await pump()
      await waitForVerification(page, username, settings.manual ?? false, deadline, settings.verify)
      idle = videos.size === previous ? idle + 1 : 0
      if (
        (idle >= settings.idleRounds && Date.now() >= verificationPendingUntil) ||
        (ended && !pagination.problem)
      )
        break
    }
    const rows = [...videos.values()]
    const complete = !pagination.problem && completion(profile, rows, ended, invalidCount())
    return {
      username,
      profile,
      videos: rows,
      collectedAt,
      status: complete ? "complete" : "partial",
      note: complete
        ? "已确认视频列表结束或数量匹配。"
        : `${pagination.problem || responseProblem || "未确认视频列表结束，可能需要登录或网络验证。"} 已读取 ${rows.length}/${profile.videoCount} 条；无法解析 ${invalidCount()} 条。`,
    }
  } catch (error) {
    if (
      timedOut ||
      (error instanceof Error && error.name === "TimeoutError" && phase === "profile")
    )
      return {
        username,
        profile,
        videos: [...videos.values()],
        status: profile ? "partial" : "blocked",
        note: "等待账号资料或全部视频超时；页面可能停在验证或登录步骤。",
        collectedAt,
      }
    if (error instanceof DataError)
      return {
        username,
        profile,
        videos: [...videos.values()],
        status: error.status,
        note: error.message,
        collectedAt,
      }
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return {
        username,
        profile,
        videos: [...videos.values()],
        status: "blocked",
        note: "主页数据缺失或结构改变。",
        collectedAt,
      }
    if (error instanceof Error) {
      settings.onUnexpectedError?.(describeError(error))
      const note = /ERR_|SSL|TLS|Timeout|timeout/.test(error.message)
        ? "网络、TLS 连接失败或页面加载超时。"
        : "浏览器无法读取主页。"
      return {
        username,
        profile,
        videos: [...videos.values()],
        status: profile ? "partial" : "error",
        note,
        collectedAt,
      }
    }
    throw error
  } finally {
    clearTimeout(timeout)
    if (!page.isClosed()) await page.close()
  }
}
