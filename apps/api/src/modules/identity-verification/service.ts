import { createHmac } from "node:crypto"
import { completeAttempt } from "./completion"
import { completeFaceVerification, startFaceVerification } from "./face"
import { providerFailure } from "./provider"
import { listIdentities, listUnbindings } from "./queries"
import {
  actorById,
  attemptById,
  attemptsBy,
  bindingByUser,
  expireForUser,
  isPendingFaceExpired,
  PENDING_FACE_TTL_MS,
  releasePendingFace,
  requirePlatform,
  requireSelf,
  summary,
} from "./repository"
import { preflightSubmission, reserveAttempt } from "./reservation"
import { submissionResult } from "./submission-result"
import {
  ConsentVersion,
  type IdentityDependencies,
  IdentityError,
  type IdentityService,
  type ProviderResult,
} from "./types"
import { idempotencySchema, unbindIdentity } from "./unbind"
import { decodeIdentityImage, readIdentityImage } from "./upload"

export const createIdentityService = (dependencies: IdentityDependencies): IdentityService => {
  const { sql, cipher, config, provider } = dependencies
  const clock = dependencies.clock ?? (() => new Date())
  const getSummary = async (userId: string, expireIfVerifying: boolean) => {
    const now = clock()
    let binding = await bindingByUser(sql, userId)
    if (expireIfVerifying && config.mode !== "off" && binding.status === "verifying") {
      await expireForUser(sql, userId, now)
      binding = await bindingByUser(sql, userId)
    }
    return summary(await actorById(sql, userId), binding, config, now, cipher)
  }
  return {
    getAccess: (userId) => getSummary(userId, false),
    getMe: async (userId) => {
      const now = clock()
      const actor = await actorById(sql, userId)
      requireSelf(actor)
      let binding = await bindingByUser(sql, userId)
      if (
        config.mode !== "off" &&
        (binding.status === "verifying" || isPendingFaceExpired(binding, now))
      ) {
        await expireForUser(sql, userId, now)
        binding = await bindingByUser(sql, userId)
      }
      return summary(actor, binding, config, now, cipher)
    },
    cancelPendingFace: async (userId) => {
      const now = clock()
      const actor = await sql.begin(async (tx) => {
        const lockedActor = await actorById(tx, userId, true)
        requireSelf(lockedActor)
        const binding = await bindingByUser(tx, userId, true)
        if (binding.status === "verified") throw new IdentityError("already_verified", 409)
        if (binding.status === "pending_face") {
          await releasePendingFace(tx, userId, now, "cancelled")
        }
        return lockedActor
      })
      return summary(actor, await bindingByUser(sql, userId), config, now, cipher)
    },
    submit: async (input) => {
      if (!input.consentAccepted || input.consentVersion !== ConsentVersion)
        throw new IdentityError("consent_required", 400)
      if (!idempotencySchema.safeParse(input.idempotencyKey).success)
        throw new IdentityError("invalid_request", 400)
      requireSelf(await actorById(sql, input.userId))
      if (config.mode === "off" || !config.hmacKey)
        throw new IdentityError("identity_provider_unavailable", 503)
      const bytes = await readIdentityImage(input.frontImage)
      const fingerprint = createHmac("sha256", config.hmacKey)
        .update(input.userId)
        .update(bytes)
        .update(`\0${input.consentVersion}`)
        .digest("hex")
      await expireForUser(sql, input.userId, clock())
      const existing = await sql.begin((tx) =>
        preflightSubmission(tx, { ...input, fingerprint }, config),
      )
      if (existing) return submissionResult(existing)
      await decodeIdentityImage(bytes, input.frontImage.type)
      const reservation = await sql.begin((tx) =>
        reserveAttempt(tx, { ...input, fingerprint }, config, clock()),
      )
      if (!reservation.fresh) return submissionResult(reservation.attempt)
      let timeout: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<ProviderResult>((resolve) => {
        timeout = setTimeout(
          () => resolve(providerFailure("identity_provider_timeout")),
          Math.max(0, reservation.attempt.deadlineAt.getTime() - clock().getTime()),
        )
      })
      // SDK work may continue after this result deadline; only the winning result is completed.
      const run = Promise.resolve()
        .then(() =>
          clock().getTime() >= reservation.attempt.deadlineAt.getTime()
            ? providerFailure("identity_provider_timeout")
            : provider.verify(bytes),
        )
        .catch((error: unknown) => {
          if (error instanceof Error) return providerFailure("identity_provider_unavailable")
          throw error
        })
      try {
        const result = await Promise.race([run, deadline])
        const attempt = await completeAttempt(dependencies, reservation.attempt, result)
        return submissionResult(attempt)
      } finally {
        clearTimeout(timeout)
      }
    },
    startFace: async (input) => {
      await expireForUser(sql, input.userId, clock())
      return startFaceVerification(dependencies, input)
    },
    completeFace: async (userId) => {
      await expireForUser(sql, userId, clock())
      return completeFaceVerification(dependencies, userId)
    },
    getAttempt: async (userId, attemptId) => {
      requireSelf(await actorById(sql, userId))
      await expireForUser(sql, userId, clock())
      return attemptById(sql, userId, attemptId)
    },
    list: async (actorId, query) => {
      requirePlatform(await actorById(sql, actorId))
      await cleanupExpired()
      return listIdentities(sql, config, actorId, query, cipher)
    },
    listAttempts: async (actorId, userId) => {
      requirePlatform(await actorById(sql, actorId))
      await expireForUser(sql, userId, clock())
      return attemptsBy(sql, userId)
    },
    listUnbindings: (actorId, userId) => listUnbindings(sql, actorId, userId),
    unbind: (input) => unbindIdentity(sql, input, clock()),
    cleanupExpired,
  }
  async function cleanupExpired(): Promise<number> {
    const now = clock()
    const attemptCutoff = new Date(now.getTime() - 86400000)
    const pendingFaceCutoff = new Date(now.getTime() - PENDING_FACE_TTL_MS)
    const rows = await sql<{ readonly userId: string }[]>`
      select user_id as "userId" from (
        select distinct user_id from identity_verification_attempt
        where (status='verifying' and lease_expires_at<=${now})
           or (request_fingerprint is not null and started_at<=${attemptCutoff})
        union
        select user_id from admin_identity_verification
        where status='pending_face' and coalesce(face_started_at, updated_at)<=${pendingFaceCutoff}
      ) expired
      limit 100
    `
    let count = 0
    for (const row of rows) count += await expireForUser(sql, row.userId, clock())
    return count
  }
}
