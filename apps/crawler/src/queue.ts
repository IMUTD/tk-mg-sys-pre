import type { Sql } from "postgres"
import type { Result, Video } from "./scraper/model"

export type QueueJob = { readonly id: string; readonly poolId: string }
export type QueueItem = { readonly accountId: string; readonly username: string }
export interface CrawlQueue {
  claim(): Promise<QueueJob | null>
  heartbeat(jobId: string): Promise<void>
  /** Records that collection of this account starts now, so a crash can be charged to it. */
  begin(jobId: string, item: QueueItem): Promise<void>
  /** Null once nothing is pending, or the job was cancelled or taken over. */
  nextItem(jobId: string): Promise<QueueItem | null>
  save(job: QueueJob, item: QueueItem, result: Result): Promise<void>
  /** Ends one account that cannot be recorded, so it is not collected again and again. */
  abandon(jobId: string, item: QueueItem, note: string): Promise<void>
  complete(jobId: string): Promise<void>
  fail(jobId: string, note: string): Promise<void>
  release(jobId: string): Promise<void>
}

const STALE_AFTER_SECONDS = 120
const MAX_TAKEOVERS_PER_ACCOUNT = 3
const NEWEST_SHOWN = 3
const GAVE_UP = "采集多次异常中断，已跳过该账号。"
const LEFT_GROUP = "账号已删除或已转出本分组。"

type StoredVideo = Pick<Video, "id" | "views" | "title" | "publishedAt" | "collectedAt">

// PostgreSQL refuses NUL characters and unpaired surrogates, and titles can hold either.
const storable = (text: string): string => text.toWellFormed().replaceAll("\u0000", "")

/** Newly read videos win; those only an earlier read saw are kept with their own time. */
const mergeVideos = (
  earlier: readonly StoredVideo[],
  fresh: readonly StoredVideo[],
): StoredVideo[] => {
  const seen = new Set(fresh.map((video) => video.id))
  return [...fresh, ...earlier.filter((video) => !seen.has(video.id))]
}

const newestViews = (videos: readonly StoredVideo[]): number[] =>
  [...videos]
    .sort((left, right) => (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""))
    .slice(0, NEWEST_SHOWN)
    .map((video) => video.views)

export const createPostgresCrawlQueue = (client: Sql, runnerId: string): CrawlQueue => ({
  claim: async () =>
    client.begin(async (tx) => {
      const waiting = await tx<{ id: string; pool_id: string; status: string }[]>`
        select id, pool_id, status from account_pool_crawl_job
        where status = 'queued' or (status = 'running'
          and heartbeat_at < now() - make_interval(secs => ${STALE_AFTER_SECONDS}))
        order by created_at, id limit 1 for update skip locked`
      const row = waiting[0]
      if (row === undefined) return null
      if (row.status === "running") {
        // The previous runner went silent. An account it started this often without finishing
        // is what keeps taking the process down; without a limit it would be retried forever.
        await tx`update account_pool_crawl_item
          set status = 'error', note = ${GAVE_UP}, finished_at = clock_timestamp()
          where job_id = ${row.id} and status = 'pending'
            and attempts >= ${MAX_TAKEOVERS_PER_ACCOUNT}`
      }
      await tx`update account_pool_crawl_job set status = 'running', runner_id = ${runnerId},
        heartbeat_at = now(), started_at = coalesce(started_at, now())
        where id = ${row.id}`
      return { id: row.id, poolId: row.pool_id }
    }),
  heartbeat: async (jobId) => {
    await client`update account_pool_crawl_job set heartbeat_at = now()
      where id = ${jobId} and runner_id = ${runnerId} and status = 'running'`
  },
  begin: async (jobId, item) => {
    await client`update account_pool_crawl_item i set attempts = i.attempts + 1
      from account_pool_crawl_job j
      where j.id = i.job_id and j.runner_id = ${runnerId} and j.status = 'running'
        and i.job_id = ${jobId} and i.account_id = ${item.accountId} and i.status = 'pending'`
  },
  nextItem: async (jobId) => {
    for (;;) {
      // Ownership is checked again here: an account can be sold or moved while the job waits.
      const rows = await client<{ account_id: string; username: string; owned: boolean }[]>`
        select i.account_id, i.username, a.id is not null as owned
        from account_pool_crawl_item i
        join account_pool_crawl_job j on j.id = i.job_id
        left join operation_account a on a.id = i.account_id and a.group_id = j.group_id
          and a.deleted = false and a.transferred = false
        where i.job_id = ${jobId} and i.status = 'pending'
          and j.status = 'running' and j.runner_id = ${runnerId}
        order by i.position limit 1`
      const row = rows[0]
      if (row === undefined) return null
      if (row.owned) return { accountId: row.account_id, username: row.username }
      await client`update account_pool_crawl_item
        set status = 'skipped', note = ${LEFT_GROUP}, finished_at = clock_timestamp()
        where job_id = ${jobId} and account_id = ${row.account_id} and status = 'pending'`
    }
  },
  save: async (job, item, result) =>
    client.begin(async (tx) => {
      // A cancelled job still takes the account that was already in flight; a taken-over one
      // must not be written by the previous runner.
      const owned = await tx`select 1 from account_pool_crawl_job
        where id = ${job.id} and runner_id = ${runnerId} and status in ('running', 'cancelled')
        for update`
      if (owned.length === 0) return
      const profile = result.profile
      // The scraper calls an empty list that says "no more pages" complete. With videos on the
      // profile that is a wall, not a finished list, and must not look complete in the pool.
      const emptyList =
        result.status === "complete" &&
        profile !== null &&
        profile.videoCount > 0 &&
        result.videos.length === 0
      const status = emptyList ? "partial" : result.status
      const note = emptyList
        ? `${result.note} 视频列表为空，与主页显示的 ${profile.videoCount} 条不符。`
        : result.note
      const updated = await tx`update account_pool_crawl_item
        set status = ${status}, note = ${storable(note)}, finished_at = clock_timestamp()
        where job_id = ${job.id} and account_id = ${item.accountId} and status = 'pending'
        returning account_id`
      if (updated.length === 0 || profile === null) return
      const fresh: StoredVideo[] = result.videos.map((video) => ({
        id: video.id,
        views: video.views,
        title: storable(video.title),
        publishedAt: video.publishedAt,
        collectedAt: video.collectedAt,
      }))
      const previous = await tx<{ username: string; videos: StoredVideo[] }[]>`
        select username, videos from account_pool_crawl_result
        where pool_id = ${job.poolId} and account_id = ${item.accountId} for update`
      const earlier = previous[0]
      // Profile counts often arrive when the video list is cut short, so such a read only adds
      // to what is known. Only a complete read that returned videos replaces the list.
      const keepEarlier =
        earlier !== undefined &&
        earlier.username === result.username &&
        profile.videoCount > 0 &&
        (result.status !== "complete" || fresh.length === 0)
      const videos = keepEarlier ? mergeVideos(earlier.videos, fresh) : fresh
      const playTotal = videos.reduce((sum, video) => sum + video.views, 0)
      await tx`insert into account_pool_crawl_result
        (pool_id, account_id, job_id, username, follower, following, video_count, videos,
          collected_videos, play_total, newest_plays, collected_at)
        values (${job.poolId}, ${item.accountId}, ${job.id}, ${result.username},
          ${profile.followers}, ${profile.following}, ${profile.videoCount},
          ${tx.json(videos)}, ${videos.length}, ${playTotal}, ${tx.json(newestViews(videos))},
          ${result.collectedAt})
        on conflict (pool_id, account_id) do update set
          job_id = excluded.job_id, username = excluded.username,
          follower = excluded.follower, following = excluded.following,
          video_count = excluded.video_count, videos = excluded.videos,
          collected_videos = excluded.collected_videos, play_total = excluded.play_total,
          newest_plays = excluded.newest_plays, collected_at = excluded.collected_at`
    }),
  abandon: async (jobId, item, note) => {
    await client`update account_pool_crawl_item i
      set status = 'error', note = ${note}, finished_at = clock_timestamp()
      from account_pool_crawl_job j
      where j.id = i.job_id and j.runner_id = ${runnerId}
        and j.status in ('running', 'cancelled')
        and i.job_id = ${jobId} and i.account_id = ${item.accountId} and i.status = 'pending'`
  },
  complete: async (jobId) => {
    await client`update account_pool_crawl_job set status = 'done', finished_at = now()
      where id = ${jobId} and runner_id = ${runnerId} and status = 'running'
        and not exists (
          select 1 from account_pool_crawl_item where job_id = ${jobId} and status = 'pending')`
  },
  fail: async (jobId, note) => {
    await client`update account_pool_crawl_job
      set status = 'failed', note = ${note}, finished_at = now()
      where id = ${jobId} and runner_id = ${runnerId} and status = 'running'`
  },
  release: async (jobId) => {
    await client`update account_pool_crawl_job
      set status = 'queued', runner_id = null, heartbeat_at = null
      where id = ${jobId} and runner_id = ${runnerId} and status = 'running'`
  },
})
