import { afterEach, describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"

import { Hono } from "hono"

import {
  createMigratedTestDatabase,
  hasConfiguredTestDatabase,
  type MigratedTestDatabase,
} from "../db/test-database"
import { Role, UserIdSchema } from "../lib/authorization"
import { createPostgresAuditRepository } from "./audit/service"
import { createPostgresAuthRepository } from "./auth/postgres-repository"
import { createAuthService } from "./auth/service"
import { registerBoxService } from "./box-service"
import { createPostgresPagePermissionRepository } from "./members/page-permission-repository"
import { createPostgresMemberRepository } from "./members/repository"
import { createMemberService, MemberCreateSchema } from "./members/service"

const databaseIntegrationTest = hasConfiguredTestDatabase ? it : it.skip

const platformId = "10000000-0000-4000-8000-000000000001"
const adminAId = "10000000-0000-4000-8000-00000000000a"
const adminBId = "10000000-0000-4000-8000-00000000000b"
const operatorId = "10000000-0000-4000-8000-0000000000a1"
const unmarkedAdminId = "10000000-0000-4000-8000-0000000000c1"
const groupAId = "20000000-0000-4000-8000-00000000000a"
const groupBId = "20000000-0000-4000-8000-00000000000b"
const unassignedGroupId = "20000000-0000-4000-8000-000000000000"

let activeDatabase: MigratedTestDatabase | null = null

afterEach(async () => {
  if (activeDatabase !== null) {
    await activeDatabase.close()
    activeDatabase = null
  }
})

type Fixture = {
  readonly database: MigratedTestDatabase
  readonly request: (token: string, path: string, init?: RequestInit) => Promise<Response>
  readonly sessionFor: (userId: string) => Promise<string>
}

const setup = async (): Promise<Fixture> => {
  const database = await createMigratedTestDatabase()
  activeDatabase = database
  const sql = database.client
  await sql`
    insert into access_group (id, name) values
      (${groupAId}, 'group-a'), (${groupBId}, 'group-b'), (${unassignedGroupId}, 'unassigned')
  `
  await sql`
    insert into app_user (id, email, display_name, password_hash, role, provisioned_by, is_platform) values
      (${platformId}, 'platform@test.internal', '平台', 'x', 'administrator', 'sys', true),
      (${adminAId}, 'a@test.internal', '甲', 'x', 'administrator', 'init-tool', false),
      (${adminBId}, 'b@test.internal', '乙', 'x', 'administrator', 'init-tool', false)
  `
  await sql`
    insert into user_group (user_id, group_id) values (${adminAId}, ${groupAId}), (${adminBId}, ${groupBId})
  `
  await sql`
    insert into device (group_id, external_id, host, name, model, assignee_user_id) values
      (${groupAId}, 'box-a', '10.0.0.1', 'A1', 'm', ${adminAId}),
      (${groupBId}, 'box-b', '10.0.0.2', 'B1', 'm', ${adminBId}),
      (${unassignedGroupId}, 'box-free', '10.0.0.3', 'F1', 'm', null)
  `
  const app = new Hono()
  registerBoxService(
    app,
    sql,
    createAuthService(createPostgresAuthRepository(sql)),
    createPostgresAuditRepository(sql),
  )
  return {
    database,
    request: async (token, path, init) =>
      app.request(path, {
        ...init,
        headers: { ...(init?.headers ?? {}), cookie: `tk_mg_session=${token}` },
      }),
    sessionFor: async (userId) => {
      const token = crypto.randomUUID()
      const hash = createHash("sha256").update(token).digest("hex")
      await sql`
        insert into app_session (id, user_id, token_hash, expires_at)
        values (${crypto.randomUUID()}, ${userId}, ${hash}, now() + interval '1 hour')
      `
      return token
    },
  }
}

type OrdersBody = {
  readonly orders: readonly {
    buyerEmail?: string
    deviceMissing: boolean
    outTradeNo: string
    status: string
  }[]
  readonly scope: string
  readonly summary: {
    readonly paidAmount: string
    readonly paidCount: number
    readonly pendingCount: number
    readonly refundedAmount: string
    readonly refundedCount: number
  }
  readonly total: number
}
type BoxesBody = { readonly boxes: readonly { externalId: string }[] }
type FeesBody = {
  readonly available: boolean
  readonly fees: readonly { amount: string; boxId: string; ownerEmail?: string }[]
  readonly scope: string
  readonly summary: { amount: string; count: number }
  readonly total: number
}

const readJson = async <Body>(response: Promise<Response>): Promise<Body> =>
  (await (await response).json()) as Body

const createBoxFeeTable = async (database: MigratedTestDatabase): Promise<void> => {
  // Same shape init-tool creates; this repository never creates it in production.
  await database.client`
    create table box_fee (
      id uuid primary key default gen_random_uuid(),
      box_id text not null,
      amount_yuan int not null,
      note text not null default '',
      created_at timestamptz not null default now()
    )
  `
  await database.client`
    insert into box_fee (box_id, amount_yuan, note) values
      ('box-a', 30, 'a fee'), ('box-b', 50, 'b fee'), ('box-free', 70, 'free fee')
  `
}

const insertOrder = async (
  database: MigratedTestDatabase,
  outTradeNo: string,
  buyer: string,
  externalId: string,
  status = "pending",
  deviceMissing = false,
): Promise<void> => {
  await database.client`
    insert into box_service_order (out_trade_no, external_id, buyer_user_id, months, amount, status, device_missing)
    values (${outTradeNo}, ${externalId}, ${buyer}, 1, '100.00', ${status}, ${deviceMissing})
  `
}

describe("box service PostgreSQL integration", () => {
  databaseIntegrationTest("records the creator as parent of a new member", async () => {
    const fixture = await setup()
    const service = createMemberService({
      auditRepository: createPostgresAuditRepository(fixture.database.client),
      pagePermissions: createPostgresPagePermissionRepository(fixture.database.client),
      repository: createPostgresMemberRepository(fixture.database.client),
    })

    const member = await service.create(
      UserIdSchema.parse(adminAId),
      MemberCreateSchema.parse({
        email: "operator@test.internal",
        password: "Password123!",
        role: Role.Operator,
      }),
    )

    const rows = await fixture.database.client<{ parent: string | null; provisioned: string }[]>`
      select parent_user_id::text as parent, provisioned_by as provisioned
      from app_user where id = ${member.id}
    `
    expect(rows[0]).toEqual({ parent: adminAId, provisioned: "sys" })
  })

  databaseIntegrationTest(
    "denies non-platform accounts on every box-service endpoint and records denied audits",
    async () => {
      const fixture = await setup()
      const service = createMemberService({
        auditRepository: createPostgresAuditRepository(fixture.database.client),
        pagePermissions: createPostgresPagePermissionRepository(fixture.database.client),
        repository: createPostgresMemberRepository(fixture.database.client),
      })
      const member = await service.create(
        UserIdSchema.parse(adminAId),
        MemberCreateSchema.parse({
          email: "second@test.internal",
          password: "Password123!",
          role: Role.Operator,
        }),
      )
      await fixture.database.client`
        insert into app_user (id, email, display_name, password_hash, role, provisioned_by, is_platform, is_customer)
        values (${unmarkedAdminId}, 'customer@test.internal', '客户方', 'x', 'administrator', 'sys', false, true)
      `
      await createBoxFeeTable(fixture.database)
      const tokens = [
        await fixture.sessionFor(member.id),
        await fixture.sessionFor(adminAId),
        await fixture.sessionFor(unmarkedAdminId),
      ]

      expect((await fixture.request("", "/api/box-service")).status).toBe(401)
      expect((await fixture.request("", "/api/box-service/orders")).status).toBe(401)
      expect((await fixture.request("", "/api/box-service/fees")).status).toBe(401)

      for (const token of tokens) {
        expect((await fixture.request(token, "/api/box-service")).status).toBe(403)
        expect((await fixture.request(token, "/api/box-service/orders")).status).toBe(403)
        expect((await fixture.request(token, "/api/box-service/fees")).status).toBe(403)
      }

      const denied = await fixture.database.client<{ count: number }[]>`
        select count(*)::int as count from audit_event
        where action = 'box_service.access' and outcome = 'denied'
      `
      expect(denied[0]?.count).toBe(tokens.length * 3)
    },
  )

  databaseIntegrationTest(
    "treats only the marked platform account as allowed and removes online payment routes",
    async () => {
      const fixture = await setup()
      await fixture.database.client`
        insert into app_user (id, email, display_name, password_hash, role, provisioned_by, parent_user_id)
        values (${operatorId}, 'op@test.internal', '运营', 'x', 'operator', 'sys', ${adminAId})
      `
      await fixture.database.client`
        insert into app_user (id, email, display_name, password_hash, role, provisioned_by, is_platform)
        values (${unmarkedAdminId}, 'sys-admin@test.internal', '系统建管理员', 'x', 'administrator', 'sys', false)
      `
      const unmarked = await fixture.sessionFor(unmarkedAdminId)
      await insertOrder(fixture.database, "order-a", adminAId, "box-a", "paid")
      await insertOrder(fixture.database, "order-b", adminBId, "box-b", "refunded")
      await insertOrder(fixture.database, "order-gone", operatorId, "box-gone", "paid", true)
      const platform = await fixture.sessionFor(platformId)
      const operator = await fixture.sessionFor(operatorId)
      const adminA = await fixture.sessionFor(adminAId)

      const platformOrders = await readJson<OrdersBody>(
        fixture.request(platform, "/api/box-service/orders"),
      )
      const refundedOrders = await readJson<OrdersBody>(
        fixture.request(platform, "/api/box-service/orders?status=refunded"),
      )
      const platformBoxes = await readJson<BoxesBody>(fixture.request(platform, "/api/box-service"))

      expect(platformOrders.scope).toBe("all")
      expect(platformOrders.total).toBe(3)
      expect(platformOrders.summary).toEqual({
        paidAmount: "200.00",
        paidCount: 2,
        pendingCount: 0,
        refundedAmount: "100.00",
        refundedCount: 1,
      })
      expect(platformOrders.orders.find((row) => row.outTradeNo === "order-gone")).toMatchObject({
        deviceMissing: true,
        status: "paid",
      })
      expect(refundedOrders.orders.map((row) => row.outTradeNo)).toEqual(["order-b"])
      expect(
        platformBoxes.boxes.map((box: { externalId: string }) => box.externalId).sort(),
      ).toEqual(["box-a", "box-b", "box-free"])
      for (const token of [operator, adminA, unmarked]) {
        expect((await fixture.request(token, "/api/box-service")).status).toBe(403)
        expect((await fixture.request(token, "/api/box-service/orders")).status).toBe(403)
      }

      // Removed Alipay payment endpoints are no longer mounted.
      expect(
        (
          await fixture.request(platform, "/api/box-service/orders", {
            body: JSON.stringify({ externalId: "box-a", months: 1 }),
            headers: { "content-type": "application/json" },
            method: "POST",
          })
        ).status,
      ).toBe(404)
      expect(
        (
          await fixture.request(platform, "/api/box-service/orders/reconcile", {
            body: JSON.stringify({ outTradeNo: "order-a" }),
            headers: { "content-type": "application/json" },
            method: "POST",
          })
        ).status,
      ).toBe(404)
      expect(
        (
          await fixture.request(platform, "/api/box-service/orders/order-a/refund", {
            body: JSON.stringify({ reason: "测试" }),
            headers: { "content-type": "application/json" },
            method: "POST",
          })
        ).status,
      ).toBe(404)
      expect((await fixture.request("", "/api/pay/alipay/notify", { method: "POST" })).status).toBe(
        404,
      )
    },
  )

  databaseIntegrationTest("restricts fee records to the platform account", async () => {
    const fixture = await setup()
    const platform = await fixture.sessionFor(platformId)
    const adminA = await fixture.sessionFor(adminAId)
    const missing = await readJson<FeesBody>(fixture.request(platform, "/api/box-service/fees"))
    await createBoxFeeTable(fixture.database)

    const all = await readJson<FeesBody>(fixture.request(platform, "/api/box-service/fees"))
    const denied = await fixture.request(adminA, "/api/box-service/fees")
    const searched = await readJson<FeesBody>(
      fixture.request(platform, "/api/box-service/fees?q=%E4%B9%99"),
    )

    expect(missing).toMatchObject({ available: false, total: 0 })
    expect(all).toMatchObject({ available: true, scope: "all", total: 3 })
    expect(all.summary).toEqual({ amount: "150.00", count: 3 })
    expect(denied.status).toBe(403)
    expect(searched.fees.map((row: { boxId: string }) => row.boxId)).toEqual(["box-b"])
  })

  databaseIntegrationTest(
    "truncates fractional and invalid pagination parameters instead of failing with 500",
    async () => {
      const fixture = await setup()
      await createBoxFeeTable(fixture.database)
      await insertOrder(fixture.database, "order-a", adminAId, "box-a", "paid")
      const platform = await fixture.sessionFor(platformId)

      const ordersRes = await fixture.request(
        platform,
        "/api/box-service/orders?page=1.3&pageSize=10.5",
      )
      expect(ordersRes.status).toBe(200)
      expect(await ordersRes.json()).toMatchObject({ page: 1, pageSize: 10, total: 1 })

      const feesRes = await fixture.request(platform, "/api/box-service/fees?page=abc&pageSize=0")
      expect(feesRes.status).toBe(200)
      expect(await feesRes.json()).toMatchObject({ page: 1, pageSize: 1, total: 3 })
    },
  )
})
