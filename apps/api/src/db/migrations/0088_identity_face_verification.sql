ALTER TABLE admin_identity_verification
  ADD COLUMN face_certify_id text,
  ADD COLUMN face_started_at timestamp with time zone;
--> statement-breakpoint
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'admin_identity_verification'
      AND con.contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE admin_identity_verification DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE admin_identity_verification
  ADD CONSTRAINT admin_identity_verification_status_check CHECK (
    status IN ('unverified', 'verifying', 'pending_face', 'verified', 'rejected', 'error', 'unbound')
  ),
  ADD CONSTRAINT admin_identity_verification_shape_check CHECK (
    (
      status = 'verified'
      AND encrypted_name IS NOT NULL
      AND encrypted_number IS NOT NULL
      AND cert_no_hmac IS NOT NULL
      AND hmac_key_version IS NOT NULL
      AND masked_name IS NOT NULL
      AND masked_number IS NOT NULL
      AND verified_at IS NOT NULL
    )
    OR (
      status = 'pending_face'
      AND encrypted_name IS NOT NULL
      AND encrypted_number IS NOT NULL
      AND cert_no_hmac IS NOT NULL
      AND hmac_key_version IS NOT NULL
      AND masked_name IS NOT NULL
      AND masked_number IS NOT NULL
      AND verified_at IS NULL
    )
    OR (
      status NOT IN ('verified', 'pending_face')
      AND encrypted_name IS NULL
      AND encrypted_number IS NULL
      AND cert_no_hmac IS NULL
      AND hmac_key_version IS NULL
      AND masked_name IS NULL
      AND masked_number IS NULL
      AND verified_at IS NULL
      AND face_certify_id IS NULL
      AND face_started_at IS NULL
    )
  );
--> statement-breakpoint
DROP INDEX admin_identity_verified_hmac_unique;
CREATE UNIQUE INDEX admin_identity_verified_hmac_unique
  ON admin_identity_verification (cert_no_hmac)
  WHERE status IN ('verified', 'pending_face');
