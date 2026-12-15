import type { Context } from "hono"

import type { AuthService, SessionPrincipal } from "../auth/service"

export const SessionCookieName = "tk_mg_session"

const requestPrincipals = new WeakMap<Context, SessionPrincipal>()

/**
 * 严格解析会话 Cookie：
 * 1. 按 `;` 分段，对首 `=` 左侧 trim 后精确比对名称。
 * 2. 若请求同时携带多个同名 `tk_mg_session`（无论 `=` 前是否带空格），一律返回 null，
 *    避免不同解析器取到不同会话造成门禁绕过。
 */
export const readSessionCookie = (request: Request): string | null => {
  const header = request.headers.get("cookie")
  if (header === null || header.length === 0) return null
  let found: string | null = null
  for (const part of header.split(";")) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    if (name !== SessionCookieName) continue
    if (found !== null) return null
    const rawValue = part.slice(eq + 1).trim()
    if (rawValue.length === 0) return null
    try {
      found = decodeURIComponent(rawValue)
    } catch {
      return null
    }
  }
  return found !== null && found.length > 0 ? found : null
}

export const cacheRequestPrincipal = (context: Context, principal: SessionPrincipal): void => {
  requestPrincipals.set(context, principal)
}

export const resolveSessionPrincipal = async (
  context: Context,
  authService: AuthService,
): Promise<SessionPrincipal | null> => {
  const cached = requestPrincipals.get(context)
  if (cached !== undefined) return cached
  const token = readSessionCookie(context.req.raw)
  if (token === null) return null
  const principal = await authService.session(token)
  if (principal !== null) requestPrincipals.set(context, principal)
  return principal
}
