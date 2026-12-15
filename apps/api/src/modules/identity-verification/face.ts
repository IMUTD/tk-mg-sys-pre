import { z } from "zod"
import type { UserId } from "../../lib/authorization"
import {
  actorById,
  bindingByUser,
  FACE_TTL_MS,
  type IdentitySql,
  requireSelf,
  summary,
  writeAudit,
} from "./repository"
import {
  type FaceClientType,
  type FaceSession,
  type IdentityDependencies,
  IdentityError,
  type IdentitySummary,
} from "./types"

const metaInfoSchema = z
  .string()
  .min(2)
  .max(4096)
  .refine((value) => {
    try {
      const parsed: unknown = JSON.parse(value)
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    } catch {
      return false
    }
  })
const FACE_COOLDOWN_MS = 10_000
const FACE_DAILY_LIMIT = 10

type FaceRow = {
  readonly encryptedName: string
  readonly encryptedNumber: string
  readonly faceCertifyId: string | null
  readonly faceStartedAt: Date | null
  readonly lastErrorCode: string | null
  readonly status: string
  readonly version: number
}

const lockedFace = async (tx: IdentitySql, userId: string): Promise<FaceRow | null> => {
  const rows = await tx<FaceRow[]>`
    select status, encrypted_name as "encryptedName", encrypted_number as "encryptedNumber",
      face_certify_id as "faceCertifyId", face_started_at as "faceStartedAt",
      last_error_code as "lastErrorCode", version
    from admin_identity_verification where user_id=${userId} for update
  `
  return rows[0] ?? null
}

const returnUrlFor = (origin: string): string => {
  const parsed = new URL(origin)
  if (
    parsed.origin !== origin ||
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username !== "" ||
    parsed.password !== ""
  )
    throw new IdentityError("invalid_request", 400)
  return `${parsed.origin}/profile?face=1`
}

export const startFaceVerification = async (
  dependencies: IdentityDependencies,
  input: {
    readonly clientType?: FaceClientType | undefined
    readonly userId: UserId
    readonly metaInfo?: string | undefined
    readonly origin: string
  },
): Promise<FaceSession> => {
  const { sql, cipher, config, provider } = dependencies
  const now = (dependencies.clock ?? (() => new Date()))()
  // 阿里云必须带前端采集的 metaInfo；支付宝不需要，传了也照样校验格式。
  if (
    input.metaInfo === undefined
      ? config.faceProvider === "aliyun"
      : !metaInfoSchema.safeParse(input.metaInfo).success
  )
    throw new IdentityError("invalid_request", 400)
  const startFace = provider.startFace
  if (!startFace) throw new IdentityError("identity_provider_unavailable", 503)
  const returnUrl = returnUrlFor(input.origin)
  const clientType: FaceClientType = input.clientType ?? "H5"
  requireSelf(await actorById(sql, input.userId))
  const prepared = await sql.begin(async (tx) => {
    const actor = await actorById(tx, input.userId, true)
    requireSelf(actor)
    const row = await lockedFace(tx, input.userId)
    if (row?.status === "verified") throw new IdentityError("already_verified", 409)
    if (row?.status !== "pending_face") throw new IdentityError("identity_document_pending", 409)
    if (
      row.faceStartedAt !== null &&
      now.getTime() - row.faceStartedAt.getTime() < FACE_COOLDOWN_MS
    )
      throw new IdentityError("rate_limited", 429)
    const shifted = new Date(now.getTime() + 8 * 3600000)
    const dayStart = new Date(
      Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - 8 * 3600000,
    )
    const counts = await tx<{ readonly count: number }[]>`
      select count(*)::int as count from audit_event
      where actor_id=${input.userId} and action='identity.face_init' and created_at>=${dayStart}
    `
    if ((counts[0]?.count ?? 0) >= FACE_DAILY_LIMIT) throw new IdentityError("rate_limited", 429)
    await tx`update admin_identity_verification set face_certify_id=null, face_started_at=${now}, updated_at=${now} where user_id=${input.userId}`
    return {
      name: cipher.decrypt(row.encryptedName),
      number: cipher.decrypt(row.encryptedNumber),
      version: row.version,
    }
  })
  let session: FaceSession
  try {
    session = await startFace({
      clientType,
      metaInfo: input.metaInfo,
      name: prepared.name,
      number: prepared.number,
      outerOrderNo: crypto.randomUUID().replaceAll("-", ""),
      returnUrl,
    })
  } catch (error) {
    await sql`update admin_identity_verification set face_started_at=null, updated_at=${now} where user_id=${input.userId} and status='pending_face' and version=${prepared.version} and face_certify_id is null and face_started_at=${now}`
    if (error instanceof IdentityError) throw error
    if (error instanceof Error) throw new IdentityError("identity_provider_unavailable", 503)
    throw error
  }
  await sql.begin(async (tx) => {
    const actor = await actorById(tx, input.userId, true)
    requireSelf(actor)
    const row = await lockedFace(tx, input.userId)
    if (
      row?.status !== "pending_face" ||
      row.version !== prepared.version ||
      row.faceCertifyId !== null ||
      row.faceStartedAt?.getTime() !== now.getTime()
    ) {
      throw new IdentityError("stale_version", 409)
    }
    await tx`update admin_identity_verification set face_certify_id=${session.certifyId}, face_started_at=${now}, last_error_code=null, updated_at=${now} where user_id=${input.userId}`
    await writeAudit(tx, input.userId, input.userId, "identity.face_init", "success", {
      certifyId: session.certifyId,
    })
  })
  return session
}

export const completeFaceVerification = async (
  dependencies: IdentityDependencies,
  userId: UserId,
): Promise<IdentitySummary> => {
  const { sql, cipher, config, provider } = dependencies
  const now = (dependencies.clock ?? (() => new Date()))()
  const read = async () =>
    summary(await actorById(sql, userId), await bindingByUser(sql, userId), config, now, cipher)
  requireSelf(await actorById(sql, userId))
  const describeFace = provider.describeFace
  if (!describeFace) throw new IdentityError("identity_provider_unavailable", 503)
  const current = await sql.begin(async (tx) => {
    const actor = await actorById(tx, userId, true)
    requireSelf(actor)
    return lockedFace(tx, userId)
  })
  if (current?.status === "verified") return read()
  if (current?.status !== "pending_face" || current.faceCertifyId === null)
    throw new IdentityError("face_not_started", 409)
  if (
    current.faceStartedAt !== null &&
    now.getTime() - current.faceStartedAt.getTime() > FACE_TTL_MS
  ) {
    await sql`update admin_identity_verification set face_certify_id=null, face_started_at=null, last_error_code='face_expired', updated_at=${now} where user_id=${userId} and status='pending_face' and face_certify_id=${current.faceCertifyId}`
    return read()
  }
  const outcome = await describeFace(current.faceCertifyId)
  await sql.begin(async (tx) => {
    const actor = await actorById(tx, userId, true)
    requireSelf(actor)
    const row = await lockedFace(tx, userId)
    if (
      row?.status !== "pending_face" ||
      row.version !== current.version ||
      row.faceCertifyId !== current.faceCertifyId
    )
      return
    // 电脑端每 3 秒轮询一次：同一个错误已经记过就不再重复写库和审计。
    if (outcome.status === "error" && row.lastErrorCode === outcome.errorCode) return
    if (outcome.status === "passed") {
      await tx`update admin_identity_verification set status='verified', version=version+1, verified_at=${now}, last_error_code=null, updated_at=${now} where user_id=${userId}`
    } else if (outcome.status === "rejected") {
      await tx`update admin_identity_verification set face_certify_id=null, face_started_at=null, last_error_code=${outcome.errorCode}, updated_at=${now} where user_id=${userId}`
    } else if (outcome.status === "error") {
      await tx`update admin_identity_verification set last_error_code=${outcome.errorCode}, updated_at=${now} where user_id=${userId}`
    }
    if (outcome.status !== "pending") {
      await writeAudit(tx, userId, userId, "identity.face", outcome.status, {
        certifyId: current.faceCertifyId,
        errorCode: outcome.status === "passed" ? null : outcome.errorCode,
      })
    }
  })
  return read()
}
