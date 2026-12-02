import type { Response } from "playwright"
import type { z } from "zod"
import { PostPage } from "./model"

type PostPageData = z.infer<typeof PostPage>
type Outcome =
  | { readonly kind: "success"; readonly page: PostPageData }
  | { readonly kind: "failure"; readonly note: string }
type ReceivedPage = {
  readonly secUid: string | null
  readonly cursor: string | null
  readonly sequence: number
  readonly outcome: Outcome
}

async function readResponse(response: Response): Promise<Outcome> {
  try {
    if (response.status() !== 200)
      return { kind: "failure", note: `视频列表接口返回 HTTP ${response.status()}。` }
    const body = await response.text()
    if (!body.trim()) return { kind: "failure", note: "视频列表接口返回空响应。" }
    const payload: unknown = JSON.parse(body)
    const parsed = PostPage.safeParse(payload)
    if (!parsed.success || (parsed.data.statusCode !== undefined && parsed.data.statusCode !== 0))
      return { kind: "failure", note: "视频列表响应异常或访问受限。" }
    return { kind: "success", page: parsed.data }
  } catch (error) {
    if (error instanceof Error) return { kind: "failure", note: "视频列表响应不可解析。" }
    throw error
  }
}

export class PaginationResponses {
  private readonly received: ReceivedPage[] = []
  private readonly failures = new Map<string, string>()
  private sequence = 0

  async observe(response: Response): Promise<void> {
    const url = new URL(response.url())
    const request = {
      secUid: url.searchParams.get("secUid"),
      cursor: url.searchParams.get("cursor"),
      sequence: this.sequence++,
    }
    this.received.push({ ...request, outcome: await readResponse(response) })
  }

  take(secUid: string): readonly PostPageData[] {
    const pages: PostPageData[] = []
    for (const entry of this.received.splice(0).sort((a, b) => a.sequence - b.sequence)) {
      if (entry.secUid !== secUid) continue
      const key = JSON.stringify([entry.secUid, entry.cursor])
      switch (entry.outcome.kind) {
        case "failure":
          this.failures.set(key, entry.outcome.note)
          break
        case "success":
          this.failures.delete(key)
          pages.push(entry.outcome.page)
          break
        default: {
          const unreachable: never = entry.outcome
          throw new TypeError(`Unexpected pagination response: ${String(unreachable)}`)
        }
      }
    }
    return pages
  }

  get problem(): string | undefined {
    const note = this.failures.values().next().value
    return note === undefined ? undefined : `存在未恢复的分页响应错误：${note}`
  }
}
