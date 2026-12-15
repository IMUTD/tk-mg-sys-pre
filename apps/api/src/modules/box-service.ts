import type { Context, Hono } from "hono"
import type { Sql } from "postgres"

import { isPlatformScope } from "../lib/authorization"
import { sessionPrincipal } from "./access/page-authorization"
import { AuditOutcome, type AuditRepository, writeAuditEvent } from "./audit/service"
import type { AuthService, SessionPrincipal } from "./auth/service"
import { isLimitedHost } from "./box-service-limit"

const audit = async (
  repository: AuditRepository,
  input: Parameters<typeof writeAuditEvent>[1],
): Promise<void> => {
  try {
    await writeAuditEvent(repository, input)
  } catch {
    console.error("box service audit failed")
  }
}

const requirePlatformViewer = async (
  authService: AuthService,
  auditRepository: AuditRepository,
  context: Context,
): Promise<SessionPrincipal | Response> => {
  const principal = await sessionPrincipal(context, authService)
  if (principal === null) return context.json({ error: "未登录" }, 401)
  if (!isPlatformScope(principal.scope)) {
    await audit(auditRepository, {
      action: "box_service.access",
      actorId: principal.userId,
      metadata: { method: context.req.method },
      outcome: AuditOutcome.Denied,
      target: context.req.path,
    })
    return context.json({ error: "只有平台方可以访问盒子时长" }, 403)
  }
  return principal
}

// Box service management is platform-only; all boxes with an external ID are visible.
const visibleBox = (db: Sql) => db`d.external_id is not null and d.external_id <> ''`

export const registerBoxService = (
  app: Hono,
  sql: Sql,
  authService: AuthService,
  auditRepository: AuditRepository,
): void => {
  app.get("/api/box-service", async (context) => {
    const viewer = await requirePlatformViewer(authService, auditRepository, context)
    if (viewer instanceof Response) return viewer
    const boxes = await sql<
      {
        external_id: string
        host: string
        name: string
        owner_email: string
        owner_name: string
        service_until: Date | null
      }[]
    >`
      select
        d.external_id,
        d.name,
        d.host,
        d.service_until,
        coalesce(u.display_name, '') as owner_name,
        coalesce(u.email, '') as owner_email
      from device d
      left join app_user u on u.id = d.assignee_user_id
      where ${visibleBox(sql)}
      order by d.name
    `
    return context.json({
      boxes: boxes.map((row) => ({
        externalId: row.external_id,
        host: row.host,
        limited: isLimitedHost(row.host),
        name: row.name,
        ownerEmail: row.owner_email,
        ownerName: row.owner_name,
        serviceUntil: row.service_until?.toISOString() ?? null,
      })),
      platformAdmin: true,
    })
  })
}
