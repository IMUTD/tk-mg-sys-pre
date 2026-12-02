import type { Locator, Page } from "playwright"
import { DataError } from "./model"
import { assertNever, type Solution } from "./sadcaptcha"

async function box(locator: Locator) {
  const value = await locator.boundingBox()
  if (!value || value.width <= 0 || value.height <= 0)
    throw new DataError("验证码元素不可见或尺寸无效。", "blocked")
  return value
}

async function drag(page: Page, thumb: Locator, distance: number, piece?: Locator): Promise<void> {
  const origin = await box(thumb)
  const x = origin.x + origin.width / 2
  const y = origin.y + origin.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    if (piece) {
      const translation = () =>
        piece.evaluate((element) => {
          const transform = getComputedStyle(element).transform
          return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41
        })
      const initial = await translation()
      await page.mouse.move(x + 8, y, { steps: 2 })
      const ratio = ((await translation()) - initial) / 8
      if (!(ratio > 0)) throw new DataError("拼图没有随滑块移动；无法应用服务答案。", "blocked")
      let offset = 8
      for (let round = 0; round < 3; round += 1) {
        const difference = distance - (await translation())
        if (Math.abs(difference) <= 1) return
        offset += difference / ratio
        if (!Number.isFinite(offset) || Math.abs(offset) > 2000)
          throw new DataError("拼图位移比例异常。", "blocked")
        await page.mouse.move(x + offset, y, { steps: 20 })
      }
      if (Math.abs(distance - (await translation())) > 2)
        throw new DataError("拼图位移未达到服务返回位置。", "blocked")
    } else await page.mouse.move(x + distance, y, { steps: 20 })
  } finally {
    await page.mouse.up()
  }
}

export async function applySolution(
  page: Page,
  root: Locator,
  imageLocator: Locator,
  solution: Solution,
  deadline: number,
): Promise<void> {
  switch (solution.kind) {
    case "slide": {
      const image = await box(imageLocator)
      const piece = root.locator("div[draggable=true]:has(img[draggable=false])").first()
      const legacyThumb = root.locator(".secsdk-captcha-drag-icon").first()
      const thumb = (await legacyThumb.isVisible()) ? legacyThumb : piece
      await drag(
        page,
        thumb,
        image.width * solution.proportion,
        (await piece.isVisible()) ? piece : undefined,
      )
      return
    }
    case "rotate": {
      const legacyThumb = root.locator(".secsdk-captcha-drag-icon").first()
      const thumb = (await legacyThumb.isVisible())
        ? legacyThumb
        : root.locator("div[draggable=true]").first()
      const track = await box(
        root
          .locator(
            ".captcha_verify_slide--slidebar, :scope > div > div > div.cap-w-full > div.cap-rounded-full",
          )
          .first(),
      )
      const button = await box(thumb)
      if (track.width <= button.width) throw new DataError("旋转验证滑轨尺寸无效。", "blocked")
      await drag(page, thumb, ((track.width - button.width) * solution.angle) / 360)
      return
    }
    case "points": {
      const image = await box(imageLocator)
      for (const point of solution.points)
        await page.mouse.click(
          image.x + image.width * point.proportionX,
          image.y + image.height * point.proportionY,
        )
      await root
        .locator(".verify-captcha-submit-button, .cap-relative button.cap-w-full")
        .first()
        .click({ timeout: Math.max(1, deadline - Date.now()) })
      return
    }
    default:
      return assertNever(solution)
  }
}
