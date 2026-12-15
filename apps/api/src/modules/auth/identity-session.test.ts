import { describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { registerIdentityGate } from "../access/identity-gate"
import { readSessionCookie, resolveSessionPrincipal } from "../access/session-cookie"
import { withIdentityAccess } from "./identity-session"
import { createAuthService, createInMemoryAuthRepository } from "./service"

const userId = "10000000-0000-4000-8000-000000000001"
const access = {
  mode: "enforced" as const,
  required: true,
  canVerify: true,
  status: "unverified" as const,
  canAccessBusiness: false,
  version: 0,
  isPlatformAdmin: false,
}
const setup = async () => {
  const base = createAuthService(
    createInMemoryAuthRepository([
      {
        id: userId,
        email: "admin@example.test",
        password: "test",
        role: "administrator",
        groupIds: [],
        permissions: [],
      },
    ]),
    async (input, stored) => input === stored,
  )
  const auth = withIdentityAccess(base, async () => access)
  const login = await auth.login({ email: "admin@example.test", password: "test" })
  if (login.kind !== "authenticated") throw new Error("Fixture failed to log in")
  return { auth, login, cookie: `tk_mg_session=${login.sessionToken}` }
}

describe("identity session and backend gate", () => {
  test("adds server-derived identity status to login and session", async () => {
    const { auth, login } = await setup()
    expect(login.principal.identity).toEqual(access)
    expect((await auth.session(login.sessionToken))?.identity).toEqual(access)
  })

  test("blocks a business route registered after the gate", async () => {
    const { auth, cookie } = await setup()
    const app = new Hono()
    registerIdentityGate(app, auth)
    app.get("/api/box-service", (c) => c.json({ ok: true }))
    const response = await app.request("/api/box-service", {
      headers: { cookie },
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: "identity_verification_required" })
  })

  test("keeps authentication and identity routes reachable", async () => {
    const { auth, cookie } = await setup()
    const app = new Hono()
    registerIdentityGate(app, auth)
    for (const path of [
      "/api/auth/login",
      "/api/auth/logout",
      "/api/identity-verification/attempts",
    ])
      app.post(path, (c) => c.json({ reached: true }))
    app.get("/api/identity-verification/me", (c) => c.json({ reached: true }))
    for (const path of [
      "/api/auth/login",
      "/api/auth/logout",
      "/api/identity-verification/attempts",
    ])
      expect((await app.request(path, { method: "POST", headers: { cookie } })).status).toBe(200)
    expect(
      (await app.request("/api/identity-verification/me", { headers: { cookie } })).status,
    ).toBe(200)
  })

  test("requires verification before platform identity management", async () => {
    const { auth, cookie } = await setup()
    const app = new Hono()
    registerIdentityGate(app, auth)
    const target = "10000000-0000-4000-8000-000000000002"
    app.get("/api/platform/identity-verifications", (c) => c.json({ reached: true }))
    app.get(`/api/platform/identity-verifications/${target}/attempts`, (c) =>
      c.json({ reached: true }),
    )
    app.post(`/api/platform/identity-verifications/${target}/unbind`, (c) =>
      c.json({ reached: true }),
    )
    expect(
      (await app.request("/api/platform/identity-verifications", { headers: { cookie } })).status,
    ).toBe(403)
    expect(
      (
        await app.request(`/api/platform/identity-verifications/${target}/attempts`, {
          headers: { cookie },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request(`/api/platform/identity-verifications/${target}/unbind`, {
          method: "POST",
          headers: { cookie },
        })
      ).status,
    ).toBe(403)
  })

  test("does not exempt arbitrary paths or different methods", async () => {
    const { auth, cookie } = await setup()
    const app = new Hono()
    registerIdentityGate(app, auth)
    app.post("/api/tasks/notify", (c) => c.json({ reached: true }))
    app.get("/api/identity-verification/attempts", (c) => c.json({ reached: true }))
    expect(
      (await app.request("/api/tasks/notify", { method: "POST", headers: { cookie } })).status,
    ).toBe(403)
    expect(
      (await app.request("/api/identity-verification/attempts", { headers: { cookie } })).status,
    ).toBe(403)
  })

  test("never applies human identity rules to agent callbacks", async () => {
    const { auth } = await setup()
    const app = new Hono()
    registerIdentityGate(app, auth)
    app.post("/agent/heartbeat", (c) => c.json({ reached: true }))
    expect((await app.request("/agent/heartbeat", { method: "POST" })).status).toBe(200)
  })

  test("rechecks access on every session request instead of trusting login state", async () => {
    const { auth, login, cookie } = await setup()
    let allowed = true
    const dynamic = withIdentityAccess(auth, async () => ({
      ...access,
      canAccessBusiness: allowed,
    }))
    const app = new Hono()
    registerIdentityGate(app, dynamic)
    app.get("/api/tasks", (c) => c.json({ reached: true }))
    expect((await app.request("/api/tasks", { headers: { cookie } })).status).toBe(200)
    allowed = false
    expect((await app.request("/api/tasks", { headers: { cookie } })).status).toBe(403)
    await dynamic.logout(login.sessionToken)
    expect((await app.request("/api/tasks", { headers: { cookie } })).status).toBe(401)
  })

  test("rejects duplicate session cookie smuggling with or without whitespace around '='", async () => {
    const { auth, login } = await setup()
    const app = new Hono()
    registerIdentityGate(app, auth)
    app.get("/api/tasks", async (c) => {
      const principal = await resolveSessionPrincipal(c, auth)
      return c.json({ userId: principal?.userId ?? null })
    })

    const smuggledWithSpace = `tk_mg_session =verified-token; tk_mg_session=${login.sessionToken}`
    const smuggledDuplicate = `tk_mg_session=${login.sessionToken}; tk_mg_session=other-token`

    expect(
      readSessionCookie(
        new Request("http://test/api/tasks", { headers: { cookie: smuggledWithSpace } }),
      ),
    ).toBeNull()
    expect(
      readSessionCookie(
        new Request("http://test/api/tasks", { headers: { cookie: smuggledDuplicate } }),
      ),
    ).toBeNull()

    expect(
      (await app.request("/api/tasks", { headers: { cookie: smuggledWithSpace } })).status,
    ).toBe(401)
    expect(
      (await app.request("/api/tasks", { headers: { cookie: smuggledDuplicate } })).status,
    ).toBe(401)
  })
})
