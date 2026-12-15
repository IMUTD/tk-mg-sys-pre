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

const moneyText = (value: string | number): string => {
  const amount = Number(value)
  if (!Number.isFinite(amount)) return "0.00"
  return amount.toFixed(2)
}

const likePattern = (value: string): string =>
  `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`

const shanghaiDay = (value: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const time = new Date(`${value}T00:00:00+08:00`)
  return Number.isNaN(time.getTime()) ? null : time
}

type ListQuery = {
  readonly from: Date | null
  readonly page: number
  readonly pageSize: number
  readonly q: string
  readonly toExclusive: Date | null
}

const parsePositiveInt = (raw: string | undefined, fallback: number, max: number): number => {
  if (raw === undefined || raw.trim() === "") return fallback
  const parsed = Math.trunc(Number(raw))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(1, parsed))
}

const listQuery = (read: (key: string) => string | undefined): ListQuery | { error: string } => {
  const q = (read("q") ?? "").trim().slice(0, 128)
  const fromText = read("from") ?? ""
  const toText = read("to") ?? ""
  const from = fromText === "" ? null : shanghaiDay(fromText)
  const to = toText === "" ? null : shanghaiDay(toText)
  if ((fromText !== "" && from === null) || (toText !== "" && to === null)) {
    return { error: "无效日期" }
  }
  if (from !== null && to !== null && from.getTime() > to.getTime()) {
    return { error: "开始日期晚于结束日期" }
  }
  return {
    from,
    page: parsePositiveInt(read("page"), 1, 10000),
    pageSize: parsePositiveInt(read("pageSize"), 20, 100),
    q,
    toExclusive: to === null ? null : new Date(to.getTime() + 24 * 60 * 60 * 1000),
  }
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
        service_until: Date | null
      }[]
    >`
      select d.external_id, d.name, d.host, d.service_until
      from device d
      where ${visibleBox(sql)}
      order by d.name
    `
    return context.json({
      boxes: boxes.map((row) => ({
        externalId: row.external_id,
        host: row.host,
        limited: isLimitedHost(row.host),
        name: row.name,
        serviceUntil: row.service_until?.toISOString() ?? null,
      })),
      platformAdmin: true,
    })
  })

  app.get("/api/box-service/orders", async (context) => {
    const viewer = await requirePlatformViewer(authService, auditRepository, context)
    if (viewer instanceof Response) return viewer
    const status = context.req.query("status") ?? ""
    if (
      status !== "" &&
      status !== "pending" &&
      status !== "paid" &&
      status !== "closed" &&
      status !== "refunded"
    ) {
      return context.json({ error: "无效状态" }, 400)
    }
    const query = listQuery((key) => context.req.query(key))
    if ("error" in query) return context.json({ error: query.error }, 400)
    const { from, page, pageSize, q, toExclusive } = query
    const like = likePattern(q)
    const statusFilter = status === "" ? sql`` : sql`and o.status = ${status}`
    const fromFilter = from === null ? sql`` : sql`and o.created_at >= ${from}`
    const toFilter = toExclusive === null ? sql`` : sql`and o.created_at < ${toExclusive}`
    const keyword =
      q === ""
        ? sql``
        : sql`and (
            o.out_trade_no ilike ${like} escape '\\'
            or o.alipay_trade_no ilike ${like} escape '\\'
            or o.external_id ilike ${like} escape '\\'
            or coalesce(d.host, '') ilike ${like} escape '\\'
            or coalesce(d.name, '') ilike ${like} escape '\\'
            or u.email ilike ${like} escape '\\'
            or coalesce(u.display_name, '') ilike ${like} escape '\\'
          )`
    const summaryRows = await sql<
      {
        paid_amount: string
        paid_count: number
        pending_count: number
        refunded_amount: string
        refunded_count: number
      }[]
    >`
      select
        coalesce(sum(o.amount::numeric) filter (where o.status = 'paid'), 0)::text as paid_amount,
        count(*) filter (where o.status = 'paid')::int as paid_count,
        count(*) filter (where o.status = 'pending')::int as pending_count,
        coalesce(sum(o.amount::numeric) filter (where o.status = 'refunded'), 0)::text
          as refunded_amount,
        count(*) filter (where o.status = 'refunded')::int as refunded_count
      from box_service_order o
    `
    const totalRows = await sql<{ total: number }[]>`
      select count(*)::int as total
      from box_service_order o
      left join device d on d.external_id = o.external_id
      join app_user u on u.id = o.buyer_user_id
      where true
        ${statusFilter}
        ${fromFilter}
        ${toFilter}
        ${keyword}
    `
    const rows = await sql<
      {
        alipay_trade_no: string
        amount: string
        buyer_email: string
        buyer_name: string
        created_at: Date
        external_id: string
        host: string
        months: number
        name: string
        device_missing: boolean
        out_trade_no: string
        paid_at: Date | null
        refund_reason: string
        refunded_at: Date | null
        status: string
      }[]
    >`
      select
        o.out_trade_no,
        o.alipay_trade_no,
        o.external_id,
        coalesce(d.host, '') as host,
        coalesce(d.name, '') as name,
        o.months,
        o.amount,
        o.status,
        o.paid_at,
        o.refunded_at,
        o.refund_reason,
        o.created_at,
        o.device_missing,
        u.email as buyer_email,
        coalesce(u.display_name, '') as buyer_name
      from box_service_order o
      left join device d on d.external_id = o.external_id
      join app_user u on u.id = o.buyer_user_id
      where true
        ${statusFilter}
        ${fromFilter}
        ${toFilter}
        ${keyword}
      order by o.created_at desc, o.out_trade_no desc
      limit ${pageSize}
      offset ${(page - 1) * pageSize}
    `
    const summary = summaryRows[0]
    return context.json({
      orders: rows.map((row) => ({
        alipayTradeNo: row.alipay_trade_no,
        amount: moneyText(row.amount),
        buyerEmail: row.buyer_email,
        buyerName: row.buyer_name,
        createdAt: row.created_at.toISOString(),
        deviceMissing: row.device_missing,
        externalId: row.external_id,
        host: row.host,
        months: row.months,
        name: row.name,
        outTradeNo: row.out_trade_no,
        paidAt: row.paid_at?.toISOString() ?? null,
        refundReason: row.refund_reason,
        refundedAt: row.refunded_at?.toISOString() ?? null,
        status: row.status,
      })),
      page,
      pageSize,
      scope: "all",
      summary: {
        paidAmount: moneyText(summary?.paid_amount ?? "0"),
        paidCount: summary?.paid_count ?? 0,
        pendingCount: summary?.pending_count ?? 0,
        refundedAmount: moneyText(summary?.refunded_amount ?? "0"),
        refundedCount: summary?.refunded_count ?? 0,
      },
      total: totalRows[0]?.total ?? 0,
    })
  })

  // Fee records are written by init-tool into box_fee; this side only reads them.
  app.get("/api/box-service/fees", async (context) => {
    const viewer = await requirePlatformViewer(authService, auditRepository, context)
    if (viewer instanceof Response) return viewer
    const query = listQuery((key) => context.req.query(key))
    if ("error" in query) return context.json({ error: query.error }, 400)
    const { from, page, pageSize, q, toExclusive } = query
    const empty = {
      available: false,
      fees: [],
      page,
      pageSize,
      scope: "all",
      summary: { amount: "0.00", count: 0 },
      total: 0,
    }
    const table = await sql<{ present: boolean }[]>`
      select to_regclass('public.box_fee') is not null as present
    `
    if (table[0]?.present !== true) return context.json(empty)
    const like = likePattern(q)
    const fromFilter = from === null ? sql`` : sql`and f.created_at >= ${from}`
    const toFilter = toExclusive === null ? sql`` : sql`and f.created_at < ${toExclusive}`
    const keyword =
      q === ""
        ? sql``
        : sql`and (
            f.box_id ilike ${like} escape '\\'
            or f.note ilike ${like} escape '\\'
            or coalesce(d.host, '') ilike ${like} escape '\\'
            or coalesce(d.name, '') ilike ${like} escape '\\'
            or coalesce(u.email, '') ilike ${like} escape '\\'
            or coalesce(u.display_name, '') ilike ${like} escape '\\'
          )`
    const filtered = () => sql`
      from box_fee f
      left join device d on d.external_id = f.box_id
      left join app_user u on u.id = d.assignee_user_id
      where true
        ${fromFilter}
        ${toFilter}
        ${keyword}
    `
    const totals = await sql<{ amount: string; count: number }[]>`
      select coalesce(sum(f.amount_yuan), 0)::text as amount, count(*)::int as count
      ${filtered()}
    `
    const rows = await sql<
      {
        amount_yuan: number
        box_id: string
        created_at: Date
        host: string
        id: string
        name: string
        note: string
        owner_email: string
        owner_name: string
      }[]
    >`
      select
        f.id::text as id,
        f.box_id,
        f.amount_yuan,
        f.note,
        f.created_at,
        coalesce(d.host, '') as host,
        coalesce(d.name, '') as name,
        coalesce(u.email, '') as owner_email,
        coalesce(u.display_name, '') as owner_name
      ${filtered()}
      order by f.created_at desc, f.id desc
      limit ${pageSize}
      offset ${(page - 1) * pageSize}
    `
    return context.json({
      ...empty,
      available: true,
      fees: rows.map((row) => ({
        amount: moneyText(row.amount_yuan),
        boxId: row.box_id,
        createdAt: row.created_at.toISOString(),
        host: row.host,
        id: row.id,
        name: row.name,
        note: row.note,
        ownerEmail: row.owner_email,
        ownerName: row.owner_name,
      })),
      summary: {
        amount: moneyText(totals[0]?.amount ?? "0"),
        count: totals[0]?.count ?? 0,
      },
      total: totals[0]?.count ?? 0,
    })
  })
}
