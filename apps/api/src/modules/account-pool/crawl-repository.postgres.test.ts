import { afterEach, describe, expect, it } from "bun:test"
import {
  createMigratedTestDatabase,
  hasConfiguredTestDatabase,
  type MigratedTestDatabase,
} from "../../db/test-database"
import { createPostgresCrawlRepository } from "./crawl-repository"
import { DeskPoolQuerySchema, PoolSourceFilterSchema, PoolWriteSchema } from "./pool-model"
import { createPostgresPoolRepository } from "./pool-repository"

const databaseTest = hasConfiguredTestDatabase ? it : it.skip
const groupId = "11111111-1111-4111-8111-111111111111"
const otherGroup = "22222222-2222-4222-8222-222222222222"
const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
let database: MigratedTestDatabase | null = null
afterEach(async () => {
  await database?.close()
  database = null
})

const setup = async () => {
  database = await createMigratedTestDatabase()
  const sql = database.client
  await sql`insert into access_group(id,name) values (${groupId},'Crawl'),(${otherGroup},'Other')`
  await sql`insert into app_user(id,email,password_hash,role) values
    (${actorId},'crawl.integration@example.test','unused','administrator')`
  const add = async (identifier: string, app: string | null = "tiktok", group = groupId) => {
    const id = crypto.randomUUID()
    await sql`insert into operation_account
      (id,group_id,name,identifier,encrypted_secret,backup_type,app,follower)
      values (${id},${group},'fixture',${identifier},'fixture-ciphertext','private_cloud',
        ${app}::operation_account_app, 3)`
    return id
  }
  const ids = {
    alice: await add("alice"),
    bob: await add("bob"),
    mail: await add("someone@example.test"),
    tube: await add("tube", "youtube"),
    foreign: await add("foreign", "tiktok", otherGroup),
  }
  const pools = createPostgresPoolRepository(sql)
  const snapshot = () =>
    pools.create(
      groupId,
      actorId,
      PoolWriteSchema.parse({
        filter: PoolSourceFilterSchema.parse({ backType: "3" }),
        key: "snapshot",
      }),
    )
  return { sql, ids, pools, snapshot, crawls: createPostgresCrawlRepository(sql) }
}

// Stands in for the crawler process, which writes the same rows.
const finish = async (
  env: Awaited<ReturnType<typeof setup>>,
  jobId: string,
  poolId: string,
  accountId: string,
  status: string,
  capture?: { follower: number; views: readonly number[] },
) => {
  await env.sql`update account_pool_crawl_item set status = ${status}, note = 'done',
    finished_at = clock_timestamp() where job_id = ${jobId} and account_id = ${accountId}`
  if (capture === undefined) return
  const videos = capture.views.map((views, index) => ({
    id: String(index + 1),
    views,
    title: "t",
    // Later entries are older, so "newest first" is visibly not insertion order.
    publishedAt: `2026-0${9 - index}-01T00:00:00.000Z`,
  }))
  const total = capture.views.reduce((sum, views) => sum + views, 0)
  await env.sql`insert into account_pool_crawl_result
    (pool_id, account_id, job_id, username, follower, following, video_count, videos,
      collected_videos, play_total, newest_plays, collected_at)
    values (${poolId}, ${accountId}, ${jobId}, 'x', ${capture.follower}, 9, ${videos.length},
      ${env.sql.json(videos)}, ${videos.length}, ${total},
      ${env.sql.json(capture.views.slice(0, 3))}, now())
    on conflict (pool_id, account_id) do update set follower = excluded.follower,
      videos = excluded.videos, collected_videos = excluded.collected_videos,
      play_total = excluded.play_total, newest_plays = excluded.newest_plays,
      job_id = excluded.job_id`
}
const videoRows = async (env: Awaited<ReturnType<typeof setup>>, poolId: string) => {
  const exported = await env.crawls.exportVideos(groupId, poolId)
  const batches = []
  for await (const batch of exported.batches) batches.push(batch)
  return batches
}
const finishJob = async (env: Awaited<ReturnType<typeof setup>>, jobId: string) => {
  await env.sql`update account_pool_crawl_job set status = 'done', finished_at = now()
    where id = ${jobId}`
}
const itemsOf = async (env: Awaited<ReturnType<typeof setup>>, jobId: string) =>
  Array.from(
    await env.sql<{ username: string; status: string; note: string }[]>`
      select username, status, note from account_pool_crawl_item where job_id = ${jobId}
      order by username`,
  )

describe("account pool crawl PostgreSQL", () => {
  databaseTest("queues every crawlable member and explains each skipped one", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    expect(job).toMatchObject({ status: "queued", total: 4, counts: { pending: 2, skipped: 2 } })
    expect(await itemsOf(env, job.id)).toEqual([
      { username: "alice", status: "pending", note: "" },
      { username: "bob", status: "pending", note: "" },
      { username: "someone@example.test", status: "skipped", note: "账号字段不是 TikTok 用户名。" },
      { username: "tube", status: "skipped", note: "不是 TikTok 账号。" },
    ])
    const audit = await env.sql`select 1 from audit_event where action = 'account-pool.crawl.start'`
    expect(audit).toHaveLength(1)
  })

  databaseTest("skips snapshot members that left the group", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    await env.sql`update operation_account set group_id = ${otherGroup} where id = ${env.ids.bob}`
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    expect((await itemsOf(env, job.id)).find((item) => item.username === "bob")).toEqual({
      username: "bob",
      status: "skipped",
      note: "账号已删除或已转出本分组。",
    })
  })

  databaseTest("resolves a filter pool at the moment the crawl starts", async () => {
    const env = await setup()
    const pool = await env.pools.createDesk(groupId, actorId, {
      name: "live",
      query: DeskPoolQuerySchema.parse({ app: "tiktok" }),
    })
    await env.sql`update operation_account set deleted = true where id = ${env.ids.bob}`
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    expect((await itemsOf(env, job.id)).map((item) => item.username)).toEqual([
      "alice",
      "someone@example.test",
    ])
  })

  databaseTest("allows one active crawl per pool and hides other groups' pools", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    await env.crawls.start(groupId, actorId, pool.id, "all")
    await expect(env.crawls.start(groupId, actorId, pool.id, "all")).rejects.toMatchObject({
      code: "account_pool_crawl_active",
    })
    for (const run of [
      () => env.crawls.start(otherGroup, actorId, pool.id, "all"),
      () => env.crawls.status(otherGroup, pool.id),
      () => env.crawls.cancel(otherGroup, actorId, pool.id),
      () => env.crawls.exportAccounts(otherGroup, pool.id),
      () => env.crawls.exportVideos(otherGroup, pool.id),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: "account_pool_not_found" })
    }
  })

  databaseTest("cancels the active crawl and then allows a new one", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    expect((await env.crawls.status(groupId, pool.id)).job).toBeNull()
    await env.crawls.start(groupId, actorId, pool.id, "all")
    expect((await env.crawls.cancel(groupId, actorId, pool.id)).status).toBe("cancelled")
    await expect(env.crawls.cancel(groupId, actorId, pool.id)).rejects.toMatchObject({
      code: "account_pool_crawl_not_active",
    })
    expect((await env.crawls.start(groupId, actorId, pool.id, "all")).status).toBe("queued")
  })

  databaseTest("re-crawls only accounts whose latest attempt was not complete", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    const first = await env.crawls.start(groupId, actorId, pool.id, "all")
    await finish(env, first.id, pool.id, env.ids.alice, "complete", { follower: 8, views: [1] })
    await finish(env, first.id, pool.id, env.ids.bob, "blocked")
    await finishJob(env, first.id)
    const second = await env.crawls.start(groupId, actorId, pool.id, "incomplete")
    const pending = (await itemsOf(env, second.id)).filter((item) => item.status === "pending")
    expect(pending.map((item) => item.username)).toEqual(["bob"])
    await finish(env, second.id, pool.id, env.ids.bob, "complete", { follower: 2, views: [] })
    await finishJob(env, second.id)
    // Only skipped accounts remain, so there is nothing to send to the crawler.
    await expect(env.crawls.start(groupId, actorId, pool.id, "incomplete")).rejects.toMatchObject({
      code: "account_pool_crawl_nothing_to_do",
    })
  })

  databaseTest("overlays pool details without touching the account records", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    await finish(env, job.id, pool.id, env.ids.alice, "complete", {
      follower: 900,
      views: [5, 6, 7, 8],
    })
    await finish(env, job.id, pool.id, env.ids.bob, "not_found")
    const details = await env.pools.details(groupId, pool.id)
    const find = (id: string) => details.accounts.find((item) => item.id === id)
    expect(find(env.ids.alice)).toMatchObject({
      follower: 900,
      following: 9,
      playTotal: 26,
      videoPlays: [5, 6, 7],
      statisticsState: "stored",
      crawl: { status: "complete", hasData: true, playsKnown: true },
    })
    expect(find(env.ids.bob)).toMatchObject({
      follower: 3,
      crawl: { status: "not_found", hasData: false },
    })
    // A queued item that has not finished must not appear as an outcome.
    await finishJob(env, job.id)
    await env.crawls.start(groupId, actorId, pool.id, "all")
    const again = await env.pools.details(groupId, pool.id)
    expect(again.accounts.find((item) => item.id === env.ids.alice)?.crawl?.status).toBe("complete")
    const stored = await env.sql<{ follower: string }[]>`
      select follower from operation_account where id = ${env.ids.alice}`
    expect(Number(stored[0]?.follower)).toBe(3)
  })

  databaseTest("reports issues and exports the latest capture per account", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    await finish(env, job.id, pool.id, env.ids.alice, "complete", { follower: 900, views: [5] })
    await finish(env, job.id, pool.id, env.ids.bob, "banned")
    const status = await env.crawls.status(groupId, pool.id)
    expect(status.job?.counts).toMatchObject({ complete: 1, banned: 1, skipped: 2, pending: 0 })
    expect(status.issues.map((item) => item.status).sort()).toEqual([
      "banned",
      "skipped",
      "skipped",
    ])
    const exported = await env.crawls.exportAccounts(groupId, pool.id)
    expect(exported.name).toBe("snapshot")
    expect(exported.rows).toHaveLength(4)
    expect(exported.rows.find((row) => row.data !== undefined)?.data).toMatchObject({
      follower: 900,
      collectedVideos: 1,
    })
    expect((await videoRows(env, pool.id)).flat()).toMatchObject([{ videos: [{ views: 5 }] }])
  })

  databaseTest("stops exporting an account once it leaves the group", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    await finish(env, job.id, pool.id, env.ids.alice, "complete", { follower: 1, views: [1] })
    await finish(env, job.id, pool.id, env.ids.bob, "complete", { follower: 2, views: [2] })
    await env.sql`update operation_account set group_id = ${otherGroup} where id = ${env.ids.bob}`
    const accounts = await env.crawls.exportAccounts(groupId, pool.id)
    expect(accounts.rows.map((row) => row.data?.follower).filter(Boolean)).toEqual([1])
    expect(accounts.rows).toHaveLength(3)
    expect((await videoRows(env, pool.id)).flat()).toHaveLength(1)
    await env.sql`update operation_account set transferred = true where id = ${env.ids.alice}`
    expect((await env.crawls.exportAccounts(groupId, pool.id)).rows).toHaveLength(2)
    expect((await videoRows(env, pool.id)).flat()).toHaveLength(0)
  })

  databaseTest("exports videos a limited number of accounts at a time", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    await finish(env, job.id, pool.id, env.ids.alice, "complete", { follower: 1, views: [1] })
    await finish(env, job.id, pool.id, env.ids.bob, "complete", { follower: 2, views: [2] })
    const small = createPostgresCrawlRepository(env.sql, undefined, { videoBatchAccounts: 1 })
    const batches = []
    for await (const batch of (await small.exportVideos(groupId, pool.id)).batches)
      batches.push(batch)
    expect(batches.map((batch) => batch.length)).toEqual([1, 1])
  })

  databaseTest("cancels the crawl when its pool is deleted", async () => {
    const env = await setup()
    const pool = await env.snapshot()
    const job = await env.crawls.start(groupId, actorId, pool.id, "all")
    await env.pools.remove(groupId, actorId, [pool.id])
    const rows = await env.sql<{ status: string }[]>`
      select status from account_pool_crawl_job where id = ${job.id}`
    expect(rows[0]?.status).toBe("cancelled")
  })
})
