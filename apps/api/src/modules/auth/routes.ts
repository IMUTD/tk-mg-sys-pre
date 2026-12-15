import type { Hono } from "hono"
import { setCookie } from "hono/cookie"
import { z } from "zod"

import { readSessionCookie, SessionCookieName } from "../access/session-cookie"
import { type AuditRepository, writeAuditEvent } from "../audit/service"
import {
  createInMemoryLoginRateLimiter,
  extractClientIp,
  type LoginRateLimiter,
} from "./login-rate-limit"
import type { AuthService } from "./service"

const LoginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
})

type LoginRequest = z.infer<typeof LoginRequestSchema>

const authenticationRequired = { error: "authentication_required" } as const

const readLoginRequest = async (request: Request): Promise<LoginRequest | null> => {
  try {
    const parsed = LoginRequestSchema.safeParse(await request.json())
    return parsed.success ? parsed.data : null
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}

export type AuthRouteOptions = {
  readonly auditRepository?: AuditRepository | undefined
  readonly loginRateLimiter?: LoginRateLimiter | undefined
  readonly systemActorId?: string | undefined
}

const recordLoginAudit = async (
  options: AuthRouteOptions,
  email: string,
  clientIp: string,
  reason: "invalid_credentials" | "rate_limited",
): Promise<void> => {
  if (options.auditRepository === undefined || options.systemActorId === undefined) return
  try {
    await writeAuditEvent(options.auditRepository, {
      action: "auth.login",
      actorId: options.systemActorId,
      metadata: { clientIp, reason },
      outcome: "denied",
      target: `email:${email}`,
    })
  } catch {
    // Do not block auth responses if audit storage is temporarily unavailable.
  }
}

export const registerAuthRoutes = (
  app: Hono,
  authService: AuthService,
  secureCookie = true,
  options: AuthRouteOptions = {},
): void => {
  const rateLimiter = options.loginRateLimiter ?? createInMemoryLoginRateLimiter()

  app.post("/api/auth/login", async (context) => {
    const request = await readLoginRequest(context.req.raw)
    if (request === null) {
      return context.json({ error: "invalid_login_request" }, 400)
    }

    const clientIp = extractClientIp(context.req.raw)
    const limit = await rateLimiter.check(request.email, clientIp)
    if (!limit.allowed) {
      await recordLoginAudit(options, request.email, clientIp, "rate_limited")
      context.header("Retry-After", String(limit.retryAfterSeconds))
      return context.json(
        { error: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds },
        429,
      )
    }

    const result = await authService.login(request)
    switch (result.kind) {
      case "authenticated":
        await rateLimiter.reset(request.email, clientIp)
        setCookie(context, SessionCookieName, result.sessionToken, {
          httpOnly: true,
          maxAge: 60 * 60 * 8,
          path: "/",
          sameSite: "Strict",
          secure: secureCookie,
        })
        return context.json({ user: result.principal })
      case "invalid_credentials":
        await rateLimiter.recordFailure(request.email, clientIp)
        await recordLoginAudit(options, request.email, clientIp, "invalid_credentials")
        return context.json({ error: "invalid_credentials" }, 401)
    }
  })

  app.post("/api/auth/logout", async (context) => {
    const sessionToken = readSessionCookie(context.req.raw)
    if (sessionToken !== null) {
      await authService.logout(sessionToken)
    }
    setCookie(context, SessionCookieName, "", {
      httpOnly: true,
      maxAge: 0,
      path: "/",
      sameSite: "Strict",
      secure: secureCookie,
    })
    return context.body(null, 204)
  })

  app.get("/api/auth/session", async (context) => {
    const sessionToken = readSessionCookie(context.req.raw)
    if (sessionToken === null) {
      return context.json(authenticationRequired, 401)
    }

    const principal = await authService.session(sessionToken)
    if (principal === null) {
      return context.json(authenticationRequired, 401)
    }
    return context.json({ user: principal })
  })
}
