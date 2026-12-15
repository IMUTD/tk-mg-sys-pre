import type { Sql } from "postgres"

export const retentionMs = 24 * 60 * 60 * 1000
const BATCH_LIMIT = 1000

export const purgeExpiredOperationalRows = async (sql: Sql): Promise<void> => {
  await sql`delete from device_watch where expires_at < now()`

  await sql`
    delete from app_session
    where id in (
      select id from app_session
      where expires_at < now() - interval '7 days'
         or (revoked_at is not null and revoked_at < now() - interval '7 days')
      limit ${BATCH_LIMIT}
    )
  `

  await sql`
    delete from operation_log
    where id in (
      select id from operation_log
      where created_at < now() - interval '30 days'
      limit ${BATCH_LIMIT}
    )
  `

  await sql`
    delete from mail_code_fetch
    where id in (
      select id from mail_code_fetch
      where status <> 'waiting'
        and coalesce(finished_at, created_at) < now() - interval '7 days'
      limit ${BATCH_LIMIT}
    )
  `

  // Only prune superseded crawl jobs whose results are no longer referenced as latest pool stats.
  await sql`
    delete from account_pool_crawl_job
    where id in (
      select j.id from account_pool_crawl_job j
      where j.status in ('done', 'cancelled', 'failed')
        and coalesce(j.finished_at, j.created_at) < now() - interval '30 days'
        and not exists (
          select 1 from account_pool_crawl_result r where r.job_id = j.id
        )
      limit ${BATCH_LIMIT}
    )
  `
}
