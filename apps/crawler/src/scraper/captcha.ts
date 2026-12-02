import { createHash } from "node:crypto"
import type { Locator, Page } from "playwright"
import { applySolution } from "./captcha-actions"
import { DataError } from "./model"
import type { CaptchaRequest, SadCaptcha } from "./sadcaptcha"
import { CaptchaRoot, type VerificationHandler } from "./verification"

type Challenge = {
  readonly root: Locator
  readonly image: Locator
  readonly request: CaptchaRequest
  readonly fingerprint: string
}
const Selectors = {
  outer: '[data-testid="whirl-outer-img"], :scope > div > div > div > img:first-child',
  inner: '[data-testid="whirl-inner-img"], :scope > div > div > div > img.cap-absolute',
  puzzle: "#captcha-verify-image",
  piece: "img.captcha_verify_img_slide, .cap-absolute img",
  pointImage: "#captcha-verify-image, div.cap-relative img",
  submit: ".verify-captcha-submit-button, .cap-relative button.cap-w-full",
} as const

async function fingerprint(root: Locator): Promise<string> {
  const images = await root
    .locator("img")
    .evaluateAll((elements) =>
      elements.map((element) =>
        element instanceof HTMLImageElement ? element.currentSrc || element.src : "",
      ),
    )
  const prompt = root.locator(".captcha_verify_bar, :scope > div > div > span").first()
  const text = (await prompt.isVisible()) ? await prompt.innerText() : ""
  return createHash("sha256").update(JSON.stringify({ images, text })).digest("hex")
}

async function imageData(image: Locator, deadline: number): Promise<string> {
  await image.waitFor({
    state: "visible",
    timeout: Math.min(5000, Math.max(1, deadline - Date.now())),
  })
  const until = Math.min(deadline, Date.now() + 5000)
  while (
    !(await image.evaluate(
      (element) =>
        element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0,
    ))
  ) {
    if (Date.now() >= until)
      throw new DataError("验证码图片尚未成功加载；未提交付费识别。", "blocked")
    await image.page().waitForTimeout(Math.min(100, Math.max(1, until - Date.now())))
  }
  return (
    await image.screenshot({
      type: "png",
      timeout: Math.min(5000, Math.max(1, deadline - Date.now())),
    })
  ).toString("base64")
}

async function readChallenge(page: Page, deadline: number): Promise<Challenge> {
  const until = Math.min(deadline, Date.now() + 5000)
  while (Date.now() < until) {
    for (const frame of page.frames()) {
      const root = frame.locator(CaptchaRoot).first()
      if (!(await root.isVisible())) continue
      const original = await fingerprint(root)
      const capture = async (image: Locator, request: CaptchaRequest): Promise<Challenge> => {
        if ((await fingerprint(root)) !== original)
          throw new DataError("验证码图片加载时已换题；未提交识别。", "blocked")
        return { root, image, request, fingerprint: original }
      }
      const inner = root.locator(Selectors.inner).first()
      if (await inner.isVisible()) {
        const image = root.locator(Selectors.outer).first()
        return capture(image, {
          kind: "rotate",
          outerImageB64: await imageData(image, deadline),
          innerImageB64: await imageData(inner, deadline),
        })
      }
      const piece = root.locator(Selectors.piece).first()
      if (await piece.isVisible()) {
        const image = root.locator(Selectors.puzzle).first()
        return capture(image, {
          kind: "puzzle",
          puzzleImageB64: await imageData(image, deadline),
          pieceImageB64: await imageData(piece, deadline),
        })
      }
      if (await root.locator(Selectors.submit).first().isVisible()) {
        const image = root.locator(Selectors.pointImage).first()
        const text = await root.innerText()
        if (
          /same shape|same objects|matching objects|two objects|two.*shape|2.*shape|两个|相同|形状/i.test(
            text,
          )
        ) {
          return capture(image, { kind: "shapes", imageB64: await imageData(image, deadline) })
        }
        if (
          /which|click the object|select.*object|matching the text|哪个|点击.*(?:物体|对象)|选择.*(?:物体|对象)/i.test(
            text,
          )
        ) {
          return capture(image, {
            kind: "icon",
            imageB64: await imageData(image, deadline),
            challenge: text.slice(0, 1000),
          })
        }
      }
    }
    await page.waitForTimeout(Math.min(250, Math.max(1, until - Date.now())))
  }
  throw new DataError("当前验证类型或页面结构不支持；未调用付费识别接口。", "blocked")
}

export function createCaptchaVerifier(client: SadCaptcha): VerificationHandler {
  const attempted = new Set<string>()
  return async (page, deadline) => {
    try {
      const until = Math.min(deadline, Date.now() + 60000)
      while (Date.now() < until) {
        if (client.remaining <= 0)
          throw new DataError("验证码仍未通过；SadCaptcha 已达到本次运行的调用上限。", "blocked")
        const challenge = await readChallenge(page, until)
        if (attempted.has(challenge.fingerprint))
          throw new DataError("验证码仍未通过；同一题目不会重复付费识别。", "blocked")
        attempted.add(challenge.fingerprint)
        console.log(
          `  SadCaptcha: 识别 ${challenge.request.kind}；本次剩余调用额度 ${client.remaining}。`,
        )
        const solution = await client.solve(
          challenge.request,
          AbortSignal.timeout(Math.max(1, until - Date.now())),
        )
        if (!(await challenge.root.isVisible())) return
        if ((await fingerprint(challenge.root)) !== challenge.fingerprint) continue
        await applySolution(page, challenge.root, challenge.image, solution, until)
        try {
          await challenge.root.waitFor({
            state: "hidden",
            timeout: Math.min(10000, Math.max(1, until - Date.now())),
          })
          console.log("  验证页面已关闭，继续读取数据。")
          return
        } catch (error) {
          if (!(error instanceof Error && error.name === "TimeoutError")) throw error
        }
      }
      throw new DataError("验证码识别后仍未通过；已停止本次验证。", "blocked")
    } catch (error) {
      if (error instanceof DataError) throw error
      if (error instanceof Error)
        throw new DataError("验证码页面操作失败或超时；已停止验证。", "blocked")
      throw error
    }
  }
}
