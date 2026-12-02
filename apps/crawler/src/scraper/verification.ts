import type { Page } from "playwright"
import { DataError, type Username } from "./model"

export type VerificationHandler = (page: Page, deadline: number) => Promise<void>
export const CaptchaRoot = ".captcha-disable-scroll:visible, .captcha-verify-container:visible"

async function checkBlock(page: Page): Promise<void> {
  for (const frame of page.frames()) {
    if (await frame.locator(CaptchaRoot).count())
      throw new DataError("页面要求验证码验证。", "blocked")
  }
  const body = (await page.locator("body").innerText()).slice(0, 8000)
  if (
    /verify (?:to continue|you are human)|complete the puzzle|drag the slider|security verification|验证以继续|请完成验证|安全验证|请拖动滑块/i.test(
      body,
    )
  ) {
    throw new DataError("页面要求人工验证。", "blocked")
  }
}

export async function waitForVerification(
  page: Page,
  username: Username,
  manual: boolean,
  deadline: number,
  verify?: VerificationHandler,
): Promise<void> {
  let notified = false
  while (Date.now() < deadline) {
    try {
      await checkBlock(page)
      return
    } catch (error) {
      if (!(error instanceof DataError && error.status === "blocked")) throw error
      if (verify) {
        await verify(page, deadline)
        continue
      }
      if (!manual) throw error
      if (!notified) {
        console.log(`  ${username}: 页面要求验证，请在浏览器窗口中自行完成；脚本正在等待。`)
        notified = true
      }
    }
    await page.waitForTimeout(Math.min(300, Math.max(1, deadline - Date.now())))
  }
  throw new DataError("等待验证超时。", "blocked")
}
