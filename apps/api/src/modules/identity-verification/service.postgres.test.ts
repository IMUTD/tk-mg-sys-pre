import { afterEach, expect, it, spyOn } from "bun:test"
import { createHmac } from "node:crypto"
import { hasConfiguredTestDatabase, type MigratedTestDatabase } from "../../db/test-database"
import { createSecretCipher } from "../../lib/crypto"
import {
  alipayFaceEnvironment,
  firstUserId,
  platformId,
  secondUserId,
  setupIdentity,
} from "./test-fixtures"
import { type FaceInitInput, IdentityError, type IdentityProvider } from "./types"
import * as imageUpload from "./upload"

const integration = hasConfiguredTestDatabase ? it : it.skip
let database: MigratedTestDatabase | null = null
afterEach(async () => {
  await database?.close()
  database = null
})
const setup = async () => {
  const fixture = await setupIdentity()
  database = fixture.database
  return fixture
}
integration("includes an administrator without a binding row as unverified", async () => {
  // Given
  const { service } = await setup()
  // When
  const access = await service.getAccess(firstUserId)
  // Then
  expect(access).toMatchObject({
    status: "unverified",
    required: true,
    canAccessBusiness: false,
    version: 0,
  })
})
integration("replays one successful attempt without calling the provider again", async () => {
  // Given
  const { service, submit, calls, sql } = await setup()
  const first = await submit()
  // When
  const replay = await submit()
  // Then
  expect(replay.id).toBe(first.id)
  expect(calls()).toBe(1)
  expect(await service.getAccess(firstUserId)).toMatchObject({
    status: "pending_face",
    canAccessBusiness: false,
  })
  const attempts = await sql`select * from identity_verification_attempt`
  expect(JSON.stringify(attempts)).not.toContain("11010519491231002X")
  expect(JSON.stringify(attempts)).not.toContain("张三")
})
integration(
  "binds only one account when two accounts concurrently verify the same identity",
  async () => {
    // Given
    const { submit, sql } = await setup()
    // When
    const results = await Promise.allSettled([submit(), submit(secondUserId)])
    // Then
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1)
    const rejected = results.find((item) => item.status === "rejected")
    expect(rejected?.status === "rejected" ? rejected.reason : null).toMatchObject({
      code: "identity_already_bound",
      status: 409,
    })
    const rows = await sql`select status from admin_identity_verification where status='verifying'`
    expect(rows).toHaveLength(0)
  },
)
integration("unbinds once and replays safely after a later version", async () => {
  // Given
  const { submit, service, sql } = await setup()
  await submit()
  const input = {
    actorId: platformId,
    userId: firstUserId,
    idempotencyKey: "unbind-first",
    expectedVersion: 1,
    reason: "账户转交",
    operatorPassword: "operator-password",
  }
  const first = await service.unbind(input)
  await sql`update admin_identity_verification set version=3 where user_id=${firstUserId}`
  // When
  const replay = await service.unbind(input)
  // Then
  expect(replay).toEqual({ ...first, replayed: true })
  const audits = await sql`select id from audit_event where action='identity.unbind'`
  expect(audits).toHaveLength(1)
})
integration("replays an accepted request while local decoder admission is exhausted", async () => {
  // Given
  const { submit, calls } = await setup()
  const first = await submit()
  const decoder = spyOn(imageUpload, "decodeIdentityImage").mockRejectedValue(
    new IdentityError("rate_limited", 429),
  )
  try {
    await expect(submit(secondUserId, "fresh-attempt")).rejects.toMatchObject({
      code: "rate_limited",
      status: 429,
    })
    expect(decoder).toHaveBeenCalledTimes(1)
    // When
    const replay = await submit()
    // Then
    expect(replay.id).toBe(first.id)
    expect(calls()).toBe(1)
    expect(decoder).toHaveBeenCalledTimes(1)
  } finally {
    decoder.mockRestore()
  }
})
integration("rejects another document while face verification is still required", async () => {
  // Given
  const { submit } = await setup()
  await submit()
  const decoder = spyOn(imageUpload, "decodeIdentityImage").mockRejectedValue(
    new IdentityError("rate_limited", 429),
  )
  try {
    // When / Then
    await expect(submit(firstUserId, "another-image")).rejects.toMatchObject({
      code: "identity_document_pending",
      status: 409,
    })
    expect(decoder).toHaveBeenCalledTimes(0)
  } finally {
    decoder.mockRestore()
  }
})
integration("opens business only after the face check passes", async () => {
  let described = 0
  const provider: IdentityProvider = {
    verify: async () => ({
      status: "verified",
      name: "张三丰",
      number: "11010519491231002X",
      code: "200",
      bizCode: "1",
      requestId: "doc",
    }),
    startFace: async (input) => {
      expect(input.name).toBe("张三丰")
      expect(input.number).toBe("11010519491231002X")
      expect(input.returnUrl).toBe("http://127.0.0.1:5173/profile?face=1")
      return { certifyId: "certifyface01", certifyUrl: "https://t.aliyun.com/face" }
    },
    describeFace: async () => {
      described += 1
      return described === 1
        ? { status: "pending", requestId: "face-1" }
        : { status: "passed", requestId: "face-2" }
    },
  }
  const fixture = await setupIdentity(provider)
  database = fixture.database
  const { service, submit, sql } = fixture
  const cipher = createSecretCipher("0123456789abcdef0123456789abcdef")
  const existingNumber = "110105194912310038"
  await sql`insert into admin_identity_verification (
    user_id, status, version, encrypted_name, encrypted_number, masked_name, masked_number,
    cert_no_hmac, hmac_key_version, verified_at
  ) values (
    ${secondUserId}, 'verified', 1, ${cipher.encrypt("李四五")}, ${cipher.encrypt(existingNumber)},
    '李**', '110***********0038',
    ${createHmac("sha256", "0123456789abcdef0123456789abcdef").update(existingNumber).digest("hex")},
    'v1', now()
  )`
  expect(await service.getMe(secondUserId)).toMatchObject({
    status: "verified",
    canAccessBusiness: true,
    maskedName: "李*五",
    maskedNumber: "1101**********0038",
  })
  await submit()
  expect(await service.getAccess(firstUserId)).toMatchObject({
    status: "pending_face",
    canAccessBusiness: false,
  })
  const session = await service.startFace({
    userId: firstUserId,
    clientType: "WEB",
    metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
    origin: "http://127.0.0.1:5173",
  })
  expect(session.certifyUrl).toBe("https://t.aliyun.com/face")
  expect(await service.getMe(firstUserId)).toMatchObject({
    status: "pending_face",
    faceInProgress: true,
    canAccessBusiness: false,
    maskedName: "张*丰",
    maskedNumber: "1101**********002X",
  })
  expect(await service.completeFace(firstUserId)).toMatchObject({
    status: "pending_face",
    faceInProgress: true,
    canAccessBusiness: false,
  })
  expect(await service.completeFace(firstUserId)).toMatchObject({
    status: "verified",
    faceInProgress: false,
    canAccessBusiness: true,
    maskedName: "张*丰",
    maskedNumber: "1101**********002X",
    version: 2,
  })
  const stored = await sql<
    { readonly encryptedName: string; readonly faceCertifyId: string | null }[]
  >`select encrypted_name as "encryptedName", face_certify_id as "faceCertifyId" from admin_identity_verification where user_id=${firstUserId}`
  expect(JSON.stringify(stored)).not.toContain("张三丰")
  expect(JSON.stringify(stored)).not.toContain("11010519491231002X")
  expect(stored[0]?.faceCertifyId).toBe("certifyface01")
})
integration(
  "handles face rejection, expiration, cooldown, and pending_face unbinding",
  async () => {
    let now = new Date("2026-11-22T01:00:00.000Z")
    let failStart = true
    let describeOutcome: { status: "rejected"; errorCode: string; requestId: string } = {
      status: "rejected",
      errorCode: "face_liveness_failed",
      requestId: "face-reject",
    }
    const provider: IdentityProvider = {
      verify: async () => ({
        status: "verified",
        name: "张三",
        number: "11010519491231002X",
        code: "200",
        bizCode: "1",
        requestId: "doc",
      }),
      startFace: async (input) => {
        expect(input.clientType).toBe("H5")
        if (failStart) throw new Error("temporary outage")
        return { certifyId: `certify-${now.getTime()}`, certifyUrl: "https://t.aliyun.com/face" }
      },
      describeFace: async () => describeOutcome,
    }
    const fixture = await setupIdentity(provider, () => now)
    database = fixture.database
    const { service, submit } = fixture
    await expect(
      service.startFace({
        userId: firstUserId,
        metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
        origin: "https://admin.example",
      }),
    ).rejects.toMatchObject({ code: "identity_document_pending", status: 409 })
    await submit()
    await expect(service.completeFace(firstUserId)).rejects.toMatchObject({
      code: "face_not_started",
      status: 409,
    })
    await expect(
      service.startFace({
        userId: firstUserId,
        metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
        origin: "https://admin.example",
      }),
    ).rejects.toMatchObject({ code: "identity_provider_unavailable", status: 503 })
    failStart = false
    await service.startFace({
      userId: firstUserId,
      metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
      origin: "https://admin.example",
    })
    await expect(
      service.startFace({
        userId: firstUserId,
        metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
        origin: "https://admin.example",
      }),
    ).rejects.toMatchObject({ code: "rate_limited", status: 429 })
    const rejected = await service.completeFace(firstUserId)
    expect(rejected).toMatchObject({
      status: "pending_face",
      faceInProgress: false,
      lastErrorCode: "face_liveness_failed",
      canAccessBusiness: false,
    })
    now = new Date(now.getTime() + 11_000)
    await service.startFace({
      userId: firstUserId,
      metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
      origin: "https://admin.example",
    })
    now = new Date(now.getTime() + 36 * 60_000)
    const expired = await service.completeFace(firstUserId)
    expect(expired).toMatchObject({
      status: "pending_face",
      faceInProgress: false,
      lastErrorCode: "face_expired",
    })
    const unbound = await service.unbind({
      actorId: platformId,
      userId: firstUserId,
      idempotencyKey: "unbind-pending-face",
      expectedVersion: expired.version,
      reason: "人脸核身未通过，释放证件绑定",
      operatorPassword: "operator-password",
    })
    expect(unbound).toMatchObject({ status: "unbound", replayed: false })
    expect(await service.getAccess(firstUserId)).toMatchObject({
      status: "unbound",
      faceInProgress: false,
      canAccessBusiness: false,
    })
    describeOutcome = { status: "rejected", errorCode: "face_mismatch", requestId: "unused" }
  },
)
integration("rejects unbind with a stale pending_face version after face passes", async () => {
  const provider: IdentityProvider = {
    verify: async () => ({
      status: "verified",
      name: "张三",
      number: "11010519491231002X",
      code: "200",
      bizCode: "1",
      requestId: "doc",
    }),
    startFace: async () => ({ certifyId: "certify-race", certifyUrl: "https://t.aliyun.com/face" }),
    describeFace: async () => ({ status: "passed", requestId: "face-pass" }),
  }
  const fixture = await setupIdentity(provider)
  database = fixture.database
  const { service, submit } = fixture
  await submit()
  const pendingVersion = (await service.getAccess(firstUserId)).version
  await service.startFace({
    userId: firstUserId,
    metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
    origin: "https://admin.example",
  })
  await service.completeFace(firstUserId)
  await expect(
    service.unbind({
      actorId: platformId,
      userId: firstUserId,
      idempotencyKey: "unbind-stale-pending",
      expectedVersion: pendingVersion,
      reason: "stale version check",
      operatorPassword: "operator-password",
    }),
  ).rejects.toMatchObject({ code: "stale_version", status: 409 })
})

const documentThenFace = (seen: FaceInitInput[]): IdentityProvider => ({
  verify: async () => ({
    status: "verified",
    name: "张三",
    number: "11010519491231002X",
    code: "200",
    bizCode: "1",
    requestId: "doc",
  }),
  startFace: async (input) => {
    seen.push(input)
    return { certifyId: "certify-1", certifyUrl: "https://pay.example/certify" }
  },
})
const pendingFace = async (environment: Readonly<Record<string, string>>) => {
  const seen: FaceInitInput[] = []
  const fixture = await setupIdentity(documentThenFace(seen), undefined, environment)
  database = fixture.database
  await fixture.submit()
  return { ...fixture, seen }
}
integration("alipay face start works without metaInfo", async () => {
  // Given
  const { service, seen } = await pendingFace(alipayFaceEnvironment)
  // When
  const session = await service.startFace({
    userId: firstUserId,
    clientType: "WEB",
    origin: "http://127.0.0.1:5173",
  })
  // Then
  expect(session.certifyId).toBe("certify-1")
  expect(seen).toHaveLength(1)
  expect(seen[0]?.metaInfo).toBeUndefined()
  expect(await service.getMe(firstUserId)).toMatchObject({
    faceProvider: "alipay",
    faceInProgress: true,
  })
})
integration("aliyun face start without metaInfo is rejected with 400 invalid_request", async () => {
  // Given
  const { service, seen } = await pendingFace({})
  // When
  const started = service.startFace({
    userId: firstUserId,
    clientType: "WEB",
    origin: "http://127.0.0.1:5173",
  })
  // Then
  await expect(started).rejects.toMatchObject({ code: "invalid_request", status: 400 })
  expect(seen).toHaveLength(0)
  expect(await service.getMe(firstUserId)).toMatchObject({
    faceProvider: "aliyun",
    faceInProgress: false,
  })
})
for (const [name, environment] of [
  ["aliyun", {}],
  ["alipay", alipayFaceEnvironment],
] as const) {
  integration(`${name} face start rejects a metaInfo that is not a JSON object`, async () => {
    // Given
    const { service, seen } = await pendingFace(environment)
    // When / Then
    for (const metaInfo of ["not-json", "[1,2]", "12"]) {
      await expect(
        service.startFace({
          userId: firstUserId,
          clientType: "WEB",
          metaInfo,
          origin: "http://127.0.0.1:5173",
        }),
      ).rejects.toMatchObject({ code: "invalid_request", status: 400 })
    }
    expect(seen).toHaveLength(0)
  })
}

integration("a repeated provider error is recorded once, not on every poll", async () => {
  // Given
  const outcomes: Array<"unavailable" | "down"> = [
    "unavailable",
    "unavailable",
    "unavailable",
    "down",
    "down",
  ]
  const seen: FaceInitInput[] = []
  const provider: IdentityProvider = {
    ...documentThenFace(seen),
    describeFace: async () => ({
      errorCode:
        outcomes.shift() === "down" ? "face_service_down" : "identity_provider_unavailable",
      requestId: null,
      status: "error",
    }),
  }
  const fixture = await setupIdentity(provider, undefined, alipayFaceEnvironment)
  database = fixture.database
  await fixture.submit()
  await fixture.service.startFace({
    userId: firstUserId,
    clientType: "WEB",
    origin: "http://127.0.0.1:5173",
  })
  // When
  for (let poll = 0; poll < 5; poll += 1) await fixture.service.completeFace(firstUserId)
  // Then
  const audits = await fixture.sql<{ readonly outcome: string }[]>`
    select outcome from audit_event where actor_id=${firstUserId} and action='identity.face'
    order by created_at`
  expect(audits).toHaveLength(2)
  expect(await fixture.service.getMe(firstUserId)).toMatchObject({
    faceInProgress: true,
    lastErrorCode: "face_service_down",
    status: "pending_face",
  })
})

integration(
  "releases expired pending_face bindings after 24 hours and allows self-cancellation",
  async () => {
    let now = new Date("2026-11-05T00:00:00Z")
    const provider: IdentityProvider = {
      verify: async () => ({
        status: "verified",
        name: "张三",
        number: "11010519491231002X",
        code: "200",
        bizCode: "1",
        requestId: "doc",
      }),
      startFace: async () => ({
        certifyId: "certify-cancel",
        certifyUrl: "https://t.aliyun.com/face",
      }),
      describeFace: async () => ({ status: "passed", requestId: "pass-1" }),
    }
    const fixture = await setupIdentity(provider, () => now)
    database = fixture.database
    const { service, submit } = fixture

    // 1. Self-cancel frees pending_face and allows re-submission or another user to use the ID
    await submit(firstUserId, "attempt-self-cancel")
    expect(await service.getMe(firstUserId)).toMatchObject({ status: "pending_face" })
    const cancelled = await service.cancelPendingFace(firstUserId)
    expect(cancelled).toMatchObject({
      maskedName: null,
      maskedNumber: null,
      status: "unverified",
    })

    // 2. 24-hour auto-expiration releases abandoned pending_face so another user isn't blocked
    now = new Date(now.getTime() + 65_000)
    await submit(firstUserId, "attempt-expire")
    expect(await service.getMe(firstUserId)).toMatchObject({ status: "pending_face" })
    now = new Date(now.getTime() + 24 * 60 * 60 * 1000 + 1000)
    expect(await service.cleanupExpired()).toBeGreaterThanOrEqual(1)
    expect(await service.getMe(firstUserId)).toMatchObject({
      maskedName: null,
      maskedNumber: null,
      status: "unverified",
    })
    // Second user can now verify with the same ID number without duplicate_identity conflict
    const secondAttempt = await submit(secondUserId, "attempt-second-user")
    expect(secondAttempt.status).toBe("verified")
  },
)
