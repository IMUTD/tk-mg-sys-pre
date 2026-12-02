import { describe, expect, it } from "bun:test"
import {
  crawlAccountsCsv,
  crawlVideosCsvHeader,
  crawlVideosCsvRows,
  tiktokUsername,
  withCrawlData,
} from "./crawl-model"
import type { PoolSourceAccount } from "./pool-model"

const resolve = (identifier: string, name = "", app: string | null = "tiktok") =>
  tiktokUsername({ app, identifier, name })

describe("tiktokUsername", () => {
  it("accepts a username, an @ prefix, a profile link, and an unset app", () => {
    expect(resolve("alice.b_1")).toEqual({ ok: true, username: "alice.b_1" })
    expect(resolve("  @alice ")).toEqual({ ok: true, username: "alice" })
    expect(resolve("https://www.tiktok.com/@alice/?lang=en")).toEqual({
      ok: true,
      username: "alice",
    })
    expect(resolve("alice", "", null)).toEqual({ ok: true, username: "alice" })
  })

  it("falls back to the account name when the identifier is empty", () => {
    expect(resolve("", "bob")).toEqual({ ok: true, username: "bob" })
  })

  it("does not send a value that looks like a phone number to TikTok", () => {
    for (const value of ["13800138000", "8613800138000"]) {
      expect(resolve(value)).toMatchObject({
        ok: false,
        reason: "账号字段像手机号，没有当作 TikTok 用户名。",
      })
    }
    expect(resolve("user13800138000")).toMatchObject({ ok: true })
    expect(resolve("123456")).toMatchObject({ ok: true })
  })

  it("skips other apps and values that cannot be a TikTok username", () => {
    expect(resolve("alice", "", "youtube")).toEqual({
      ok: false,
      username: "alice",
      reason: "不是 TikTok 账号。",
    })
    for (const value of ["someone@example.com", "has space", "中文名", "a".repeat(25), ""]) {
      expect(resolve(value)).toMatchObject({ ok: false, reason: "账号字段不是 TikTok 用户名。" })
    }
    expect(resolve("https://evil.example/@alice")).toMatchObject({ ok: false })
  })
})

const account: PoolSourceAccount = {
  id: "a",
  deviceId: null,
  deviceSeq: null,
  follower: 1,
  following: 2,
  heart: 0,
  online: false,
  playBeforeYesterday: 7,
  playToday: 11,
  playTotal: 1000,
  playYesterday: 9,
  proxyRemark: "",
  region: "",
  remark: "",
  status: "0",
  statisticsState: "unavailable",
  tag: "",
  tagBucket: [],
  transferred: false,
  uid: "",
  updateTime: "2026-11-28T00:00:00.000Z",
  username: "alice",
  videoPlays: [11, 9, 7],
}
const summary = {
  follower: 500,
  following: 40,
  videoCount: 4,
  collectedAt: new Date("2026-11-28T01:00:00.000Z"),
  collectedVideos: 4,
  playTotal: 100,
  newestPlays: [40, 30, 20],
}

describe("withCrawlData", () => {
  it("leaves an account that was never crawled untouched", () => {
    expect(withCrawlData(account, undefined, undefined)).toBe(account)
  })

  it("shows captured counts, total views and the newest videos, and no daily figures", () => {
    const merged = withCrawlData(account, { status: "complete", note: "ok" }, summary)
    expect(merged).toMatchObject({
      follower: 500,
      following: 40,
      playTotal: 100,
      videoPlays: [40, 30, 20],
      playToday: 0,
      playYesterday: 0,
      playBeforeYesterday: 0,
      statisticsState: "stored",
      crawl: {
        status: "complete",
        hasData: true,
        playsKnown: true,
        videoCount: 4,
        collectedVideos: 4,
        collectedAt: "2026-11-28T01:00:00.000Z",
      },
    })
  })

  it("marks plays unknown, not zero, when no video could be read", () => {
    const merged = withCrawlData(
      account,
      { status: "blocked", note: "x" },
      { ...summary, collectedVideos: 0, playTotal: 0, newestPlays: [] },
    )
    expect(merged).toMatchObject({ follower: 500, playTotal: 0, videoPlays: [] })
    expect(merged.crawl).toMatchObject({ status: "blocked", hasData: true, playsKnown: false })
  })

  it("treats an account with no videos as a known zero", () => {
    const merged = withCrawlData(
      account,
      { status: "complete", note: "" },
      { ...summary, videoCount: 0, collectedVideos: 0, playTotal: 0, newestPlays: [] },
    )
    expect(merged.crawl?.playsKnown).toBe(true)
  })

  it("keeps stored values when the latest attempt captured nothing", () => {
    const merged = withCrawlData(account, { status: "not_found", note: "gone" }, undefined)
    expect(merged).toMatchObject({ follower: 1, playTotal: 1000, playToday: 11 })
    expect(merged.crawl).toMatchObject({ status: "not_found", note: "gone", hasData: false })
  })
})

describe("crawl CSV export", () => {
  const row = {
    username: "alice",
    status: "partial" as const,
    note: '=cmd() "quoted"',
    data: summary,
    attemptedAt: new Date("2026-11-28T02:00:00.000Z"),
  }

  it("uses the script's account columns, a BOM, CRLF and a formula guard", () => {
    const text = crawlAccountsCsv([row])
    expect(text.startsWith("\uFEFF")).toBe(true)
    expect(text.slice(1).split("\r\n")[0]).toBe(
      '"username","profile_url","following_count","follower_count","reported_video_count","collected_video_count","status","note","collected_at"',
    )
    expect(text).toContain(
      '"alice","https://www.tiktok.com/@alice","40","500","4","4","partial","\'=cmd() ""quoted""","2026-11-28T01:00:00.000Z"',
    )
  })

  it("leaves counts blank when nothing was captured", () => {
    expect(crawlAccountsCsv([{ ...row, note: "", data: undefined }])).toContain(
      '"alice","https://www.tiktok.com/@alice","","","","","partial","","2026-11-28T02:00:00.000Z"',
    )
  })

  it("writes the video file as a header followed by independent chunks", () => {
    expect(crawlVideosCsvHeader()).toBe(
      '\uFEFF"username","video_id","video_url","view_count","published_at","title","collected_at"\r\n',
    )
    const chunk = crawlVideosCsvRows([
      {
        username: "alice",
        collectedAt: new Date("2026-11-28T01:00:00.000Z"),
        videos: [
          { id: "1", views: 10, title: "+x", publishedAt: "2026-01-01T00:00:00.000Z" },
          {
            id: "2",
            views: 20,
            title: "",
            publishedAt: null,
            collectedAt: "2026-11-20T00:00:00.000Z",
          },
        ],
      },
    ])
    expect(chunk).toBe(
      '"alice","1","https://www.tiktok.com/@alice/video/1","10","2026-01-01T00:00:00.000Z","\'+x","2026-11-28T01:00:00.000Z"\r\n' +
        '"alice","2","https://www.tiktok.com/@alice/video/2","20","","","2026-11-20T00:00:00.000Z"\r\n',
    )
    // An account without videos adds nothing, not even a blank line.
    expect(crawlVideosCsvRows([{ username: "b", collectedAt: new Date(), videos: [] }])).toBe("")
  })
})
