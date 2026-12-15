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

type BoxesBody = {
  readonly boxes: readonly { externalId: string; ownerEmail: string; ownerName: string }[]
}

const readJson = async <Body>(response: Promise<Response>): Promise<Body> =>
  (await (await response).json()) as Body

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
    "denies non-platform accounts on /api/box-service and records denied audits",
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
      const tokens = [
        await fixture.sessionFor(member.id),
        await fixture.sessionFor(adminAId),
        await fixture.sessionFor(unmarkedAdminId),
      ]

      expect((await fixture.request("", "/api/box-service")).status).toBe(401)
      for (const token of tokens) {
        expect((await fixture.request(token, "/api/box-service")).status).toBe(403)
      }

      const denied = await fixture.database.client<{ count: number }[]>`
        select count(*)::int as count from audit_event
        where action = 'box_service.access' and outcome = 'denied'
      `
      expect(denied[0]?.count).toBe(tokens.length)
    },
  )

  databaseIntegrationTest(
    "treats only the marked platform account as allowed and removes order/fee/payment routes",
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
      const platform = await fixture.sessionFor(platformId)
      const operator = await fixture.sessionFor(operatorId)
      const adminA = await fixture.sessionFor(adminAId)

      const platformBoxes = await readJson<BoxesBody>(fixture.request(platform, "/api/box-service"))
      expect(
        platformBoxes.boxes
          .map((box) => ({
            externalId: box.externalId,
            ownerEmail: box.ownerEmail,
            ownerName: box.ownerName,
          }))
          .sort((a, b) => a.externalId.localeCompare(b.externalId)),
      ).toEqual([
        { externalId: "box-a", ownerEmail: "a@test.internal", ownerName: "甲" },
        { externalId: "box-b", ownerEmail: "b@test.internal", ownerName: "乙" },
        { externalId: "box-free", ownerEmail: "", ownerName: "" },
      ])
      for (const token of [operator, adminA, unmarked]) {
        expect((await fixture.request(token, "/api/box-service")).status).toBe(403)
      }

      // Removed box order, fee, and Alipay payment endpoints are no longer mounted.
      expect((await fixture.request(platform, "/api/box-service/orders")).status).toBe(404)
      expect((await fixture.request(platform, "/api/box-service/fees")).status).toBe(404)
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
})
