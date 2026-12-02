import { describe, expect, it } from "bun:test"
import { chromiumCollectorsForJob } from "./collector"
import { parseCrawlerConfig } from "./config"
import type { Collector } from "./runner"
import type { SadCaptcha } from "./scraper/sadcaptcha"

const config = (extra: Record<string, string>) =>
  parseCrawlerConfig({ DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db", ...extra })
const idle: Collector = {
  collect: async () => {
    throw new Error("unused")
  },
  close: async () => {},
}

describe("chromiumCollectorsForJob", () => {
  it("gives every browser of one job the same paid-solver budget", async () => {
    const solvers: (SadCaptcha | null)[] = []
    const paid = config({ TIKTOK_CRAWL_CAPTCHA: "sadcaptcha", SADCAPTCHA_API_KEY: "key" })
    const record = async (_config: unknown, solver: SadCaptcha | null) => {
      solvers.push(solver)
      return idle
    }
    const firstJob = chromiumCollectorsForJob(paid, undefined, record)
    await firstJob()
    await firstJob()
    await chromiumCollectorsForJob(paid, undefined, record)()
    expect(solvers[0]).not.toBeNull()
    expect(solvers[1]).toBe(solvers[0] ?? null)
    expect(solvers[2]).not.toBe(solvers[0])
  })

  it("creates no solver unless the paid service is switched on", async () => {
    const solvers: (SadCaptcha | null)[] = []
    await chromiumCollectorsForJob(config({}), undefined, async (_config, solver) => {
      solvers.push(solver)
      return idle
    })()
    expect(solvers).toEqual([null])
  })
})
