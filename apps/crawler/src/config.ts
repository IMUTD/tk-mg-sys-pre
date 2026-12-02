import { z } from "zod"
import { ApiKey } from "./scraper/sadcaptcha"

const number = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback)

// Same limits and defaults as the original collection script.
const Environment = z.object({
  DATABASE_URL: z.string().url(),
  TIKTOK_PROXY_SERVER: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value)
      // Chromium ignores credentials here, so reject them instead of failing silently.
      return (
        ["http:", "https:", "socks5:"].includes(url.protocol) &&
        url.username === "" &&
        url.password === ""
      )
    })
    .optional(),
  TIKTOK_CRAWL_HEADED: z.enum(["true", "false"]).default("false"),
  TIKTOK_CRAWL_TIMEOUT_SECONDS: number(300, 10, 7200),
  TIKTOK_CRAWL_SCROLL_DELAY_MS: number(1500, 100, 10_000),
  TIKTOK_CRAWL_MAX_SCROLLS: number(2000, 1, 100_000),
  TIKTOK_CRAWL_IDLE_ROUNDS: number(8, 2, 100),
  TIKTOK_CRAWL_INTERVAL_SECONDS: number(3, 1, 300),
  TIKTOK_CRAWL_CAPTCHA: z.enum(["off", "sadcaptcha"]).default("off"),
  TIKTOK_CRAWL_CAPTCHA_MAX_CALLS: number(2, 1, 50),
  SADCAPTCHA_API_KEY: ApiKey.optional(),
})

export const parseCrawlerConfig = (source: Record<string, string | undefined>) => {
  const env = Environment.parse(
    Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")),
  )
  if (env.TIKTOK_CRAWL_CAPTCHA === "sadcaptcha" && env.SADCAPTCHA_API_KEY === undefined)
    throw new Error("TIKTOK_CRAWL_CAPTCHA=sadcaptcha requires SADCAPTCHA_API_KEY")
  return {
    databaseUrl: env.DATABASE_URL,
    proxy: env.TIKTOK_PROXY_SERVER ?? null,
    headed: env.TIKTOK_CRAWL_HEADED === "true",
    settings: {
      timeoutMs: env.TIKTOK_CRAWL_TIMEOUT_SECONDS * 1000,
      scrollDelayMs: env.TIKTOK_CRAWL_SCROLL_DELAY_MS,
      maxScrolls: env.TIKTOK_CRAWL_MAX_SCROLLS,
      idleRounds: env.TIKTOK_CRAWL_IDLE_ROUNDS,
    },
    intervalMs: env.TIKTOK_CRAWL_INTERVAL_SECONDS * 1000,
    captcha:
      env.TIKTOK_CRAWL_CAPTCHA === "sadcaptcha" && env.SADCAPTCHA_API_KEY !== undefined
        ? { key: env.SADCAPTCHA_API_KEY, maxCalls: env.TIKTOK_CRAWL_CAPTCHA_MAX_CALLS }
        : null,
  }
}
export type CrawlerConfig = ReturnType<typeof parseCrawlerConfig>
