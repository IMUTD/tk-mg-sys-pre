import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AntdApp } from "../../app/antd-app"
import type { CrawlJob, CrawlState } from "./api"
import { CrawlDialog, type CrawlDialogApi } from "./crawl-dialog"

const job = (overrides: Partial<CrawlJob> = {}): CrawlJob => ({
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  status: "done",
  total: 10,
  note: "",
  createdAt: new Date("2026-11-28T00:00:00.000Z"),
  startedAt: new Date("2026-11-28T00:00:01.000Z"),
  finishedAt: new Date("2026-11-28T00:10:00.000Z"),
  counts: {
    pending: 0,
    complete: 7,
    partial: 0,
    private: 0,
    not_found: 0,
    banned: 1,
    blocked: 2,
    error: 0,
    skipped: 1,
  },
  ...overrides,
})
const running = job({
  status: "running",
  finishedAt: null,
  counts: { ...job().counts, pending: 7, complete: 3, banned: 0, blocked: 0, skipped: 0 },
})

const fakeApi = (states: readonly CrawlState[]) => {
  let index = 0
  return {
    crawlStatus: vi.fn(async () => {
      const state = states[Math.min(index, states.length - 1)] ?? { job: null, issues: [] }
      index += 1
      return state
    }),
    startCrawl: vi.fn(async () => running),
    cancelCrawl: vi.fn(async () => job({ status: "cancelled" })),
    exportCrawl: vi.fn(async () => new Blob(["csv"])),
  } satisfies CrawlDialogApi
}

const renderDialog = (api: CrawlDialogApi, canWrite = true) =>
  render(
    <AntdApp>
      <CrawlDialog
        api={api}
        canWrite={canWrite}
        groupId="group"
        onClose={() => {}}
        pollMs={20}
        poolId="pool"
        poolName="发布池"
      />
    </AntdApp>,
  )
const button = (name: string | RegExp) => screen.getByRole("button", { name })

afterEach(() => {
  vi.restoreAllMocks()
})

describe("CrawlDialog", () => {
  it("starts a first crawl and offers nothing that needs earlier results", async () => {
    const api = fakeApi([
      { job: null, issues: [] },
      { job: running, issues: [] },
    ])
    const user = userEvent.setup()
    renderDialog(api)
    expect(await screen.findByText("尚未采集过")).toBeInTheDocument()
    expect(button("只补未完成")).toBeDisabled()
    expect(button("导出账号 CSV")).toBeDisabled()
    await user.click(button("采集全部"))
    expect(api.startCrawl).toHaveBeenCalledWith("group", "pool", "all")
    expect(await screen.findByText("已处理 3 / 10")).toBeInTheDocument()
  })

  it("polls while running, locks the start buttons and can stop", async () => {
    const api = fakeApi([{ job: running, issues: [] }])
    const user = userEvent.setup()
    renderDialog(api)
    expect(await screen.findByText("采集中")).toBeInTheDocument()
    await waitFor(() => expect(api.crawlStatus.mock.calls.length).toBeGreaterThan(2))
    expect(button("采集全部")).toBeDisabled()
    expect(button("只补未完成")).toBeDisabled()
    await user.click(button(/停\s?止/))
    expect(api.cancelCrawl).toHaveBeenCalledWith("group", "pool")
  })

  it("stops polling once finished and lists why accounts are incomplete", async () => {
    const api = fakeApi([
      {
        job: job(),
        issues: [
          { accountId: "a", username: "walled", status: "blocked", note: "页面要求验证码验证。" },
          {
            accountId: "b",
            username: "zapped",
            status: "banned",
            note: "TikTok 显示找不到该账号。",
          },
        ],
      },
    ])
    renderDialog(api)
    expect(await screen.findByText("已完成")).toBeInTheDocument()
    expect(screen.getByText("完整 7 · 封号 1 · 被拦截 2 · 跳过 1")).toBeInTheDocument()
    expect(
      within(screen.getByRole("row", { name: /zapped/ })).getByText("封号"),
    ).toBeInTheDocument()
    const row = screen.getByRole("row", { name: /walled/ })
    expect(within(row).getByText("被拦截")).toBeInTheDocument()
    expect(within(row).getByText("页面要求验证码验证。")).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(api.crawlStatus).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("button", { name: /停\s?止/ })).not.toBeInTheDocument()
  })

  it("explains a queued job and a failed one", async () => {
    const queued = renderDialog(
      fakeApi([{ job: job({ status: "queued", finishedAt: null }), issues: [] }]),
    )
    expect(
      await screen.findByText("排队中：需要采集进程在运行，任务按先后顺序处理。"),
    ).toBeInTheDocument()
    queued.unmount()
    renderDialog(
      fakeApi([{ job: job({ status: "failed", note: "无法启动浏览器。" }), issues: [] }]),
    )
    expect(await screen.findByText("无法启动浏览器。")).toBeInTheDocument()
  })

  it("lets a reader download both files but not start or stop", async () => {
    const api = fakeApi([{ job: job(), issues: [] }])
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    URL.createObjectURL = vi.fn(() => "blob:crawl")
    URL.revokeObjectURL = vi.fn()
    const user = userEvent.setup()
    renderDialog(api, false)
    await screen.findByText("已完成")
    expect(screen.queryByRole("button", { name: "采集全部" })).not.toBeInTheDocument()
    await user.click(button("导出账号 CSV"))
    await user.click(button("导出视频 CSV"))
    expect(api.exportCrawl.mock.calls).toEqual([
      ["group", "pool", "accounts"],
      ["group", "pool", "videos"],
    ])
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(2))
  })

  it("says when progress cannot be loaded", async () => {
    const api = fakeApi([])
    api.crawlStatus.mockRejectedValue(new Error("down"))
    renderDialog(api)
    expect(await screen.findByText("采集进度加载失败")).toBeInTheDocument()
  })
}, 30_000)
