import { afterEach, expect, it } from "bun:test"
import { Hono } from "hono"
import { hasConfiguredTestDatabase, type MigratedTestDatabase } from "../../db/test-database"
import { Role } from "../../lib/authorization"
import { createAuthService, createInMemoryAuthRepository } from "../auth/service"
import { registerIdentityRoutes } from "./routes"
import { alipayFaceEnvironment, firstUserId, platformId, setupIdentity } from "./test-fixtures"
import { ConsentVersion, type IdentityProvider } from "./types"

const integration = hasConfiguredTestDatabase ? it : it.skip
let database: MigratedTestDatabase | null = null
afterEach(async () => {
  await database?.close()
  database = null
})
const setup = async (
  provider?: IdentityProvider,
  environment: Readonly<Record<string, string>> = {},
) => {
  const fixture = await setupIdentity(provider, undefined, environment)
  database = fixture.database
  const authService = createAuthService(
    createInMemoryAuthRepository([
      {
        id: firstUserId,
        email: "first@test.test",
        password: "pw",
        role: Role.Administrator,
        groupIds: [],
        permissions: [],
      },
      {
        id: platformId,
        email: "platform@test.test",
        password: "pw",
        role: Role.Administrator,
        groupIds: [],
        permissions: [],
      },
    ]),
    async (a, b) => a === b,
  )
  const login = await authService.login({ email: "first@test.test", password: "pw" })
  if (login.kind !== "authenticated") throw new Error("fixture login failed")
  const app = new Hono()
  registerIdentityRoutes(app, { authService, service: fixture.service })
  const cookie = `tk_mg_session=${login.sessionToken}`
  const form = () => {
    const body = new FormData()
    body.set("frontImage", new File([fixture.bytes], "front.png", { type: "image/png" }))
    body.set("consentAccepted", "true")
    body.set("consentVersion", ConsentVersion)
    return body
  }
  return { ...fixture, app, cookie, form }
}
integration("requires authentication before returning identity state", async () => {
  // Given
  const { app } = await setup()
  // When
  const response = await app.request("/api/identity-verification/me")
  // Then
  expect(response.status).toBe(401)
  expect(response.headers.get("cache-control")).toBe("no-store")
})
integration("blocks init-tool administrators from platform identity list", async () => {
  // Given
  const { app, cookie } = await setup()
  // When
  const response = await app.request("/api/platform/identity-verifications", {
    headers: { cookie },
  })
  // Then
  expect(response.status).toBe(403)
  expect(response.headers.get("cache-control")).toBe("no-store")
})
integration("rejects a foreign Origin before a paid attempt", async () => {
  // Given
  const { app, cookie, form, calls } = await setup()
  // When
  const response = await app.request("http://localhost/api/identity-verification/attempts", {
    method: "POST",
    headers: { cookie, origin: "https://evil.example", "Idempotency-Key": "attempt-http" },
    body: form(),
  })
  // Then
  expect(response.status).toBe(403)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(calls()).toBe(0)
})
integration("verifies through HTTP and exposes only masked identity", async () => {
  // Given
  const { app, cookie, form } = await setup()
  // When
  const response = await app.request("http://localhost/api/identity-verification/attempts", {
    method: "POST",
    headers: { cookie, origin: "http://localhost", "Idempotency-Key": "attempt-http" },
    body: form(),
  })
  const state = await app.request("/api/identity-verification/me", { headers: { cookie } })
  // Then
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(state.headers.get("cache-control")).toBe("no-store")
  const text = await state.text()
  expect(text).toContain('"status":"pending_face"')
  expect(text).not.toContain("11010519491231002X")
  expect(text).not.toContain("张三")
  expect(text).not.toContain("encrypted")
  expect(text).not.toContain("hmac")
})
integration(
  "completes face verification over HTTP and rejects invalid metaInfo or foreign origin",
  async () => {
    let receivedClientType: string | undefined
    const { app, cookie, form } = await setup({
      verify: async () => ({
        status: "verified",
        name: "张三",
        number: "11010519491231002X",
        code: "200",
        bizCode: "1",
        requestId: "doc-req",
      }),
      startFace: async (input) => {
        receivedClientType = input.clientType
        return { certifyId: "http-face-certify-id", certifyUrl: "https://t.aliyun.com/face" }
      },
      describeFace: async () => ({ status: "passed", requestId: "face-ok" }),
    })
    const doc = await app.request("http://localhost/api/identity-verification/attempts", {
      method: "POST",
      headers: { cookie, origin: "http://localhost", "Idempotency-Key": "attempt-face-http" },
      body: form(),
    })
    expect(doc.status).toBe(200)
    const crossSite = await app.request("http://localhost/api/identity-verification/face", {
      method: "POST",
      headers: { cookie, origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ metaInfo: JSON.stringify({ zimVer: "3.0.0" }) }),
    })
    expect(crossSite.status).toBe(403)
    const invalidMeta = await app.request("http://localhost/api/identity-verification/face", {
      method: "POST",
      headers: { cookie, origin: "http://localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ metaInfo: "not-json" }),
    })
    expect(invalidMeta.status).toBe(400)
    const started = await app.request("http://localhost/api/identity-verification/face", {
      method: "POST",
      headers: { cookie, origin: "http://localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ clientType: "WEB", metaInfo: JSON.stringify({ zimVer: "3.0.0" }) }),
    })
    expect(started.status).toBe(200)
    expect(receivedClientType).toBe("WEB")
    const mePending = await app.request("/api/identity-verification/me", { headers: { cookie } })
    const pendingText = await mePending.text()
    expect(pendingText).toContain('"faceInProgress":true')
    expect(pendingText).not.toContain("http-face-certify-id")
    const finished = await app.request("http://localhost/api/identity-verification/face/result", {
      method: "POST",
      headers: { cookie, origin: "http://localhost" },
    })
    expect(finished.status).toBe(200)
    expect(await finished.json()).toMatchObject({
      status: "verified",
      canAccessBusiness: true,
      faceInProgress: false,
    })
  },
)

const documentThenFaceProvider = (): IdentityProvider => ({
  verify: async () => ({
    status: "verified",
    name: "张三",
    number: "11010519491231002X",
    code: "200",
    bizCode: "1",
    requestId: "doc-req",
  }),
  startFace: async () => ({ certifyId: "alipay-certify", certifyUrl: "https://pay.example/c" }),
})
const startOverHttp = async (
  fixture: Awaited<ReturnType<typeof setup>>,
  body: Record<string, unknown>,
) => {
  const { app, cookie, form } = fixture
  const doc = await app.request("http://localhost/api/identity-verification/attempts", {
    method: "POST",
    headers: { cookie, origin: "http://localhost", "Idempotency-Key": "attempt-face-provider" },
    body: form(),
  })
  expect(doc.status).toBe(200)
  return app.request("http://localhost/api/identity-verification/face", {
    method: "POST",
    headers: { cookie, origin: "http://localhost", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}
integration(
  "alipay face start over HTTP needs no metaInfo and /me reports the provider",
  async () => {
    // Given
    const fixture = await setup(documentThenFaceProvider(), alipayFaceEnvironment)
    // When
    const started = await startOverHttp(fixture, { clientType: "WEB" })
    // Then
    expect(started.status).toBe(200)
    expect(await started.json()).toEqual({
      certifyId: "alipay-certify",
      certifyUrl: "https://pay.example/c",
    })
    const me = await fixture.app.request("/api/identity-verification/me", {
      headers: { cookie: fixture.cookie },
    })
    expect(await me.json()).toMatchObject({ faceProvider: "alipay", faceInProgress: true })
  },
)
integration("aliyun face start over HTTP without metaInfo is a 400", async () => {
  // Given
  const fixture = await setup(documentThenFaceProvider())
  // When
  const started = await startOverHttp(fixture, { clientType: "WEB" })
  // Then
  expect(started.status).toBe(400)
  const me = await fixture.app.request("/api/identity-verification/me", {
    headers: { cookie: fixture.cookie },
  })
  expect(await me.json()).toMatchObject({ faceProvider: "aliyun", faceInProgress: false })
})
