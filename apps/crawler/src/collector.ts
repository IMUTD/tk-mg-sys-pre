import { chromium } from "playwright"
import type { CrawlerConfig } from "./config"
import type { Collector } from "./runner"
import { collectAccount } from "./scraper/browser"
import { createCaptchaVerifier } from "./scraper/captcha"
import { Username } from "./scraper/model"
import { SadCaptcha } from "./scraper/sadcaptcha"

export const openChromiumCollector = async (
  config: CrawlerConfig,
  solver: SadCaptcha | null,
  origin?: string,
): Promise<Collector> => {
  const browser = await chromium.launch({
    channel: "chromium",
    headless: !config.headed,
    ...(config.proxy === null ? {} : { proxy: { server: config.proxy } }),
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: "en-US",
    })
    await context.route("**/*", (route) =>
      route.request().resourceType() === "media" ? route.abort() : route.continue(),
    )
    const verify = solver === null ? undefined : createCaptchaVerifier(solver)
    return {
      collect: (username) =>
        collectAccount(
          context,
          Username.parse(username),
          {
            ...config.settings,
            manual: config.headed,
            ...(verify ? { verify } : {}),
            onUnexpectedError: (detail) =>
              console.log(`${new Date().toISOString()} ${username}: 抓取出错：${detail}`),
          },
          origin,
        ),
      close: () => browser.close(),
    }
  } catch (error) {
    await browser.close()
    throw error
  }
}

/** One job's browsers. The paid solver is created here so a restart cannot reset its cap. */
export const chromiumCollectorsForJob = (
  config: CrawlerConfig,
  origin?: string,
  open: typeof openChromiumCollector = openChromiumCollector,
): (() => Promise<Collector>) => {
  const solver =
    config.captcha === null ? null : new SadCaptcha(config.captcha.key, config.captcha.maxCalls)
  return () => open(config, solver, origin)
}
