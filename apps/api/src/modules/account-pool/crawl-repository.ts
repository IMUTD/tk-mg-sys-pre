import type { Sql, TransactionSql } from "postgres"

import type { SecretCipher } from "../../lib/crypto"
import {
  type CrawlAttempt,
  type CrawlExportRow,
  type CrawlIssue,
  type CrawlItemStatus,
  type CrawlJob,
  type CrawlJobStatus,
  type CrawlMode,
  type CrawlOutcome,
  type CrawlSummary,
  type CrawlVideo,
  type CrawlVideoRow,
  tiktokUsername,
} from "./crawl-model"
import { listDeskAccounts, readDeskQuery } from "./desk-pool"
import { PoolError } from "./pool-model"

type QuerySql = Sql | TransactionSql

export interface CrawlRepository {
  start(groupId: string, actorId: string, poolId: string, mode: CrawlMode): Promise<CrawlJob>
  status(
    groupId: string,
    poolId: string,
  ): Promise<{ readonly job: CrawlJob | null; readonly issues: readonly CrawlIssue[] }>
  cancel(groupId: string, actorId: string, poolId: string): Promise<CrawlJob>
  exportAccounts(
    groupId: string,
    poolId: string,
  ): Promise<{ readonly name: string; readonly rows: readonly CrawlExportRow[] }>
  exportVideos(
    groupId: string,
    poolId: string,
  ): Promise<{
    readonly name: string
    readonly batches: AsyncIterable<readonly CrawlVideoRow[]>
  }>
}

const ISSUE_LIMIT = 200
const VIDEO_BATCH_ACCOUNTS = 25

type PoolHead = { id: string; key: string; filter_condition: unknown }
const findPool = async (
  sql: QuerySql,
  groupId: string,
  poolId: string,
  lock = false,
): Promise<PoolHead> => {
  const rows = await sql<PoolHead[]>`
    select id, key, filter_condition from operation_account_pool
    where id = ${poolId} and group_id = ${groupId} and deleted_at is null
    ${lock ? sql`for update` : sql``}`
  const row = rows[0]
  if (row === undefined) throw new PoolError("account_pool_not_found")
  return row
}

type LiveAccount = { id: string; identifier: string; name: string; app: string | null }
type Candidate = {
  readonly accountId: string
  readonly username: string
  readonly status: "pending" | "skipped"
  readonly note: string
}
const candidate = (account: LiveAccount): Candidate => {
  const resolved = tiktokUsername(account)
  return {
    accountId: account.id,
    username: resolved.username,
    status: resolved.ok ? "pending" : "skipped",
    note: resolved.ok ? "" : resolved.reason,
  }
}

const poolCandidates = async (
  sql: QuerySql,
  cipher: SecretCipher | undefined,
  groupId: string,
  pool: PoolHead,
): Promise<Candidate[]> => {
  const query = readDeskQuery(pool.filter_condition)
  if (query !== null) {
    const ids = (await listDeskAccounts(sql, cipher, groupId, query)).map((row) => row.id)
    const accounts = await sql<LiveAccount[]>`
      select id, identifier, name, app::text as app from operation_account
      where group_id = ${groupId} and deleted = false and id = any(${ids}::uuid[])`
    const byId = new Map(accounts.map((account) => [account.id, account]))
    return ids.flatMap((id) => {
      const account = byId.get(id)
      return account === undefined ? [] : [candidate(account)]
    })
  }
  // A snapshot keeps members after they leave; only accounts still in this group are collected.
  const members = await sql<
    {
      account_id: string
      snapshot_username: string | null
      live_id: string | null
      identifier: string | null
      name: string | null
      app: string | null
    }[]
  >`
    select m.account_id, m.snapshot->>'username' as snapshot_username, a.id as live_id,
      a.identifier, a.name, a.app::text as app
    from operation_account_pool_member m
    left join operation_account a on a.id = m.account_id and a.group_id = ${groupId}
      and a.deleted = false and a.transferred = false
    where m.pool_id = ${pool.id} order by m.position`
  return members.map((member) =>
    member.live_id === null
      ? {
          accountId: member.account_id,
          username: member.snapshot_username ?? "",
          status: "skipped",
          note: "账号已删除或已转出本分组。",
        }
      : candidate({
          id: member.account_id,
          identifier: member.identifier ?? "",
          name: member.name ?? "",
          app: member.app,
        }),
  )
}

type JobRow = {
  id: string
  status: CrawlJobStatus
  note: string
  created_at: Date
  started_at: Date | null
  finished_at: Date | null
}
const toJob = async (sql: QuerySql, row: JobRow): Promise<CrawlJob> => {
  const rows = await sql<{ status: CrawlItemStatus; total: number }[]>`
    select status, count(*)::int as total from account_pool_crawl_item
    where job_id = ${row.id} group by status`
  const counts: Record<CrawlItemStatus, number> = {
    pending: 0,
    complete: 0,
    partial: 0,
    private: 0,
    not_found: 0,
    banned: 0,
    blocked: 0,
    error: 0,
    skipped: 0,
  }
  for (const item of rows) counts[item.status] = item.total
  return {
    id: row.id,
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    total: rows.reduce((sum, item) => sum + item.total, 0),
    counts,
  }
}

type AttemptRow = {
  account_id: string
  username: string
  status: CrawlItemStatus
  note: string
  finished_at: Date | null
}
/** One row per account: its most recently finished attempt, or a pending one if none finished. */
const latestAttempts = async (sql: QuerySql, poolId: string): Promise<AttemptRow[]> =>
  sql<AttemptRow[]>`
    select distinct on (i.account_id) i.account_id, i.username, i.status, i.note, i.finished_at
    from account_pool_crawl_item i
    join account_pool_crawl_job j on j.id = i.job_id
    where j.pool_id = ${poolId}
    order by i.account_id, (i.status = 'pending'), i.finished_at desc nulls last,
      j.created_at desc`

const summaries = async (sql: QuerySql, poolId: string): Promise<Map<string, CrawlSummary>> => {
  const rows = await sql<
    {
      account_id: string
      follower: string
      following: string
      video_count: string
      collected_at: Date
      collected_videos: number
      play_total: string
      newest_plays: readonly number[]
    }[]
  >`
    select account_id, follower, following, video_count, collected_at, collected_videos,
      play_total, newest_plays
    from account_pool_crawl_result where pool_id = ${poolId}`
  return new Map(
    rows.map((row) => [
      row.account_id,
      {
        follower: Number(row.follower),
        following: Number(row.following),
        videoCount: Number(row.video_count),
        collectedAt: row.collected_at,
        collectedVideos: row.collected_videos,
        playTotal: Number(row.play_total),
        newestPlays: row.newest_plays,
      },
    ]),
  )
}

/** Accounts the pool's group still owns. Others must not leave through an export. */
const ownedAccounts = async (
  sql: QuerySql,
  groupId: string,
  ids: readonly string[],
): Promise<Set<string>> => {
  const rows = await sql<{ id: string }[]>`
    select id from operation_account
    where group_id = ${groupId} and deleted = false and transferred = false
      and id = any(${[...ids]}::uuid[])`
  return new Set(rows.map((row) => row.id))
}

export const loadPoolCrawl = async (
  sql: QuerySql,
  poolId: string,
): Promise<
  ReadonlyMap<string, { readonly attempt: CrawlAttempt; readonly data: CrawlSummary | undefined }>
> => {
  const attempts = await latestAttempts(sql, poolId)
  const data = await summaries(sql, poolId)
  return new Map(
    attempts.flatMap((row) =>
      row.status === "pending"
        ? []
        : [
            [
              row.account_id,
              { attempt: { status: row.status, note: row.note }, data: data.get(row.account_id) },
            ] as const,
          ],
    ),
  )
}

const audit = async (sql: QuerySql, actorId: string, action: string, target: string) => {
  await sql`insert into audit_event (id, actor_id, action, outcome, target)
    values (${crypto.randomUUID()}, ${actorId}, ${action}, 'allowed', ${target})`
}

export const createPostgresCrawlRepository = (
  client: Sql,
  cipher?: SecretCipher,
  options: { readonly videoBatchAccounts?: number } = {},
): CrawlRepository => ({
  start: async (groupId, actorId, poolId, mode) =>
    client.begin(async (tx) => {
      // The pool row lock serialises two people pressing start at once.
      const pool = await findPool(tx, groupId, poolId, true)
      const active = await tx`select 1 from account_pool_crawl_job
        where pool_id = ${poolId} and status in ('queued', 'running')`
      if (active.length > 0) throw new PoolError("account_pool_crawl_active")
      let candidates = await poolCandidates(tx, cipher, groupId, pool)
      if (candidates.length === 0) throw new PoolError("account_pool_empty")
      if (mode === "incomplete") {
        const done = new Set(
          (await latestAttempts(tx, poolId))
            .filter((row) => row.status === "complete")
            .map((row) => row.account_id),
        )
        candidates = candidates.filter((item) => !done.has(item.accountId))
      }
      const waiting = candidates.some((item) => item.status === "pending")
      if (mode === "incomplete" && !waiting) throw new PoolError("account_pool_crawl_nothing_to_do")
      // With nothing to collect the job is finished at once, so the skip reasons stay visible.
      const inserted = await tx<JobRow[]>`
        insert into account_pool_crawl_job
          (group_id, pool_id, created_by_user_id, status, finished_at)
        values (${groupId}, ${poolId}, ${actorId}, ${waiting ? "queued" : "done"},
          ${waiting ? null : new Date()})
        returning id, status, note, created_at, started_at, finished_at`
      const job = inserted[0]
      if (job === undefined) throw new Error("Crawl job insert returned no record")
      const finishedAt = new Date()
      const items = candidates.map((item, index) => ({
        job_id: job.id,
        account_id: item.accountId,
        position: index + 1,
        username: item.username,
        status: item.status,
        note: item.note,
        finished_at: item.status === "skipped" ? finishedAt : null,
      }))
      await tx`insert into account_pool_crawl_item ${tx(items)}`
      await audit(tx, actorId, "account-pool.crawl.start", `account-pool:${poolId}`)
      return toJob(tx, job)
    }),
  status: async (groupId, poolId) => {
    await findPool(client, groupId, poolId)
    const rows = await client<JobRow[]>`
      select id, status, note, created_at, started_at, finished_at from account_pool_crawl_job
      where pool_id = ${poolId} order by created_at desc, id desc limit 1`
    const row = rows[0]
    if (row === undefined) return { job: null, issues: [] }
    const issues = await client<
      { account_id: string; username: string; status: CrawlOutcome; note: string }[]
    >`
      select account_id, username, status, note from account_pool_crawl_item
      where job_id = ${row.id} and status not in ('pending', 'complete')
      order by position limit ${ISSUE_LIMIT}`
    return {
      job: await toJob(client, row),
      issues: issues.map((item) => ({
        accountId: item.account_id,
        username: item.username,
        status: item.status,
        note: item.note,
      })),
    }
  },
  cancel: async (groupId, actorId, poolId) =>
    client.begin(async (tx) => {
      await findPool(tx, groupId, poolId, true)
      const rows = await tx<JobRow[]>`
        update account_pool_crawl_job set status = 'cancelled', finished_at = now()
        where pool_id = ${poolId} and status in ('queued', 'running')
        returning id, status, note, created_at, started_at, finished_at`
      const row = rows[0]
      if (row === undefined) throw new PoolError("account_pool_crawl_not_active")
      await audit(tx, actorId, "account-pool.crawl.cancel", `account-pool:${poolId}`)
      return toJob(tx, row)
    }),
  exportAccounts: async (groupId, poolId) => {
    const pool = await findPool(client, groupId, poolId)
    const attempts = await latestAttempts(client, poolId)
    const data = await summaries(client, poolId)
    const owned = await ownedAccounts(
      client,
      groupId,
      attempts.map((row) => row.account_id),
    )
    return {
      name: pool.key,
      rows: attempts
        .filter((row) => owned.has(row.account_id))
        .map(
          (row): CrawlExportRow => ({
            username: row.username,
            status: row.status,
            note: row.note,
            data: data.get(row.account_id),
            attemptedAt: row.finished_at,
          }),
        )
        .sort((left, right) => left.username.localeCompare(right.username)),
    }
  },
  exportVideos: async (groupId, poolId) => {
    const pool = await findPool(client, groupId, poolId)
    const ids = (
      await client<{ account_id: string }[]>`
        select r.account_id from account_pool_crawl_result r
        join operation_account a on a.id = r.account_id and a.group_id = ${groupId}
          and a.deleted = false and a.transferred = false
        where r.pool_id = ${poolId} order by r.username, r.account_id`
    ).map((row) => row.account_id)
    const size = options.videoBatchAccounts ?? VIDEO_BATCH_ACCOUNTS
    async function* batches(): AsyncGenerator<readonly CrawlVideoRow[]> {
      for (let start = 0; start < ids.length; start += size) {
        const rows = await client<
          { username: string; videos: readonly CrawlVideo[]; collected_at: Date }[]
        >`
          select username, videos, collected_at from account_pool_crawl_result
          where pool_id = ${poolId} and account_id = any(${ids.slice(start, start + size)}::uuid[])
          order by username, account_id`
        yield rows.map((row) => ({
          username: row.username,
          collectedAt: row.collected_at,
          videos: row.videos,
        }))
      }
    }
    return { name: pool.key, batches: batches() }
  },
})
