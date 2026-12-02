CREATE TABLE account_pool_crawl_job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES access_group(id) ON DELETE RESTRICT,
  pool_id uuid NOT NULL REFERENCES operation_account_pool(id) ON DELETE RESTRICT,
  created_by_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued',
  note text NOT NULL DEFAULT '',
  runner_id uuid,
  heartbeat_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT account_pool_crawl_job_status_check
    CHECK (status IN ('queued', 'running', 'done', 'cancelled', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX account_pool_crawl_job_active_unique
  ON account_pool_crawl_job (pool_id) WHERE status IN ('queued', 'running');
--> statement-breakpoint
CREATE INDEX account_pool_crawl_job_pool_index ON account_pool_crawl_job (pool_id, created_at);
--> statement-breakpoint
CREATE TABLE account_pool_crawl_item (
  job_id uuid NOT NULL REFERENCES account_pool_crawl_job(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  position integer NOT NULL,
  username text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  note text NOT NULL DEFAULT '',
  finished_at timestamptz,
  -- How often a crawler went silent while on this account.
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (job_id, account_id),
  CONSTRAINT account_pool_crawl_item_position_unique UNIQUE (job_id, position),
  CONSTRAINT account_pool_crawl_item_status_check CHECK (status IN
    ('pending', 'complete', 'partial', 'private', 'not_found', 'banned', 'blocked', 'error',
      'skipped'))
);
--> statement-breakpoint
CREATE TABLE account_pool_crawl_result (
  pool_id uuid NOT NULL REFERENCES operation_account_pool(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  job_id uuid NOT NULL REFERENCES account_pool_crawl_job(id) ON DELETE CASCADE,
  username text NOT NULL,
  follower bigint NOT NULL,
  following bigint NOT NULL,
  video_count bigint NOT NULL,
  videos jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Derived from videos when saved, so pool pages never have to expand them.
  collected_videos integer NOT NULL DEFAULT 0,
  play_total bigint NOT NULL DEFAULT 0,
  newest_plays jsonb NOT NULL DEFAULT '[]'::jsonb,
  collected_at timestamptz NOT NULL,
  PRIMARY KEY (pool_id, account_id)
);
--> statement-breakpoint
COMMENT ON TABLE account_pool_crawl_result IS
  '账号池里每个账号最近一次拿到账号资料的 TikTok 公开数据。不回写 operation_account。';
