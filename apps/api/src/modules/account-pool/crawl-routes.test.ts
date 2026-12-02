import { describe, expect, it } from "bun:test"
import { createApp } from "../../app"
import { Permission, Role } from "../../lib/authorization"
import { PageKey } from "../../lib/pages"
import { createInMemoryAuditRepository } from "../audit/service"
import { createAuthService, createInMemoryAuthRepository } from "../auth/service"
import type { CrawlJob } from "./crawl-model"
import type { CrawlRepository } from "./crawl-repository"
import { PoolError } from "./pool-model"

const groupId = "11111111-1111-4111-8111-111111111111"
const otherGroup = "22222222-2222-4222-8222-222222222222"
const poolId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const root = `/api/groups/${groupId}/operations/account-pools/${poolId}/crawl`
const password = "crawl-route-fixture"
const job: CrawlJob = {
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  status: "queued",
  total: 1,
  note: "",
  createdAt: new Date("2026-11-28T00:00:00.000Z"),
  startedAt: null,
  finishedAt: null,
  counts: {
    pending: 1,
    complete: 0,
    partial: 0,
    private: 0,
    not_found: 0,
    banned: 0,
    blocked: 0,
    error: 0,
    skipped: 0,
  },
}

const setup = async (permission: "write" | "read" = "write", accounts = true) => {
  const authService = createAuthService(
    createInMemoryAuthRepository([
      {
        email: "crawl@example.test",
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        password,
        groupIds: [groupId],
        role: Role.Operator,
        permissions:
          permission === "write"
            ? [Permission.OperationsRead, Permission.OperationsWrite]
            : [Permission.OperationsRead],
        pages: [PageKey.AccountPool, PageKey.Accounts].map((key) => ({
          key,
          canDelete: false,
          canView: key !== PageKey.Accounts || accounts,
        })),
      },
    ]),
    async (submitted, stored) => submitted === stored,
  )
  const calls: string[] = []
  const repository: CrawlRepository = {
    start: async (_group, _actor, _pool, mode) => {
      calls.push(`start:${mode}`)
      if (mode === "incomplete") throw new PoolError("account_pool_crawl_nothing_to_do")
      return job
    },
    status: async () => ({ job, issues: [] }),
    cancel: async () => {
      calls.push("cancel")
      throw new PoolError("account_pool_crawl_not_active")
    },
    exportAccounts: async () => ({ name: '发布/池 "一"', rows: [] }),
    exportVideos: async () => ({
      name: '发布/池 "一"',
      batches: (async function* () {
        for (const id of ["1", "2"]) {
          if (id === "2" && videoExportFails) throw new Error("connection reset")
          yield [
            {
              username: `user${id}`,
              collectedAt: new Date("2026-11-28T00:00:00.000Z"),
              videos: [{ id, views: 1, title: "", publishedAt: null }],
            },
          ]
        }
      })(),
    }),
  }
  const app = createApp({
    auditRepository: createInMemoryAuditRepository(),
    authService,
    crawlRepository: repository,
  })
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "crawl@example.test", password }),
  })
  const headers = {
    Cookie: login.headers.get("set-cookie") ?? "",
    "Content-Type": "application/json",
  }
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers, body: JSON.stringify(body) })
  return { app, headers, post, calls }
}

let videoExportFails = false

describe("account pool crawl HTTP", () => {
  it("lets a reader see progress but not start or stop a crawl", async () => {
    const { app, headers, post, calls } = await setup("read")
    expect((await app.request(root, { headers })).status).toBe(200)
    expect((await post(root, { mode: "all" })).status).toBe(403)
    expect((await post(`${root}/cancel`, {})).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("requires the account page for every crawl route", async () => {
    const { app, headers, post, calls } = await setup("write", false)
    expect((await app.request(root, { headers })).status).toBe(403)
    expect((await app.request(`${root}/export?kind=accounts`, { headers })).status).toBe(403)
    expect((await post(root, { mode: "all" })).status).toBe(403)
    expect((await post(`${root}/cancel`, {})).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("rejects anonymous, foreign-group and malformed requests", async () => {
    const { app, headers, post } = await setup()
    expect((await app.request(root)).status).toBe(401)
    expect((await app.request(root.replace(groupId, otherGroup), { headers })).status).toBe(404)
    expect((await post(root, { mode: "everything" })).status).toBe(400)
    expect((await post(root.replace(poolId, "nope"), { mode: "all" })).status).toBe(400)
    expect((await app.request(`${root}/export?kind=secrets`, { headers })).status).toBe(400)
  })

  it("starts a crawl and maps repository conflicts", async () => {
    const { post } = await setup()
    const started = await post(root, { mode: "all" })
    expect(started.status).toBe(201)
    expect(await started.json()).toMatchObject({ id: job.id, status: "queued" })
    const empty = await post(root, { mode: "incomplete" })
    expect(empty.status).toBe(409)
    expect(await empty.json()).toEqual({ error: "account_pool_crawl_nothing_to_do" })
    expect((await post(`${root}/cancel`, {})).status).toBe(409)
  })

  it("downloads CSV under a safe file name", async () => {
    const { app, headers } = await setup()
    const response = await app.request(`${root}/export?kind=videos`, { headers })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="videos.csv"; filename*=UTF-8''${encodeURIComponent("发布_池 _一_-videos.csv")}`,
    )
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const lines = new TextDecoder().decode(bytes).trimEnd().split("\r\n")
    expect(lines).toHaveLength(3)
    expect(lines[2]).toStartWith('"user2","2"')
    const accounts = await app.request(`${root}/export?kind=accounts`, { headers })
    expect(await accounts.text()).toContain('"collected_video_count"')
  })

  it("ends a videos file that broke off with a line saying so", async () => {
    const { app, headers } = await setup()
    videoExportFails = true
    try {
      const response = await app.request(`${root}/export?kind=videos`, { headers })
      const lines = (await response.text()).trimEnd().split("\r\n")
      expect(lines).toHaveLength(3)
      expect(lines[1]).toStartWith('"user1","1"')
      expect(lines[2]).toBe('"导出中断：文件不完整，请重新导出。"')
    } finally {
      videoExportFails = false
    }
  })
})
