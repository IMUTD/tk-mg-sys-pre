import { afterAll, describe, expect, it } from "bun:test"
import { ApiKey, SadCaptcha } from "./sadcaptcha"

// A local stand-in for the paid solver. No real service is contacted.
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith("/puzzle")) return Response.json({ slideXProportion: 0.5 })
    if (url.pathname.endsWith("/license/credits")) return Response.json({ credits: 7 })
    return new Response("no", { status: 402 })
  },
})
afterAll(() => server.stop(true))

const client = (maxCalls: number) =>
  new SadCaptcha(
    ApiKey.parse("secret-key"),
    maxCalls,
    new URL(`http://127.0.0.1:${server.port}/api/v1/`),
  )
const puzzle = { kind: "puzzle", puzzleImageB64: "a", pieceImageB64: "b" } as const
const signal = () => AbortSignal.timeout(5000)
const failure = async (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => "resolved",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  )

describe("SadCaptcha", () => {
  it("returns the solution and the remaining credits", async () => {
    expect(await client(2).solve(puzzle, signal())).toEqual({ kind: "slide", proportion: 0.5 })
    expect(await client(2).credits(signal())).toBe(7)
  })

  it("stops at the call cap", async () => {
    const limited = client(1)
    await limited.solve(puzzle, signal())
    expect(limited.remaining).toBe(0)
    expect(await failure(limited.solve(puzzle, signal()))).toContain("调用上限")
  })

  it("reports service errors without leaking the licence key", async () => {
    const message = await failure(client(2).solve({ kind: "shapes", imageB64: "a" }, signal()))
    expect(message).toContain("402")
    expect(message).not.toContain("secret-key")
  })
})
