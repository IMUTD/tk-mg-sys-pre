import { afterEach, describe, expect, it } from "bun:test"

import { purgeExpiredOperationalRows } from "./retention"
import {
  createMigratedTestDatabase,
  hasConfiguredTestDatabase,
  type MigratedTestDatabase,
} from "./test-database"

const pgTest = hasConfiguredTestDatabase ? it : it.skip
let activeDatabase: MigratedTestDatabase | null = null

afterEach(async () => {
  await activeDatabase?.close()
  activeDatabase = null
})

describe("operational row retention and performance indexes", () => {
  pgTest(
    "purges expired sessions, old logs, and superseded crawl jobs while preserving referenced crawl results",
    async () => {
      activeDatabase = await createMigratedTestDatabase()
      const sql = activeDatabase.client
      const groupId = "11111111-1111-4111-8111-111111111111"
      const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
      const poolId = "22222222-2222-4222-8222-222222222222"
      const accountId = "33333333-3333-4333-8333-333333333333"
      const oldJobId = "44444444-4444-4444-8444-444444444441"
      const referencedJobId = "44444444-4444-4444-8444-444444444442"

      await sql`insert into access_group(id, name) values (${groupId}, 'Retention')`
      await sql`insert into app_user(id, email, password_hash, role) values (${userId}, 'retention@example.test', 'x', 'administrator')`
      await sql`insert into operation_account_pool(id, group_id, key, back_type, member_count, filter_condition, created_by_user_id) values (${poolId}, ${groupId}, 'ret-pool', '3', 1, '{}'::jsonb, ${userId})`

      // Sessions: one expired >7d ago (delete), one active (keep)
      await sql`
        insert into app_session(id, user_id, token_hash, expires_at) values
          (${crypto.randomUUID()}, ${userId}, 'expired-old', now() - interval '10 days'),
          (${crypto.randomUUID()}, ${userId}, 'active-now', now() + interval '1 day')
      `
      // Operation logs: one >30d ago (delete), one recent (keep)
      await sql`
        insert into operation_log(group_id, actor_id, level, text, created_at) values
          (${groupId}, ${userId}, 'info', 'old-log', now() - interval '40 days'),
          (${groupId}, ${userId}, 'info', 'fresh-log', now() - interval '1 day')
      `
      // Crawl jobs: one superseded >30d (delete), one >30d still referenced by latest result (keep!)
      await sql`
        insert into account_pool_crawl_job(id, group_id, pool_id, created_by_user_id, status, created_at, finished_at) values
          (${oldJobId}, ${groupId}, ${poolId}, ${userId}, 'done', now() - interval '40 days', now() - interval '40 days'),
          (${referencedJobId}, ${groupId}, ${poolId}, ${userId}, 'done', now() - interval '40 days', now() - interval '40 days')
      `
      await sql`
        insert into account_pool_crawl_result(pool_id, account_id, job_id, username, follower, following, video_count, collected_at)
        values (${poolId}, ${accountId}, ${referencedJobId}, 'alice', 10, 5, 2, now() - interval '40 days')
      `

      await purgeExpiredOperationalRows(sql)

      const sessions = await sql<
        { tokenHash: string }[]
      >`select token_hash as "tokenHash" from app_session`
      expect(sessions.map((row) => row.tokenHash)).toEqual(["active-now"])

      const logs = await sql<{ text: string }[]>`select text from operation_log`
      expect(logs.map((row) => row.text)).toEqual(["fresh-log"])

      const jobs = await sql<{ id: string }[]>`select id::text as id from account_pool_crawl_job`
      expect(jobs.map((row) => row.id)).toEqual([referencedJobId])

      // Verify 0090_performance_indexes exist
      const indexes = await sql<{ indexname: string }[]>`
        select indexname from pg_indexes
        where schemaname = 'public'
          and indexname in (
            'app_session_user_id_idx',
            'app_session_expires_at_idx',
            'execution_task_outbox_pending_available_idx',
            'identity_attempt_verifying_lease_idx',
            'identity_attempt_fingerprint_started_idx',
            'admin_identity_pending_face_updated_idx',
            'operation_log_created_at_idx'
          )
      `
      expect(indexes).toHaveLength(7)
    },
  )
})
