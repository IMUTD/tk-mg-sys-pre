import { HTTPError } from "ky"
import { afterEach, describe, expect, it, vi } from "vitest"
import { poolTestDetails, poolTestFilter, poolTestGroup } from "../../test/account-pool-fixtures"
import { createAccountPoolsApi, poolRequestError } from "./api"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("account-pool API", () => {
  it("uses group-scoped endpoints, credentials and decoded dates for saved pools", async () => {
    const details = poolTestDetails()
    let payload: unknown
    const fetch = vi.fn(async (request: Request) => {
      payload = await request.clone().json()
      return Response.json(details, { status: 201 })
    })
    vi.stubGlobal("fetch", fetch)
    const api = createAccountPoolsApi()
    const saved = await api.create(poolTestGroup, {
      key: "接口测试",
      mode: "all",
      filter: poolTestFilter(),
      remark: "",
      times: 2,
    })
    const request = fetch.mock.calls[0]?.[0] as Request | undefined
    expect(request?.url).toContain(`/api/groups/${poolTestGroup}/operations/account-pools`)
    expect(request?.method).toBe("POST")
    expect(request?.credentials).toBe("include")
    expect(payload).toMatchObject({ mode: "all", times: 2, key: "接口测试" })
    expect(saved.expiresAt).toBeInstanceOf(Date)
  })

  it("drives a crawl through the pool's endpoints and keeps crawl details", async () => {
    const counts = {
      pending: 1,
      complete: 0,
      partial: 0,
      private: 0,
      not_found: 0,
      banned: 0,
      blocked: 0,
      error: 0,
      skipped: 0,
    }
    const job = {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      status: "queued",
      total: 1,
      note: "",
      createdAt: "2026-11-28T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      counts,
    }
    const details = poolTestDetails()
    const crawl = {
      status: "blocked",
      note: "x",
      hasData: true,
      playsKnown: false,
      videoCount: 3,
      collectedVideos: 0,
      collectedAt: "2026-11-28T00:00:00.000Z",
    }
    const seen: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const url = new URL(request.url)
        const body = request.method === "POST" ? await request.clone().text() : ""
        seen.push(`${request.method} ${url.pathname.split(details.id)[1]}${url.search} ${body}`)
        if (url.pathname.endsWith("/export")) return new Response("csv")
        if (url.pathname.endsWith(details.id))
          return Response.json({
            ...details,
            accounts: details.accounts.map((account) => ({ ...account, crawl })),
          })
        if (request.method === "GET") return Response.json({ job, issues: [] })
        return Response.json(job)
      }),
    )
    const api = createAccountPoolsApi()
    const state = await api.crawlStatus(poolTestGroup, details.id)
    expect(state.job?.createdAt).toBeInstanceOf(Date)
    expect(state.job?.finishedAt).toBeNull()
    await api.startCrawl(poolTestGroup, details.id, "incomplete")
    await api.cancelCrawl(poolTestGroup, details.id)
    expect(await (await api.exportCrawl(poolTestGroup, details.id, "videos")).text()).toBe("csv")
    expect((await api.details(poolTestGroup, details.id)).accounts[0]?.crawl).toEqual(crawl)
    expect(seen.slice(0, 4)).toEqual([
      "GET /crawl ",
      'POST /crawl {"mode":"incomplete"}',
      "POST /crawl/cancel {}",
      "GET /crawl/export?kind=videos ",
    ])
  })

  it("refuses a crawl export that the server reports as cut off", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response('\uFEFF"username"\r\n"a"\r\n"导出中断：文件不完整，请重新导出。"\r\n'),
      ),
    )
    const failure = await createAccountPoolsApi()
      .exportCrawl(poolTestGroup, "pool", "videos")
      .then(
        () => null,
        (error: unknown) => error,
      )
    expect(await poolRequestError(failure)).toBe("导出中断：文件不完整，请重新导出。")
  })

  it("requests server pagination and filtered candidates", async () => {
    let payload: unknown
    const fetch = vi.fn(async (request: Request) => {
      if (request.method === "GET")
        return Response.json({ items: [], total: 25, page: 2, pageSize: 10 })
      payload = await request.clone().json()
      return Response.json({ items: [], total: 0, groups: [] })
    })
    vi.stubGlobal("fetch", fetch)
    const api = createAccountPoolsApi()
    expect(
      (await api.list(poolTestGroup, { id: "", key: "验收", remark: "", page: 2, pageSize: 10 }))
        .total,
    ).toBe(25)
    await api.sources(poolTestGroup, poolTestFilter(), 3, 50)
    expect(new URL(fetch.mock.calls[0]?.[0].url ?? "").searchParams.get("page")).toBe("2")
    expect(payload).toMatchObject({ page: 3, pageSize: 50 })
  })

  it("rejects malformed success payloads instead of treating them as saved data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ id: "not-a-uuid" })),
    )
    await expect(
      createAccountPoolsApi().details(poolTestGroup, poolTestDetails().id),
    ).rejects.toThrow()
  })

  it("maps conflicts and permissions without retrying a failed write", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ error: "account_pool_key_conflict" }, { status: 409 }),
    )
    vi.stubGlobal("fetch", fetch)
    let failure: unknown
    try {
      await createAccountPoolsApi().create(poolTestGroup, {
        key: "冲突",
        filter: poolTestFilter(),
        mode: "all",
        remark: "",
        times: 1,
      })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(HTTPError)
    expect(await poolRequestError(failure)).toBe("这个名字的账号池已经存在")
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
