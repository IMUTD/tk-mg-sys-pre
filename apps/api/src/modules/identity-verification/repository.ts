import type { Sql, TransactionSql } from "postgres"
import type { SecretCipher } from "../../lib/crypto"
import type { IdentityConfig } from "./config"
import { identityProviderAvailable } from "./config"
import {
  type Attempt,
  ConsentVersion,
  IdentityError,
  type IdentityStatus,
  type IdentitySummary,
} from "./types"

export const maskIdentityName = (name: string): string => {
  const chars = [...name.trim()]
  if (chars.length <= 1) return "*"
  if (chars.length === 2) return `${chars[0]}*`
  return `${chars[0]}${"*".repeat(Math.min(chars.length - 2, 5))}${chars.at(-1)}`
}

export const maskIdentityNumber = (number: string): string => {
  const trimmed = number.trim()
  if (trimmed.length <= 8) return "*".repeat(trimmed.length)
  return `${trimmed.slice(0, 4)}${"*".repeat(trimmed.length - 8)}${trimmed.slice(-4)}`
}

const decryptSafe = (cipher: SecretCipher | undefined, encrypted: string | null | undefined) => {
  if (cipher === undefined || encrypted === undefined || encrypted === null) return null
  try {
    return cipher.decrypt(encrypted)
  } catch {
    return null
  }
}

export type IdentitySql = Sql | TransactionSql
export type Actor = {
  readonly id: string
  readonly enabled: boolean
  readonly role: string
  readonly provisionedBy: string
  readonly isPlatform: boolean
  readonly passwordHash: string
  readonly email: string
  readonly displayName: string
}
export const FACE_TTL_MS = 35 * 60_000
export const PENDING_FACE_TTL_MS = 24 * 60 * 60_000
export type Binding = {
  readonly status: IdentityStatus
  readonly version: number
  readonly currentAttemptId: string | null
  readonly encryptedName?: string | null
  readonly encryptedNumber?: string | null
  readonly maskedName: string | null
  readonly maskedNumber: string | null
  readonly lastErrorCode: string | null
  readonly verifiedAt: Date | null
  readonly faceCertifyId?: string | null
  readonly faceStartedAt?: Date | null
  readonly updatedAt?: Date | null
}
export const isPendingFaceExpired = (binding: Binding, now: Date): boolean => {
  if (binding.status !== "pending_face") return false
  const anchor = binding.faceStartedAt ?? binding.updatedAt ?? null
  if (anchor === null) return false
  return now.getTime() - anchor.getTime() >= PENDING_FACE_TTL_MS
}
const systemActorEmail =
  /^system-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@(?:execution\.internal|tk-mg\.internal)$/i
export const eligible = (actor: Actor): boolean => !systemActorEmail.test(actor.email)
export const platform = (actor: Actor): boolean =>
  actor.enabled && actor.role === "administrator" && actor.isPlatform
export const actorById = async (sql: IdentitySql, userId: string, lock = false): Promise<Actor> => {
  const rows = await sql<
    Actor[]
  >`select id, enabled, role, provisioned_by as "provisionedBy", is_platform as "isPlatform", password_hash as "passwordHash", email, display_name as "displayName" from app_user where id=${userId} ${lock ? sql`for update` : sql``}`
  const actor = rows[0]
  if (!actor) throw new IdentityError("not_found", 404)
  return actor
}
export const requireSelf = (actor: Actor): void => {
  if (!actor.enabled || !eligible(actor)) throw new IdentityError("forbidden", 403)
}
export const requirePlatform = (actor: Actor): void => {
  if (!platform(actor)) throw new IdentityError("forbidden", 403)
}
export const bindingByUser = async (
  sql: IdentitySql,
  userId: string,
  lock = false,
): Promise<Binding> => {
  const rows = await sql<
    Binding[]
  >`select status,version,current_attempt_id as "currentAttemptId",encrypted_name as "encryptedName",encrypted_number as "encryptedNumber",masked_name as "maskedName",masked_number as "maskedNumber",last_error_code as "lastErrorCode",verified_at as "verifiedAt",face_certify_id as "faceCertifyId",face_started_at as "faceStartedAt",updated_at as "updatedAt" from admin_identity_verification where user_id=${userId} ${lock ? sql`for update` : sql``}`
  return (
    rows[0] ?? {
      status: "unverified",
      version: 0,
      currentAttemptId: null,
      encryptedName: null,
      encryptedNumber: null,
      maskedName: null,
      maskedNumber: null,
      lastErrorCode: null,
      verifiedAt: null,
      faceCertifyId: null,
      faceStartedAt: null,
      updatedAt: null,
    }
  )
}
export const summary = (
  actor: Actor,
  binding: Binding,
  config: IdentityConfig,
  now = new Date(),
  cipher?: SecretCipher,
): IdentitySummary => {
  const required = eligible(actor) && config.mode === "enforced"
  const decryptedName = decryptSafe(cipher, binding.encryptedName)
  const decryptedNumber = decryptSafe(cipher, binding.encryptedNumber)
  const maskedName = decryptedName !== null ? maskIdentityName(decryptedName) : binding.maskedName
  const maskedNumber =
    decryptedNumber !== null ? maskIdentityNumber(decryptedNumber) : binding.maskedNumber
  const faceInProgress =
    binding.status === "pending_face" &&
    binding.faceCertifyId !== undefined &&
    binding.faceCertifyId !== null &&
    binding.faceStartedAt !== undefined &&
    binding.faceStartedAt !== null &&
    now.getTime() - binding.faceStartedAt.getTime() <= FACE_TTL_MS
  return {
    version: binding.version,
    currentAttemptId: binding.currentAttemptId,
    maskedName,
    maskedNumber,
    lastErrorCode: binding.lastErrorCode,
    verifiedAt: binding.verifiedAt,
    faceInProgress,
    mode: config.mode,
    required,
    canVerify: actor.enabled && eligible(actor) && config.mode !== "off",
    status: eligible(actor) ? binding.status : "not_required",
    canAccessBusiness: actor.enabled && (!required || binding.status === "verified"),
    isPlatformAdmin: platform(actor),
    providerAvailable: identityProviderAvailable(config),
    faceProvider: config.faceProvider,
    consentVersion: ConsentVersion,
  }
}
export const attemptsBy = (sql: IdentitySql, userId: string, attemptId?: string) =>
  sql<
    Attempt[]
  >`select id,user_id as "userId",binding_version as "bindingVersion",status,provider_code as "providerCode",provider_biz_code as "providerBizCode",provider_request_id as "providerRequestId",error_code as "errorCode",consent_version as "consentVersion",started_at as "startedAt",deadline_at as "deadlineAt",finished_at as "finishedAt" from identity_verification_attempt where user_id=${userId} ${attemptId ? sql`and id=${attemptId}` : sql``} order by started_at desc limit 100`
export const attemptById = async (
  sql: IdentitySql,
  userId: string,
  attemptId: string,
): Promise<Attempt> => {
  const rows = await attemptsBy(sql, userId, attemptId)
  if (!rows[0]) throw new IdentityError("not_found", 404)
  return rows[0]
}
export const writeAudit = async (
  sql: IdentitySql,
  actorId: string,
  target: string,
  action: string,
  outcome: string,
  metadata: Record<string, string | number | boolean | null>,
): Promise<void> => {
  await sql`insert into audit_event(id,actor_id,target,action,outcome,metadata) values (${crypto.randomUUID()},${actorId},${target},${action},${outcome},${sql.json(metadata)})`
}
export const releasePendingFace = async (
  tx: IdentitySql,
  userId: string,
  now: Date,
  reason: "expired" | "cancelled",
): Promise<boolean> => {
  const updated = await tx<{ readonly version: number }[]>`
    update admin_identity_verification
    set status='unverified',
        version=version+1,
        current_attempt_id=null,
        encrypted_name=null,
        encrypted_number=null,
        cert_no_hmac=null,
        hmac_key_version=null,
        masked_name=null,
        masked_number=null,
        verified_at=null,
        face_certify_id=null,
        face_started_at=null,
        last_error_code=null,
        updated_at=${now}
    where user_id=${userId} and status='pending_face'
    returning version
  `
  if (updated.length === 0) return false
  await writeAudit(tx, userId, userId, `identity.pending_face.${reason}`, "success", {
    version: updated[0]?.version ?? null,
  })
  return true
}

export const expireForUser = async (sql: Sql, userId: string, now: Date): Promise<number> =>
  sql.begin(async (tx) => {
    await actorById(tx, userId, true)
    const binding = await bindingByUser(tx, userId, true)
    await tx`update identity_verification_attempt set request_fingerprint=null where user_id=${userId} and request_fingerprint is not null and started_at<=${new Date(now.getTime() - 86400000)}`
    const rows = await tx<
      { readonly id: string }[]
    >`update identity_verification_attempt set status='error',error_code='identity_provider_timeout',finished_at=${now} where user_id=${userId} and status='verifying' and lease_expires_at<=${now} returning id`
    for (const row of rows) {
      await tx`update admin_identity_verification set status='error',last_error_code='identity_provider_timeout',updated_at=${now} where user_id=${userId} and status='verifying' and current_attempt_id=${row.id}`
      await writeAudit(tx, userId, userId, "identity.verify", "error", {
        attemptId: row.id,
        errorCode: "identity_provider_timeout",
      })
    }
    let releasedPendingFace = 0
    if (isPendingFaceExpired(binding, now)) {
      if (await releasePendingFace(tx, userId, now, "expired")) releasedPendingFace = 1
    }
    return rows.length + releasedPendingFace
  })
