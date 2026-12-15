import type { Hono } from "hono"
import { IdentityAccessUnavailableError } from "../auth/identity-session"
import type { AuthService } from "../auth/service"
import { cacheRequestPrincipal, readSessionCookie } from "./session-cookie"

const exemptions = new Set([
  "POST /api/auth/login",
  "POST /api/auth/logout",
  "GET /api/auth/session",
  "GET /api/identity-verification/me",
  "POST /api/identity-verification/attempts",
  "POST /api/identity-verification/face",
  "POST /api/identity-verification/face/result",
  "POST /api/identity-verification/cancel",
])

const uuid = "[0-9a-fA-F-]{36}"
const attemptPath = new RegExp(`^/api/identity-verification/attempts/${uuid}$`)

export const registerIdentityGate = (app: Hono, auth: AuthService): void => {
  app.use("/api/*", async (context, next) => {
    const { method, path } = context.req
    if (exemptions.has(`${method} ${path}`) || (method === "GET" && attemptPath.test(path)))
      return next()
    const token = readSessionCookie(context.req.raw)
    if (token === null) return context.json({ error: "authentication_required" }, 401)
    try {
      const principal = await auth.session(token)
      if (principal === null) return context.json({ error: "authentication_required" }, 401)
      if (principal.identity?.canAccessBusiness === false)
        return context.json({ error: "identity_verification_required" }, 403)
      cacheRequestPrincipal(context, principal)
    } catch (error) {
      if (error instanceof IdentityAccessUnavailableError)
        return context.json({ error: "identity_access_unavailable" }, 503)
      throw error
    }
    return next()
  })
}
