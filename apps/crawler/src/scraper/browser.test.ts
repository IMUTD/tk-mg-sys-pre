import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import { type Browser, type BrowserContext, chromium } from "playwright"
import { collectAccount, describeError, type Settings } from "./browser"
import { Username } from "./model"

// A local stand-in for TikTok, driven by a real Chromium.
const browserTest = existsSync(chromium.executablePath()) ? it : it.skip

const video = (id: number, author: string) => ({
  id: String(id),
  desc: `video ${id}`,
  createTime: 1_700_000_000 + id,
  author: { uniqueId: author },
  stats: { playCount: id * 10 },
})

const profilePage = (name: string, videoCount: number, privateAccount = false): string => {
  const data = {
    __DEFAULT_SCOPE__: {
      "webapp.user-detail": {
        userInfo: {
          user: { uniqueId: name, secUid: `sec-${name}`, privateAccount },
          stats: { followingCount: 5, followerCount: 120, videoCount },
        },
      },
    },
  }
  return `<!doctype html><meta charset="utf-8"><body style="height:6000px">
<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script>
<script>
  let cursor = 0, more = true, busy = false
  const load = async () => {
    if (!more || busy) return
    busy = true
    try {
      const response = await fetch("/api/post/item_list/?secUid=sec-${name}&cursor=" + cursor)
      const body = await response.json()
      more = body.hasMore
      cursor += 1
    } catch {}
    busy = false
  }
  load()
  addEventListener("wheel", load)
</script></body>`
}

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } })

let server: ReturnType<typeof Bun.serve>
let browser: Browser | undefined
let context: BrowserContext

beforeAll(async () => {
  if (!existsSync(chromium.executablePath())) return
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const url = new URL(request.url)
      if (url.pathname === "/api/post/item_list/") {
        const secUid = url.searchParams.get("secUid") ?? ""
        const cursor = Number(url.searchParams.get("cursor"))
        if (secUid === "sec-walled") return new Response("")
        const name = secUid.slice(4)
        return Response.json({
          statusCode: 0,
          hasMore: cursor < 2,
          itemList: [video(cursor * 2 + 1, name), video(cursor * 2 + 2, name)],
        })
      }
      if (url.pathname === "/@alice") return html(profilePage("alice", 6))
      if (url.pathname === "/@walled") return html(profilePage("walled", 6))
      if (url.pathname === "/@hidden") return html(profilePage("hidden", 4, true))
      if (url.pathname === "/@banned")
        return html(
          `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(
            {
              __DEFAULT_SCOPE__: {
                "webapp.user-detail": { statusCode: 10221, statusMsg: "", needFix: false },
              },
            },
          )}</script><body>Couldn't find this account</body>`,
        )
      if (url.pathname === "/@puzzle")
        return html("<body><p>Drag the slider to verify you are human</p></body>")
      return html("<body>gone</body>", 404)
    },
  })
  browser = await chromium.launch({ channel: "chromium", headless: true })
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
})

const settings: Settings = { timeoutMs: 20_000, scrollDelayMs: 150, maxScrolls: 30, idleRounds: 4 }
const collect = (name: string, overrides: Partial<Settings> = {}) =>
  collectAccount(
    context,
    Username.parse(name),
    { ...settings, ...overrides },
    `http://127.0.0.1:${server.port}`,
  )

describe("collectAccount", () => {
  browserTest(
    "scrolls through every page and reports complete",
    async () => {
      const result = await collect("alice")
      expect(result.status).toBe("complete")
      expect(result.profile).toMatchObject({ following: 5, followers: 120, videoCount: 6 })
      expect(result.videos.map((item) => item.views).sort((a, b) => a - b)).toEqual([
        10, 20, 30, 40, 50, 60,
      ])
    },
    60_000,
  )

  browserTest(
    "keeps profile counts and reports partial when the video list is walled off",
    async () => {
      const result = await collect("walled")
      expect(result.status).toBe("partial")
      expect(result.profile?.followers).toBe(120)
      expect(result.videos).toEqual([])
      expect(result.note).toContain("0/6")
    },
    60_000,
  )

  browserTest(
    "keeps visible counts for a private account",
    async () => {
      const result = await collect("hidden")
      expect(result.status).toBe("private")
      expect(result.profile?.followers).toBe(120)
    },
    60_000,
  )

  browserTest(
    "reports a missing account and a verification wall",
    async () => {
      expect((await collect("ghost")).status).toBe("not_found")
      const blocked = await collect("puzzle")
      expect(blocked.status).toBe("blocked")
      expect(blocked.profile).toBeNull()
    },
    60_000,
  )

  browserTest(
    "reports the underlying error behind an unreadable profile, without query strings",
    async () => {
      const seen: string[] = []
      // A tab that vanishes while being read is a failure the scraper has no wording for.
      context.once("page", (page) => page.once("domcontentloaded", () => void page.close()))
      const result = await collect("alice", {
        onUnexpectedError: (detail: string) => seen.push(detail),
      })
      expect(result).toMatchObject({ status: "error", note: "浏览器无法读取主页。" })
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain("closed")
      expect(seen[0]).not.toContain("\n")
    },
    60_000,
  )

  browserTest(
    "says plainly that an account is banned, without waiting for a page that never comes",
    async () => {
      const started = Date.now()
      const result = await collect("banned")
      expect(result).toMatchObject({ status: "banned", profile: null })
      expect(result.note).toContain("10221")
      expect(Date.now() - started).toBeLessThan(10_000)
    },
    60_000,
  )
})

describe("describeError", () => {
  it("keeps the first line and removes query strings that may hold keys", () => {
    const error = new Error(
      "request to https://api.example.test/solve?licenseKey=secret&x=1 failed\nCall log: noise",
    )
    error.name = "HttpError"
    expect(describeError(error)).toBe(
      "HttpError: request to https://api.example.test/solve?… failed",
    )
    expect(describeError(new Error("a".repeat(900))).length).toBeLessThanOrEqual(300)
  })
})
