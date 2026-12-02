import { z } from "zod"
import type { PoolSourceAccount } from "./pool-model"

export const CrawlStartSchema = z.object({ mode: z.enum(["all", "incomplete"]) })
export type CrawlMode = z.infer<typeof CrawlStartSchema>["mode"]
export const CrawlExportKindSchema = z.enum(["accounts", "videos"])

export type CrawlOutcome =
  | "complete"
  | "partial"
  | "private"
  | "not_found"
  | "banned"
  | "blocked"
  | "error"
  | "skipped"
export type CrawlItemStatus = CrawlOutcome | "pending"
export type CrawlJobStatus = "queued" | "running" | "done" | "cancelled" | "failed"

export type CrawlJob = {
  readonly id: string
  readonly status: CrawlJobStatus
  readonly total: number
  readonly note: string
  readonly createdAt: Date
  readonly startedAt: Date | null
  readonly finishedAt: Date | null
  readonly counts: Readonly<Record<CrawlItemStatus, number>>
}
export type CrawlIssue = {
  readonly accountId: string
  readonly username: string
  readonly status: CrawlOutcome
  readonly note: string
}
export type CrawlVideo = {
  readonly id: string
  readonly views: number
  readonly title: string
  readonly publishedAt: string | null
  /** Set when this video was read at a different time than the account counts. */
  readonly collectedAt?: string
}
/** What pool pages and the account export need. The crawler derives it when saving. */
export type CrawlSummary = {
  readonly follower: number
  readonly following: number
  readonly videoCount: number
  readonly collectedAt: Date
  readonly collectedVideos: number
  readonly playTotal: number
  readonly newestPlays: readonly number[]
}
export type CrawlAttempt = { readonly status: CrawlOutcome; readonly note: string }
export type CrawlExportRow = {
  readonly username: string
  readonly status: CrawlItemStatus
  readonly note: string
  readonly data: CrawlSummary | undefined
  readonly attemptedAt: Date | null
}
export type CrawlVideoRow = {
  readonly username: string
  /** When the account counts were read; a video read at another time carries its own. */
  readonly collectedAt: Date
  readonly videos: readonly CrawlVideo[]
}

const UsernamePattern = /^[A-Za-z0-9._]{1,24}$/
// Accounts that log in by phone keep the number here; it must not be sent to TikTok.
const PhoneLike = /^\d{7,}$/
const fromProfileLink = (value: string): string => {
  if (!URL.canParse(value)) return ""
  const url = new URL(value)
  if (url.hostname !== "www.tiktok.com" && url.hostname !== "tiktok.com") return ""
  return /^\/@([^/]+)\/?$/.exec(url.pathname)?.[1] ?? ""
}

export type ResolvedUsername =
  | { readonly ok: true; readonly username: string }
  | { readonly ok: false; readonly username: string; readonly reason: string }

export const tiktokUsername = (account: {
  readonly app: string | null
  readonly identifier: string
  readonly name: string
}): ResolvedUsername => {
  const raw = account.identifier.trim() || account.name.trim()
  const value = raw.startsWith("https://") ? fromProfileLink(raw) : raw.replace(/^@/, "")
  const username = value || raw
  if (account.app !== null && account.app !== "tiktok")
    return { ok: false, username, reason: "不是 TikTok 账号。" }
  if (!UsernamePattern.test(value))
    return { ok: false, username, reason: "账号字段不是 TikTok 用户名。" }
  if (PhoneLike.test(value))
    return { ok: false, username, reason: "账号字段像手机号，没有当作 TikTok 用户名。" }
  return { ok: true, username: value }
}

export const withCrawlData = (
  account: PoolSourceAccount,
  attempt: CrawlAttempt | undefined,
  data: CrawlSummary | undefined,
): PoolSourceAccount => {
  if (data === undefined) {
    if (attempt === undefined) return account
    return {
      ...account,
      crawl: {
        status: attempt.status,
        note: attempt.note,
        hasData: false,
        playsKnown: false,
        videoCount: null,
        collectedVideos: 0,
        collectedAt: null,
      },
    }
  }
  return {
    ...account,
    follower: data.follower,
    following: data.following,
    playTotal: data.playTotal,
    videoPlays: data.newestPlays,
    // The scraper has no per-day figures; older stored ones must not sit next to fresh data.
    playToday: 0,
    playYesterday: 0,
    playBeforeYesterday: 0,
    statisticsState: "stored",
    crawl: {
      status: attempt?.status ?? "partial",
      note: attempt?.note ?? "",
      hasData: true,
      playsKnown: data.collectedVideos > 0 || data.videoCount === 0,
      videoCount: data.videoCount,
      collectedVideos: data.collectedVideos,
      collectedAt: data.collectedAt.toISOString(),
    },
  }
}

// Same quoting and spreadsheet-formula guard as the original collection script.
const csvLines = (rows: readonly (readonly unknown[])[]): string =>
  rows
    .map(
      (row) =>
        `${row
          .map((value) => {
            const text = value === null || value === undefined ? "" : String(value)
            const safe = /^\s*[=+@-]|^[\t\r\n]/.test(text) ? `'${text}` : text
            return `"${safe.replaceAll('"', '""')}"`
          })
          .join(",")}\r\n`,
    )
    .join("")

const BYTE_ORDER_MARK = "\uFEFF"
const profileUrl = (username: string): string => `https://www.tiktok.com/@${username}`

export const crawlAccountsCsv = (rows: readonly CrawlExportRow[]): string =>
  BYTE_ORDER_MARK +
  csvLines([
    [
      "username",
      "profile_url",
      "following_count",
      "follower_count",
      "reported_video_count",
      "collected_video_count",
      "status",
      "note",
      "collected_at",
    ],
    ...rows.map((row) => [
      row.username,
      profileUrl(row.username),
      row.data?.following,
      row.data?.follower,
      row.data?.videoCount,
      row.data?.collectedVideos,
      row.status,
      row.note,
      (row.data?.collectedAt ?? row.attemptedAt)?.toISOString(),
    ]),
  ])

// The video file can be very large, so it is written as a header and then one chunk per batch.
export const crawlVideosCsvHeader = (): string =>
  BYTE_ORDER_MARK +
  csvLines([
    ["username", "video_id", "video_url", "view_count", "published_at", "title", "collected_at"],
  ])

/** The web client checks for this line and refuses to save a file that ends with it. */
export const CRAWL_EXPORT_INTERRUPTED = "导出中断：文件不完整，请重新导出。"
export const crawlExportInterruptedLine = (): string => csvLines([[CRAWL_EXPORT_INTERRUPTED]])

export const crawlVideosCsvRows = (rows: readonly CrawlVideoRow[]): string =>
  csvLines(
    rows.flatMap((row) =>
      row.videos.map((video) => [
        row.username,
        video.id,
        `${profileUrl(row.username)}/video/${video.id}`,
        video.views,
        video.publishedAt,
        video.title,
        video.collectedAt ?? row.collectedAt.toISOString(),
      ]),
    ),
  )
