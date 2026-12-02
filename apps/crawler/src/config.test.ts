import { describe, expect, it } from "bun:test"
import { parseCrawlerConfig } from "./config"

const base = { DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" }

describe("parseCrawlerConfig", () => {
  it("uses the original script's defaults, headless with the paid solver off", () => {
    expect(parseCrawlerConfig(base)).toEqual({
      databaseUrl: base.DATABASE_URL,
      proxy: null,
      headed: false,
      settings: { timeoutMs: 300_000, scrollDelayMs: 1500, maxScrolls: 2000, idleRounds: 8 },
      intervalMs: 3000,
      captcha: null,
    })
  })

  it("treats the empty strings that Compose passes as unset", () => {
    expect(
      parseCrawlerConfig({
        ...base,
        TIKTOK_PROXY_SERVER: "",
        TIKTOK_CRAWL_CAPTCHA: "",
        TIKTOK_CRAWL_TIMEOUT_SECONDS: "",
        SADCAPTCHA_API_KEY: "",
      }),
    ).toEqual(parseCrawlerConfig(base))
  })

  it("reads overrides", () => {
    const config = parseCrawlerConfig({
      ...base,
      TIKTOK_PROXY_SERVER: "socks5://127.0.0.1:1080",
      TIKTOK_CRAWL_HEADED: "true",
      TIKTOK_CRAWL_TIMEOUT_SECONDS: "60",
      TIKTOK_CRAWL_INTERVAL_SECONDS: "10",
      TIKTOK_CRAWL_CAPTCHA: "sadcaptcha",
      SADCAPTCHA_API_KEY: "key",
      TIKTOK_CRAWL_CAPTCHA_MAX_CALLS: "20",
    })
    expect(config).toMatchObject({
      proxy: "socks5://127.0.0.1:1080",
      headed: true,
      settings: { timeoutMs: 60_000 },
      intervalMs: 10_000,
      captcha: { key: "key", maxCalls: 20 },
    })
  })

  it("never enables the paid solver just because a key is present", () => {
    expect(parseCrawlerConfig({ ...base, SADCAPTCHA_API_KEY: "key" }).captcha).toBeNull()
  })

  it("rejects a solver without a key, a bad proxy and out-of-range limits", () => {
    for (const extra of [
      { TIKTOK_CRAWL_CAPTCHA: "sadcaptcha" },
      { TIKTOK_PROXY_SERVER: "ftp://host" },
      // Chromium ignores credentials in this setting, and they would end up in the environment.
      { TIKTOK_PROXY_SERVER: "http://user:pass@127.0.0.1:8080" },
      { TIKTOK_CRAWL_TIMEOUT_SECONDS: "5" },
      { TIKTOK_CRAWL_CAPTCHA_MAX_CALLS: "500" },
    ]) {
      expect(() => parseCrawlerConfig({ ...base, ...extra })).toThrow()
    }
  })
})
