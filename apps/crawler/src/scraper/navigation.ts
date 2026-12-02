import type { Page, Response } from "playwright"
import { DataError } from "./model"

export async function navigateProfile(
  page: Pick<Page, "goto" | "waitForTimeout">,
  url: string,
  deadline: number,
): Promise<Response | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: Math.min(30000, Math.max(1, deadline - Date.now())),
      })
    } catch (error) {
      if (!(error instanceof Error)) throw error
      const code = error.message.match(/net::(ERR_[A-Z0-9_]+)/)?.[1]
      const transient =
        code === "ERR_CONNECTION_CLOSED" ||
        code === "ERR_CONNECTION_RESET" ||
        code === "ERR_NETWORK_CHANGED" ||
        code === "ERR_TIMED_OUT"
      if (!transient || attempt === 3 || Date.now() >= deadline) {
        if (code) throw new DataError(`主页连接失败：${code}（已尝试 ${attempt} 次）。`, "error")
        throw error
      }
      await page.waitForTimeout(Math.min(attempt * 1000, Math.max(1, deadline - Date.now())))
    }
  }
  throw new DataError("主页连接重试次数已耗尽。", "error")
}
