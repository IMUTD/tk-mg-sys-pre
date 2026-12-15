CREATE INDEX IF NOT EXISTS "app_session_user_id_idx"
  ON "app_session" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "app_session_expires_at_idx"
  ON "app_session" ("expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "execution_task_outbox_pending_available_idx"
  ON "execution_task_outbox" ("available_at", "id")
  WHERE "delivered_at" IS NULL AND "dead_lettered_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "identity_attempt_verifying_lease_idx"
  ON "identity_verification_attempt" ("lease_expires_at")
  WHERE "status" = 'verifying';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "identity_attempt_fingerprint_started_idx"
  ON "identity_verification_attempt" ("started_at")
  WHERE "request_fingerprint" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "admin_identity_pending_face_updated_idx"
  ON "admin_identity_verification" ("updated_at")
  WHERE "status" = 'pending_face';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_log_created_at_idx"
  ON "operation_log" ("created_at");
