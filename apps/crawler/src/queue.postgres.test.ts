import { afterEach, describe, expect, it } from "bun:test"
import {
  createMigratedTestDatabase,
  hasConfiguredTestDatabase,
  type MigratedTestDatabase,
} from "../../api/src/db/test-database"
// The queue is the contract between the API and this process, so test it against the real API code.
import { createPostgresCrawlRepository } from "../../api/src/modules/account-pool/crawl-repository"
import {
  PoolSourceFilterSchema,
  PoolWriteSchema,
} from "../../api/src/modules/account-pool/pool-model"
import { createPostgresPoolRepository } from "../../api/src/modules/account-pool/pool-repository"
import { createPostgresCrawlQueue } from "./queue"
import { Result } from "./scraper/model"

const databaseTest = hasConfiguredTestDatabase ? it : it.skip
const groupId = "11111111-1111-4111-8111-111111111111"
const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
let database: MigratedTestDatabase | null = null
afterEach(async () => {
  await database?.close()
  database = null
})

const setup = async () => {
  database = await createMigratedTestDatabase()
  const sql = database.client
  await sql`insert into access_group(id,name) values (${groupId},'Queue')`
  await sql`insert into app_user(id,email,password_hash,role) values
    (${actorId},'queue.integration@example.test','unused','administrator')`
  for (const name of ["alice", "bob"])
    await sql`insert into operation_account
      (id,group_id,name,identifier,encrypted_secret,backup_type,app)
      values (${crypto.randomUUID()},${groupId},'fixture',${name},'x','private_cloud','tiktok')`
  const pools = createPostgresPoolRepository(sql)
  const pool = await pools.create(
    groupId,
    actorId,
    PoolWriteSchema.parse({
      filter: PoolSourceFilterSchema.parse({ backType: "3" }),
      key: "queue",
    }),
  )
  const crawls = createPostgresCrawlRepository(sql)
  const job = await crawls.start(groupId, actorId, pool.id, "all")
  const queue = createPostgresCrawlQueue(sql, crypto.randomUUID())
  return { sql, pools, pool, crawls, job, queue }
}

const result = (
  username: string,
  status: string,
  videos: readonly number[] | null,
  videoCount = 2,
  collectedAt = "2026-11-28T01:00:00.000Z",
) =>
  Result.parse({
    username,
    status,
    note: `${status} note`,
    collectedAt,
    profile:
      videos === null
        ? null
        : { username, secUid: "s", following: 1, followers: 77, videoCount, private: false },
    videos: (videos ?? []).map((views, index) => ({
      username,
      id: String(index + 1),
      views,
      title: "t",
      publishedAt: null,
      collectedAt,
    })),
  })

describe("crawl queue PostgreSQL", () => {
  databaseTest("hands a queued job to one runner and walks its items in order", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    expect(claimed).toEqual({ id: env.job.id, poolId: env.pool.id })
    expect(await createPostgresCrawlQueue(env.sql, crypto.randomUUID()).claim()).toBeNull()
    if (claimed === null) throw new Error("unclaimed")
    const first = await env.queue.nextItem(claimed.id)
    expect(first).not.toBeNull()
    if (first === null) throw new Error("no item")
    await env.queue.save(claimed, first, result(first.username, "complete", [4, 5]))
    const second = await env.queue.nextItem(claimed.id)
    expect(second?.accountId).not.toBe(first.accountId)
    // Not done while an account is still pending.
    await env.queue.complete(claimed.id)
    expect((await env.crawls.status(groupId, env.pool.id)).job?.status).toBe("running")
    if (second === null) throw new Error("no item")
    await env.queue.save(claimed, second, result(second.username, "not_found", null))
    expect(await env.queue.nextItem(claimed.id)).toBeNull()
    await env.queue.complete(claimed.id)
    const status = await env.crawls.status(groupId, env.pool.id)
    expect(status.job).toMatchObject({ status: "done", counts: { complete: 1, not_found: 1 } })
    const details = await env.pools.details(groupId, env.pool.id)
    expect(details.accounts.find((item) => item.id === first.accountId)).toMatchObject({
      follower: 77,
      playTotal: 9,
    })
  })

  databaseTest("keeps counts when videos are blocked, and keeps earlier videos", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    await env.queue.save(claimed, item, result(item.username, "complete", [4, 5]))
    await env.sql`update account_pool_crawl_item set status = 'pending' where job_id = ${claimed.id}
      and account_id = ${item.accountId}`
    await env.queue.save(
      claimed,
      item,
      result(item.username, "blocked", [], 3, "2026-11-29T01:00:00.000Z"),
    )
    const rows = await env.sql<
      {
        video_count: string
        videos: { views: number; collectedAt: string }[]
        collected_at: Date
      }[]
    >`select video_count, videos, collected_at from account_pool_crawl_result`
    expect(Number(rows[0]?.video_count)).toBe(3)
    expect(rows[0]?.collected_at.toISOString()).toBe("2026-11-29T01:00:00.000Z")
    expect(rows[0]?.videos.map((video) => [video.views, video.collectedAt])).toEqual([
      [4, "2026-11-28T01:00:00.000Z"],
      [5, "2026-11-28T01:00:00.000Z"],
    ])
    const exported = await env.crawls.exportAccounts(groupId, env.pool.id)
    expect(exported.rows.find((row) => row.data !== undefined)?.status).toBe("blocked")
  })

  databaseTest("stops handing out items once cancelled, but keeps the one in flight", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    await env.crawls.cancel(groupId, actorId, env.pool.id)
    await env.queue.save(claimed, item, result(item.username, "complete", [1]))
    expect(await env.queue.nextItem(claimed.id)).toBeNull()
    await env.queue.complete(claimed.id)
    expect((await env.crawls.status(groupId, env.pool.id)).job).toMatchObject({
      status: "cancelled",
      counts: { complete: 1, pending: 1 },
    })
  })

  databaseTest("takes over a job whose runner went silent and ignores the old one", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    await env.sql`update account_pool_crawl_job set heartbeat_at = now() - interval '10 minutes'`
    const successor = createPostgresCrawlQueue(env.sql, crypto.randomUUID())
    expect(await successor.claim()).toEqual(claimed)
    await env.queue.save(claimed, item, result(item.username, "complete", [1]))
    expect((await successor.nextItem(claimed.id))?.accountId).toBe(item.accountId)
    expect(await env.queue.nextItem(claimed.id)).toBeNull()
  })

  databaseTest("releases a job on shutdown and records a failure with its reason", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    await env.queue.release(claimed.id)
    expect((await env.crawls.status(groupId, env.pool.id)).job?.status).toBe("queued")
    expect(await env.queue.claim()).toEqual(claimed)
    await env.queue.fail(claimed.id, "无法启动浏览器。")
    expect((await env.crawls.status(groupId, env.pool.id)).job).toMatchObject({
      status: "failed",
      note: "无法启动浏览器。",
    })
  })

  databaseTest("stores text PostgreSQL would otherwise reject", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    const broken = result(item.username, "complete", [4])
    const video = broken.videos[0]
    if (video === undefined) throw new Error("no video")
    // A NUL character and half of an emoji both fail a jsonb insert.
    await env.queue.save(claimed, item, {
      ...broken,
      videos: [{ ...video, title: "a\u0000b\ud83d" }],
    })
    const rows = await env.sql<{ videos: { title: string }[] }[]>`
      select videos from account_pool_crawl_result`
    expect(rows[0]?.videos[0]?.title).toBe("ab�")
  })

  databaseTest("merges a partial re-read and lets a complete read replace the list", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    const rerun = async (next: ReturnType<typeof result>) => {
      await env.sql`update account_pool_crawl_item set status = 'pending'
        where job_id = ${claimed.id} and account_id = ${item.accountId}`
      await env.queue.save(claimed, item, next)
      const rows = await env.sql<
        {
          videos: { id: string; views: number; collectedAt: string }[]
          collected_videos: number
          play_total: string
          newest_plays: number[]
        }[]
      >`select videos, collected_videos, play_total, newest_plays from account_pool_crawl_result`
      const row = rows[0]
      if (row === undefined) throw new Error("no result")
      return {
        videos: row.videos
          .map((video) => [video.id, video.views, video.collectedAt.slice(0, 10)])
          .sort(),
        count: row.collected_videos,
        total: Number(row.play_total),
        newest: row.newest_plays.length,
      }
    }
    await env.queue.save(claimed, item, result(item.username, "complete", [4, 5, 6, 7], 4))
    expect(
      await rerun(result(item.username, "blocked", [40], 4, "2026-11-29T01:00:00.000Z")),
    ).toEqual({
      videos: [
        ["1", 40, "2026-11-29"],
        ["2", 5, "2026-11-28"],
        ["3", 6, "2026-11-28"],
        ["4", 7, "2026-11-28"],
      ],
      count: 4,
      total: 58,
      newest: 3,
    })
    expect(
      await rerun(result(item.username, "complete", [9], 1, "2026-11-30T01:00:00.000Z")),
    ).toEqual({ videos: [["1", 9, "2026-11-30"]], count: 1, total: 9, newest: 1 })
  })

  databaseTest("ranks the newest videos by publish time for the pool pages", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    const base = result(item.username, "complete", [1, 2, 3, 4], 4)
    const months = ["01", "04", "02", "03"]
    await env.queue.save(claimed, item, {
      ...base,
      videos: base.videos.map((video, index) => ({
        ...video,
        publishedAt: `2026-${months[index]}-01T00:00:00.000Z`,
      })),
    })
    const details = await env.pools.details(groupId, env.pool.id)
    expect(details.accounts.find((row) => row.id === item.accountId)).toMatchObject({
      playTotal: 10,
      videoPlays: [2, 4, 3],
    })
  })

  databaseTest("gives up on an account that keeps taking the crawler down", async () => {
    const env = await setup()
    let claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const first = await env.queue.nextItem(claimed.id)
    if (first === null) throw new Error("no item")
    let successor = env.queue
    for (let takeover = 1; takeover <= 3; takeover++) {
      expect((await successor.nextItem(claimed.id))?.accountId).toBe(first.accountId)
      await successor.begin(claimed.id, first)
      await env.sql`update account_pool_crawl_job set heartbeat_at = now() - interval '10 minutes'`
      successor = createPostgresCrawlQueue(env.sql, crypto.randomUUID())
      claimed = await successor.claim()
      if (claimed === null) throw new Error("unclaimed")
    }
    expect((await successor.nextItem(claimed.id))?.accountId).not.toBe(first.accountId)
    const status = await env.crawls.status(groupId, env.pool.id)
    expect(status.job?.counts).toMatchObject({ error: 1, pending: 1 })
    expect(status.issues[0]?.note).toBe("采集多次异常中断，已跳过该账号。")
  })

  databaseTest("never charges an account the crawler had not started", async () => {
    const env = await setup()
    let claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const first = await env.queue.nextItem(claimed.id)
    if (first === null) throw new Error("no item")
    // The runner looks at the next account before pausing; dying then must not count.
    for (let takeover = 1; takeover <= 5; takeover++) {
      await env.sql`update account_pool_crawl_job set heartbeat_at = now() - interval '10 minutes'`
      claimed = await createPostgresCrawlQueue(env.sql, crypto.randomUUID()).claim()
      if (claimed === null) throw new Error("unclaimed")
    }
    expect((await env.crawls.status(groupId, env.pool.id)).job?.counts.pending).toBe(2)
  })

  databaseTest("calls a complete read with no videos partial and keeps earlier ones", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    await env.queue.save(claimed, item, result(item.username, "partial", [4, 5], 8))
    await env.sql`update account_pool_crawl_item set status = 'pending'
      where job_id = ${claimed.id} and account_id = ${item.accountId}`
    await env.queue.save(claimed, item, result(item.username, "complete", [], 8))
    const status = await env.crawls.status(groupId, env.pool.id)
    expect(status.issues).toMatchObject([{ status: "partial" }])
    expect(status.issues[0]?.note).toContain("视频列表为空")
    const rows = await env.sql<{ collected_videos: number }[]>`
      select collected_videos from account_pool_crawl_result`
    expect(rows[0]?.collected_videos).toBe(2)
  })

  databaseTest("does not count a clean shutdown against an account", async () => {
    const env = await setup()
    for (let restart = 1; restart <= 5; restart++) {
      const claimed = await env.queue.claim()
      if (claimed === null) throw new Error("unclaimed")
      await env.queue.release(claimed.id)
    }
    expect((await env.crawls.status(groupId, env.pool.id)).job?.counts.pending).toBe(2)
  })

  databaseTest("skips an account that left the group after the job was queued", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const first = await env.queue.nextItem(claimed.id)
    if (first === null) throw new Error("no item")
    await env.sql`update operation_account set deleted = true where id = ${first.accountId}`
    const second = await env.queue.nextItem(claimed.id)
    expect(second?.accountId).not.toBe(first.accountId)
    if (second === null) throw new Error("no item")
    // Marked as transferred out, which the account pool already treats as gone.
    await env.sql`update operation_account set transferred = true where id = ${second.accountId}`
    expect(await env.queue.nextItem(claimed.id)).toBeNull()
    const status = await env.crawls.status(groupId, env.pool.id)
    expect(status.issues).toMatchObject([
      { status: "skipped", note: "账号已删除或已转出本分组。" },
      { status: "skipped", note: "账号已删除或已转出本分组。" },
    ])
  })

  databaseTest("records a banned account", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    await env.queue.save(claimed, item, result(item.username, "banned", null))
    const status = await env.crawls.status(groupId, env.pool.id)
    expect(status.job?.counts).toMatchObject({ banned: 1, pending: 1 })
    expect(status.issues).toMatchObject([{ status: "banned" }])
  })

  databaseTest("records why an account's result was given up", async () => {
    const env = await setup()
    const claimed = await env.queue.claim()
    if (claimed === null) throw new Error("unclaimed")
    const item = await env.queue.nextItem(claimed.id)
    if (item === null) throw new Error("no item")
    await env.queue.abandon(claimed.id, item, "采集结果无法保存。")
    expect((await env.crawls.status(groupId, env.pool.id)).issues).toMatchObject([
      { status: "error", note: "采集结果无法保存。" },
    ])
  })
})
