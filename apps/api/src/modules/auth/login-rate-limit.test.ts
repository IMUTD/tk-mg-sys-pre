import { describe, expect, it } from "bun:test"

import { createApp } from "../../app"
import { Role } from "../../lib/authorization"
import { createInMemoryAuditRepository } from "../audit/service"
import { createInMemoryLoginRateLimiter, createRedisLoginRateLimiter } from "./login-rate-limit"
import { createAuthService, createInMemoryAuthRepository } from "./service"

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

describe("login rate limiter and password bounds", () => {
  it("rate limits repeated failed logins by (email, ip) and email across rotating IPs", async () => {
    let clock = 1_000_000
    const limiter = createInMemoryLoginRateLimiter({
      emailMaxFailures: 5,
      now: () => clock,
      pairMaxFailures: 3,
      windowMs: 60_000,
    })

    for (let i = 0; i < 3; i += 1) {
      expect(await limiter.check("User@Example.com", "203.0.113.10")).toEqual({ allowed: true })
      await limiter.recordFailure("user@example.com", "203.0.113.10")
    }
    const blockedPair = await limiter.check("user@example.com", "203.0.113.10")
    expect(blockedPair.allowed).toBe(false)

    // Rotating IP still hits email-wide threshold
    await limiter.recordFailure("user@example.com", "203.0.113.11")
    await limiter.recordFailure("user@example.com", "203.0.113.12")
    const blockedEmail = await limiter.check("user@example.com", "203.0.113.99")
    expect(blockedEmail.allowed).toBe(false)

    // Window expires cleanly
    clock += 61_000
    expect(await limiter.check("user@example.com", "203.0.113.10")).toEqual({ allowed: true })
  })

  it("falls back to in-memory limiting when Redis errors", async () => {
    const failingRedis = {
      del: async () => Promise.reject(new Error("redis down")),
      get: async () => Promise.reject(new Error("redis down")),
      incr: async () => Promise.reject(new Error("redis down")),
      pexpire: async () => Promise.reject(new Error("redis down")),
      pttl: async () => Promise.reject(new Error("redis down")),
    }
    const limiter = createRedisLoginRateLimiter(failingRedis, { pairMaxFailures: 2 })
    await limiter.recordFailure("admin@example.com", "10.0.0.1")
    await limiter.recordFailure("admin@example.com", "10.0.0.1")
    const result = await limiter.check("admin@example.com", "10.0.0.1")
    expect(result.allowed).toBe(false)
  })

  it("rejects oversized passwords (>128 chars) with 400 and returns 429 with Retry-After after repeated failures", async () => {
    const auditRepository = createInMemoryAuditRepository()
    const authService = createAuthService(
      createInMemoryAuthRepository([
        {
          email: "admin@example.com",
          groupIds: [],
          id: userId,
          password: "valid-password-123",
          permissions: [],
          role: Role.Administrator,
        },
      ]),
      async (input, stored) => input === stored,
    )
    const app = createApp({
      auditRepository,
      authService,
      loginRateLimiter: createInMemoryLoginRateLimiter({
        emailMaxFailures: 5,
        pairMaxFailures: 2,
        windowMs: 60_000,
      }),
      systemActorId: userId,
    })

    const huge = await app.request("/api/auth/login", {
      body: JSON.stringify({ email: "admin@example.com", password: "a".repeat(129) }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
    expect(huge.status).toBe(400)

    const attempt = (password: string) =>
      app.request("/api/auth/login", {
        body: JSON.stringify({ email: "admin@example.com", password }),
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.7",
        },
        method: "POST",
      })

    expect((await attempt("wrong-one")).status).toBe(401)
    expect((await attempt("wrong-two")).status).toBe(401)

    const throttled = await attempt("valid-password-123")
    expect(throttled.status).toBe(429)
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThan(0)
    await expect(throttled.json()).resolves.toMatchObject({ error: "rate_limited" })
  })
})
