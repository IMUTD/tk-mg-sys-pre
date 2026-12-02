import ky, { HTTPError } from "ky"
import { z } from "zod"
import { DataError } from "./model"

export const ApiKey = z.string().trim().min(1).brand("SadCaptchaKey")
type ApiKey = z.infer<typeof ApiKey>
const Image = z.string().min(1).max(8000000)
const Proportion = z.number().min(0).max(1)
const Point = z.object({ proportionX: Proportion, proportionY: Proportion }).readonly()
const Request = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("puzzle"), puzzleImageB64: Image, pieceImageB64: Image }).readonly(),
  z.object({ kind: z.literal("rotate"), outerImageB64: Image, innerImageB64: Image }).readonly(),
  z.object({ kind: z.literal("shapes"), imageB64: Image }).readonly(),
  z
    .object({ kind: z.literal("icon"), imageB64: Image, challenge: z.string().min(1).max(1000) })
    .readonly(),
])
export type CaptchaRequest = z.infer<typeof Request>
export type Solution =
  | { readonly kind: "slide"; readonly proportion: number }
  | { readonly kind: "rotate"; readonly angle: number }
  | { readonly kind: "points"; readonly points: readonly z.infer<typeof Point>[] }

function parseSolution(request: CaptchaRequest, value: unknown): Solution {
  switch (request.kind) {
    case "puzzle":
      return {
        kind: "slide",
        proportion: z.object({ slideXProportion: Proportion }).parse(value).slideXProportion,
      }
    case "rotate":
      return {
        kind: "rotate",
        angle: z.object({ angle: z.number().min(0).max(360) }).parse(value).angle,
      }
    case "shapes": {
      const answer = z
        .object({
          pointOneProportionX: Proportion,
          pointOneProportionY: Proportion,
          pointTwoProportionX: Proportion,
          pointTwoProportionY: Proportion,
        })
        .parse(value)
      return {
        kind: "points",
        points: [
          { proportionX: answer.pointOneProportionX, proportionY: answer.pointOneProportionY },
          { proportionX: answer.pointTwoProportionX, proportionY: answer.pointTwoProportionY },
        ],
      }
    }
    case "icon":
      return {
        kind: "points",
        points: z.object({ proportionalPoints: z.array(Point).min(1).max(10) }).parse(value)
          .proportionalPoints,
      }
    default:
      return assertNever(request)
  }
}

export function assertNever(value: never): never {
  throw new TypeError(`Unexpected variant: ${String(value)}`)
}

export class SadCaptcha {
  private calls = 0
  constructor(
    private readonly key: ApiKey,
    private readonly maxCalls: number,
    private readonly base = new URL("https://www.sadcaptcha.com/api/v1/"),
  ) {
    z.number().int().min(1).max(50).parse(maxCalls)
  }

  get remaining(): number {
    return this.maxCalls - this.calls
  }

  private async request(
    path: string,
    signal: AbortSignal,
    body?: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    const url = new URL(path, this.base)
    url.searchParams.set("licenseKey", this.key)
    try {
      const options = {
        signal,
        retry: 0,
        timeout: false,
        redirect: "error",
        credentials: "omit",
      } as const
      return await (body
        ? ky.post(url, { ...options, json: body })
        : ky.get(url, options)
      ).json<unknown>()
    } catch (error) {
      if (error instanceof HTTPError)
        throw new DataError(
          `SadCaptcha 返回 HTTP ${error.response.status}；请检查 Key、余额或服务状态。`,
          "blocked",
        )
      if (error instanceof Error)
        throw new DataError("SadCaptcha 请求超时、网络失败或响应无法解析。", "blocked")
      throw error
    }
  }

  async solve(input: CaptchaRequest, signal: AbortSignal): Promise<Solution> {
    const request = Request.parse(input)
    signal.throwIfAborted()
    if (this.remaining <= 0) throw new DataError("SadCaptcha 已达到本次运行的调用上限。", "blocked")
    this.calls += 1
    const { kind, ...body } = request
    const value = await this.request(kind, signal, body)
    try {
      return parseSolution(request, value)
    } catch (error) {
      if (error instanceof z.ZodError)
        throw new DataError("SadCaptcha 响应格式或坐标范围不正确。", "blocked")
      throw error
    }
  }

  async credits(signal: AbortSignal): Promise<number> {
    const value = await this.request("license/credits", signal)
    try {
      return z.object({ credits: z.number().int().nonnegative() }).parse(value).credits
    } catch (error) {
      if (error instanceof z.ZodError)
        throw new DataError("SadCaptcha 余额响应格式不正确。", "blocked")
      throw error
    }
  }
}
