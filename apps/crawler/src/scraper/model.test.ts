import { describe, expect, it } from "bun:test"
import { completion, DataError, parseProfile, parseVideo, readHydration, Username } from "./model"

const alice = Username.parse("alice")
const user = { uniqueId: "Alice", secUid: "sec-alice" }
const stats = { followingCount: 3, followerCount: 20, videoCount: 2 }
const collectedAt = "2026-11-28T00:00:00.000Z"
const statusOf = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    if (error instanceof DataError) return error.status
    throw error
  }
  return "no-error"
}

describe("parseProfile", () => {
  it("prefers statsV2, whose counts arrive as strings", () => {
    const profile = parseProfile(
      {
        user,
        stats,
        statsV2: { followingCount: "4", followerCount: "9000000000", videoCount: "7" },
      },
      alice,
    )
    expect(profile).toMatchObject({ following: 4, followers: 9_000_000_000, videoCount: 7 })
  })

  it("reports partial instead of treating missing counts as zero", () => {
    expect(statusOf(() => parseProfile({ user, stats: { followerCount: 1 } }, alice))).toBe(
      "partial",
    )
  })

  it("rejects data that belongs to another account", () => {
    expect(statusOf(() => parseProfile({ user, stats }, Username.parse("bob")))).toBe("error")
  })
})

describe("parseVideo", () => {
  const video = {
    id: "123",
    desc: "clip",
    createTime: 1_700_000_000,
    author: { uniqueId: "alice" },
    stats: { playCount: 55 },
  }

  it("keeps views, title and publish time", () => {
    expect(parseVideo(video, alice, collectedAt)).toEqual({
      username: alice,
      id: "123",
      views: 55,
      title: "clip",
      publishedAt: "2023-11-14T22:13:20.000Z",
      collectedAt,
    } as never)
  })

  it("drops videos from other authors and videos without a play count", () => {
    expect(parseVideo({ ...video, author: "bob" }, alice, collectedAt)).toBeUndefined()
    expect(parseVideo({ ...video, stats: {} }, alice, collectedAt)).toBeUndefined()
  })
})

describe("readHydration", () => {
  const detail = (value: Record<string, unknown>) =>
    JSON.stringify({ __DEFAULT_SCOPE__: { "webapp.user-detail": value } })

  it("reads the current page format with inline videos", () => {
    const parsed = readHydration(
      detail({ userInfo: { user, stats, itemList: [{ id: "1" }] }, itemList: [{ id: "2" }] }),
      alice,
    )
    expect(parsed.profile.followers).toBe(20)
    expect(parsed.items).toEqual([{ id: "1" }, { id: "2" }])
  })

  it("reads the legacy SIGI_STATE format", () => {
    const parsed = readHydration(
      JSON.stringify({
        UserModule: { users: { alice: user }, stats: { Alice: stats } },
        ItemModule: { "1": { id: "1" } },
      }),
      alice,
    )
    expect(parsed.profile.following).toBe(3)
    expect(parsed.items).toEqual([{ id: "1" }])
  })

  it("maps platform status codes to not_found and private", () => {
    expect(statusOf(() => readHydration(detail({ statusCode: 10202 }), alice))).toBe("not_found")
    expect(statusOf(() => readHydration(detail({ statusCode: 10222 }), alice))).toBe("private")
  })

  it("reports TikTok's banned code as banned, and says what else it can mean", () => {
    // What TikTok serves today for a profile it will not show: no userInfo, code 10221.
    const page = detail({ statusCode: 10221, statusMsg: "", needFix: false })
    expect(statusOf(() => readHydration(page, alice))).toBe("banned")
    expect(() => readHydration(page, alice)).toThrow("注销或改了用户名")
  })
})

describe("completion", () => {
  const profile = parseProfile({ user, stats }, alice)

  it("is complete when the list ended or the count matches", () => {
    expect(completion(profile, [], true, 0)).toBe(true)
    expect(completion(profile, [{} as never, {} as never], false, 0)).toBe(true)
    expect(completion(profile, [{} as never], false, 0)).toBe(false)
  })

  it("is never complete with unparsed videos or a private account", () => {
    expect(completion(profile, [], true, 1)).toBe(false)
    expect(completion({ ...profile, private: true }, [], true, 0)).toBe(false)
  })
})
