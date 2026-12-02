import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { AntdApp } from "../../app/antd-app"
import { poolTestDetails, poolTestSources } from "../../test/account-pool-fixtures"
import { AccountListDialog, StatsDialog } from "./analysis-dialogs"
import { poolAccountsToCsv } from "./myt-task-res"
import { deskPoolDetails } from "./wiring"

const crawl = {
  status: "complete" as const,
  note: "",
  hasData: true,
  playsKnown: true,
  videoCount: 3,
  collectedVideos: 3,
  collectedAt: "2026-11-28T01:00:00.000Z",
}
const [first, second, third, fourth, fifth] = poolTestSources()
if (!first || !second || !third || !fourth || !fifth) throw new Error("fixture too small")
const daily = { playToday: 0, playYesterday: 0, playBeforeYesterday: 0 }
const sources = [
  { ...first, ...daily, username: "full", playTotal: 60, crawl },
  {
    ...second,
    ...daily,
    username: "walled",
    playTotal: 0,
    videoPlays: [],
    crawl: {
      ...crawl,
      status: "blocked" as const,
      playsKnown: false,
      videoCount: 9,
      collectedVideos: 0,
    },
  },
  {
    ...third,
    ...daily,
    username: "some",
    playTotal: 500,
    crawl: { ...crawl, status: "partial" as const, videoCount: 20, collectedVideos: 5 },
  },
  {
    ...fourth,
    username: "gone",
    crawl: { ...crawl, status: "not_found" as const, hasData: false, playsKnown: false },
  },
  {
    ...fifth,
    username: "zapped",
    crawl: {
      ...crawl,
      status: "banned" as const,
      note: "TikTok 显示找不到该账号。",
      hasData: false,
      playsKnown: false,
    },
  },
]
const pool = deskPoolDetails(poolTestDetails(101, "采集池", sources), [])

const cells = (name: string): string[] =>
  within(screen.getByRole("row", { name: new RegExp(`\\b${name}\\b`) }))
    .getAllByRole("cell")
    .map((cell) => cell.textContent ?? "")

describe("pool statistics with crawled data", () => {
  it("shows each outcome, dashes what was not captured and flags a partial total", () => {
    render(
      <AntdApp>
        <StatsDialog onClose={() => {}} pool={pool} variant="main" />
      </AntdApp>,
    )
    // Columns 6 to 9 are today, yesterday, the day before and total plays.
    expect(cells("full").slice(6, 11)).toEqual(["—", "—", "—", "60", "采集完整"])
    expect(cells("walled").slice(6, 11)).toEqual(["—", "—", "—", "—", "被拦截"])
    expect(cells("some").slice(9, 11)).toEqual(["500（5/20 条）", "部分采集"])
    // Nothing captured: the stored figures stay, labelled with the latest outcome.
    expect(cells("gone").slice(6, 11)).toEqual(["5", "4", "3", "1000", "账号不存在"])
    expect(cells("zapped")[10]).toBe("封号")
  })

  it("names the accounts the crawl found banned, apart from the account status", () => {
    render(
      <AntdApp>
        <StatsDialog onClose={() => {}} pool={pool} variant="main" />
      </AntdApp>,
    )
    // The account records still say normal; the crawl does not change them.
    expect(screen.getByText("封号 0")).toBeInTheDocument()
    expect(screen.getByText("采集发现封号 1")).toBeInTheDocument()
  })

  it("says how many accounts the play total leaves out", () => {
    render(
      <AntdApp>
        <StatsDialog onClose={() => {}} pool={pool} variant="main" />
      </AntdApp>,
    )
    // full 60 + some 500 + gone 1000. "some" is only a lower bound, walled has no known plays,
    // and zapped's 1000 belongs to videos a banned account no longer has.
    expect(
      screen.getByText(
        "播放总量 1560（1 个账号只读到部分视频；1 个账号播放量未知，未计入；1 个封号账号未计入）",
      ),
    ).toBeInTheDocument()
  })

  it("does not select a partly read account as low plays", async () => {
    const user = userEvent.setup()
    render(
      <AntdApp>
        <AccountListDialog onClose={() => {}} pool={pool} />
      </AntdApp>,
    )
    // "some" shows 500, but 15 of its 20 videos were never read.
    await user.type(screen.getByLabelText("最低播放量"), "600")
    expect(screen.getByRole("button", { name: "全选低播放量账号(1)" })).toBeInTheDocument()
    expect(screen.queryByRole("row", { name: /\bsome\b/ })).not.toBeInTheDocument()
  })

  it("does not offer a banned account as a low-play account", async () => {
    const user = userEvent.setup()
    render(
      <AntdApp>
        <AccountListDialog onClose={() => {}} pool={pool} />
      </AntdApp>,
    )
    // Below 2000: full (60) and gone (1000). zapped also shows 1000, but it is banned.
    await user.type(screen.getByLabelText("最低播放量"), "2000")
    expect(screen.getByRole("button", { name: "全选低播放量账号(2)" })).toBeInTheDocument()
    expect(screen.queryByRole("row", { name: /\bzapped\b/ })).not.toBeInTheDocument()
  })

  it("says when the shown figures were captured, only if there are any", () => {
    render(
      <AntdApp>
        <StatsDialog onClose={() => {}} pool={pool} variant="main" />
      </AntdApp>,
    )
    const title = (label: string) =>
      screen.getByText(label).closest("[title]")?.getAttribute("title")
    expect(title("部分采集")).toContain("数据采集时间：")
    expect(title("账号不存在") ?? "").not.toContain("数据采集时间")
  })

  it("marks a partly read total in the exported file", () => {
    const line = poolAccountsToCsv(pool.accounts)
      .split("\n")
      .find((row) => row.includes('"some"'))
    expect(line?.split(",")[6]).toBe('"500（5/20 条）"')
  })

  it("never counts an unknown total as low plays", async () => {
    const user = userEvent.setup()
    render(
      <AntdApp>
        <AccountListDialog onClose={() => {}} pool={pool} />
      </AntdApp>,
    )
    expect(cells("walled")).toContain("—")
    await user.type(screen.getByLabelText("最低播放量"), "100")
    expect(screen.getByRole("button", { name: "全选低播放量账号(1)" })).toBeVisible()
    expect(screen.queryByRole("row", { name: /\bwalled\b/ })).not.toBeInTheDocument()
  })

  it("leaves an unknown total blank in the exported file", () => {
    const line = poolAccountsToCsv(pool.accounts)
      .split("\n")
      .find((row) => row.includes('"walled"'))
    expect(line?.split(",")[6]).toBe('""')
  })
}, 30_000)
