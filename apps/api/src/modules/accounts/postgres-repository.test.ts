import { afterEach, describe, expect, it } from "bun:test"

import { createApp } from "../../app"
import {
  createMigratedTestDatabase,
  hasConfiguredTestDatabase,
  type MigratedTestDatabase,
} from "../../db/test-database"
import { Permission, Role, UserIdSchema } from "../../lib/authorization"
import { createSecretCipher } from "../../lib/crypto"
import { createPostgresAuditRepository } from "../audit/service"
import { createAuthService, createInMemoryAuthRepository } from "../auth/service"
import { createPostgresAccountRepository } from "./repository"
import { createAccountService } from "./service"

const databaseIntegrationTest = hasConfiguredTestDatabase ? it : it.skip
const groupId = "11111111-1111-4111-8111-111111111111"
const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const accountSecret = "plain-account-secret"
let activeDatabase: MigratedTestDatabase | null = null

afterEach(async () => {
  if (activeDatabase !== null) {
    await activeDatabase.close()
    activeDatabase = null
  }
})

describe("PostgreSQL account repository", () => {
  databaseIntegrationTest(
    "seals resource credentials on create and preserves them when editing extra",
    async () => {
      activeDatabase = await createMigratedTestDatabase()
      const client = activeDatabase.client
      await client`insert into access_group(id,name) values (${groupId},'Resource credentials')`
      await client`insert into app_user(id,email,password_hash,role)
      values (${actorId},'resource@example.test','unused','operator')`
      const accountService = createAccountService({
        auditRepository: createPostgresAuditRepository(client),
        cipher: createSecretCipher("12345678901234567890123456789012"),
        repository: createPostgresAccountRepository(client),
      })
      const resourceSecrets = {
        emailPassword: "private-email-password",
        msToken: "private-ms-token",
        pop3Password: "private-pop3-password",
      }
      const created = await accountService.create(UserIdSchema.parse(actorId), groupId, {
        identifier: "resource-account",
        name: "Resource account",
        note: "",
        secret: accountSecret,
        status: "ready",
        tags: [],
        resourceSecrets,
        extra: {
          task_param_copy: {
            parsed_reg_resource: { email: "resource@example.test", ...resourceSecrets },
          },
        },
      })
      const stored =
        await client`select extra,encrypted_secret from operation_account where id = ${created.id}`
      for (const value of Object.values(resourceSecrets)) {
        expect(JSON.stringify(created)).not.toContain(value)
        expect(JSON.stringify(stored)).not.toContain(value)
      }
      expect(created.extra).not.toHaveProperty("sealed")
      const edited = await accountService.update(UserIdSchema.parse(actorId), groupId, created.id, {
        extra: {
          nickname: "Renamed",
          task_param_copy: { parsed_reg_resource: { email: "updated@example.test" } },
        },
      })
      expect(edited?.extra).not.toHaveProperty("sealed")
      expect(
        await accountService.reveal(UserIdSchema.parse(actorId), groupId, [created.id]),
      ).toEqual([{ id: created.id, password: accountSecret, totp: "", ...resourceSecrets }])
      await accountService.update(UserIdSchema.parse(actorId), groupId, created.id, {
        resourceSecrets: { msToken: "rotated-ms-token" },
      })
      expect(
        await accountService.reveal(UserIdSchema.parse(actorId), groupId, [created.id]),
      ).toEqual([
        {
          id: created.id,
          password: accountSecret,
          totp: "",
          ...resourceSecrets,
          msToken: "rotated-ms-token",
        },
      ])
    },
  )
  databaseIntegrationTest(
    "encrypts an account secret at rest and masks it from the list API",
    async () => {
      // Given
      activeDatabase = await createMigratedTestDatabase()
      const client = activeDatabase.client
      await client`insert into access_group (id, name) values (${groupId}, ${"Operations"})`
      await client`
      insert into app_user (id, email, password_hash, role)
      values (${actorId}, ${"operator@example.com"}, ${"unused"}, ${"operator"})
    `
      const auditRepository = createPostgresAuditRepository(client)
      const accountService = createAccountService({
        auditRepository,
        cipher: createSecretCipher("12345678901234567890123456789012"),
        repository: createPostgresAccountRepository(client),
      })
      const authService = createAuthService(
        createInMemoryAuthRepository([
          {
            email: "operator@example.com",
            groupIds: [groupId],
            id: actorId,
            password: "correct-horse-battery-staple",
            permissions: [Permission.OperationsRead],
            role: Role.Operator,
          },
        ]),
        async (password, passwordHash) => password === passwordHash,
      )
      const app = createApp({ accountService, auditRepository, authService })
      await accountService.create(UserIdSchema.parse(actorId), groupId, {
        identifier: "account@example.com",
        name: "运营账号",
        note: "",
        secret: accountSecret,
        status: "ready",
        tags: ["华东"],
      })
      const login = await app.request("/api/auth/login", {
        body: JSON.stringify({
          email: "operator@example.com",
          password: "correct-horse-battery-staple",
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })

      // When
      const response = await app.request(`/api/groups/${groupId}/operations/accounts`, {
        headers: { Cookie: login.headers.get("set-cookie") ?? "" },
      })
      const body = await response.json()
      const stored = await client<{ readonly encryptedSecret: string }[]>`
      select encrypted_secret as "encryptedSecret" from operation_account
    `

      // Then
      expect(response.status).toBe(200)
      expect(JSON.stringify(body)).not.toContain(accountSecret)
      expect(body).toMatchObject({
        items: [
          expect.objectContaining({
            credentialState: "configured",
            identifier: "account@example.com",
          }),
        ],
      })
      expect(stored[0]?.encryptedSecret).not.toContain(accountSecret)
    },
  )

  databaseIntegrationTest(
    "isolates accounts strictly to the requested group without traversing parent/sibling admins and clears device/proxy bindings on cross-group transfer",
    async () => {
      activeDatabase = await createMigratedTestDatabase()
      const client = activeDatabase.client
      const customerId = "10000000-0000-4000-8000-000000000001"
      const customerGroupId = "20000000-0000-4000-8000-000000000001"
      const boxAdminAId = "10000000-0000-4000-8000-000000000002"
      const boxGroupAId = "20000000-0000-4000-8000-000000000002"
      const boxAdminBId = "10000000-0000-4000-8000-000000000003"
      const boxGroupBId = "20000000-0000-4000-8000-000000000003"
      const deviceAId = "30000000-0000-4000-8000-000000000002"
      const instanceAId = "40000000-0000-4000-8000-000000000002"
      const proxyAId = "50000000-0000-4000-8000-000000000002"

      await client`insert into access_group(id, name) values
        (${customerGroupId}, 'Customer'),
        (${boxGroupAId}, 'Box A'),
        (${boxGroupBId}, 'Box B')`
      await client`insert into app_user(id, email, password_hash, role, is_customer) values
        (${customerId}, 'customer@example.test', 'unused', 'administrator', true)`
      await client`insert into app_user(id, email, password_hash, role, parent_user_id) values
        (${boxAdminAId}, 'box-a@example.test', 'unused', 'administrator', ${customerId}),
        (${boxAdminBId}, 'box-b@example.test', 'unused', 'administrator', ${customerId})`
      await client`insert into user_group(user_id, group_id) values
        (${customerId}, ${customerGroupId}),
        (${boxAdminAId}, ${boxGroupAId}),
        (${boxAdminBId}, ${boxGroupBId})`
      await client`insert into device(id, group_id, external_id, host, name, model) values
        (${deviceAId}, ${boxGroupAId}, 'box-a', '192.0.2.10', 'Box A', 'Q1')`
      await client`insert into device_instance(id, device_id, instance_index, label) values
        (${instanceAId}, ${deviceAId}, 1, '1')`
      await client`insert into operation_proxy(id, group_id, name, endpoint, encrypted_credentials, tags, note) values
        (${proxyAId}, ${boxGroupAId}, 'Proxy A', 'socks5://198.51.100.1:1080', 'x', ${client.array([])}, '')`

      const accountService = createAccountService({
        auditRepository: createPostgresAuditRepository(client),
        cipher: createSecretCipher("12345678901234567890123456789012"),
        repository: createPostgresAccountRepository(client),
      })
      const acctA = await accountService.create(UserIdSchema.parse(boxAdminAId), boxGroupAId, {
        identifier: "tenant-a@example.test",
        name: "Tenant A",
        note: "",
        secret: accountSecret,
        status: "ready",
        tags: [],
      })
      await accountService.create(UserIdSchema.parse(boxAdminBId), boxGroupBId, {
        identifier: "tenant-b@example.test",
        name: "Tenant B",
        note: "",
        secret: accountSecret,
        status: "ready",
        tags: [],
      })
      await client`
        update operation_account
        set device_id = ${deviceAId},
            device_instance_id = ${instanceAId},
            backup_device_id = ${deviceAId},
            proxy_id = ${proxyAId},
            online = true
        where id = ${acctA.id}
      `

      const listedCustomer = await accountService.list({
        groupId: customerGroupId,
        page: 1,
        pageSize: 20,
      })
      expect(listedCustomer.items).toHaveLength(0)

      const listedA = await accountService.list({ groupId: boxGroupAId, page: 1, pageSize: 20 })
      expect(listedA.items.map((item) => item.identifier)).toEqual(["tenant-a@example.test"])

      const listedB = await accountService.list({ groupId: boxGroupBId, page: 1, pageSize: 20 })
      expect(listedB.items.map((item) => item.identifier)).toEqual(["tenant-b@example.test"])

      // Transfer acctA from Box A to Box B: old device/proxy/backup bindings must be cleared
      const transfer = await accountService.createTransfer(
        UserIdSchema.parse(boxAdminAId),
        boxGroupAId,
        [acctA.id],
        undefined,
      )
      expect(transfer.count).toBe(1)
      const redeemed = await accountService.redeemTransfer(
        UserIdSchema.parse(boxAdminBId),
        boxGroupBId,
        transfer.code,
      )
      expect(redeemed).toBe(1)

      const moved = (
        await client<
          {
            readonly groupId: string
            readonly deviceId: string | null
            readonly deviceInstanceId: string | null
            readonly backupDeviceId: string | null
            readonly proxyId: string | null
            readonly online: boolean
          }[]
        >`
          select group_id as "groupId",
                 device_id as "deviceId",
                 device_instance_id as "deviceInstanceId",
                 backup_device_id as "backupDeviceId",
                 proxy_id as "proxyId",
                 online
          from operation_account
          where id = ${acctA.id}
        `
      )[0]
      expect(moved).toEqual({
        backupDeviceId: null,
        deviceId: null,
        deviceInstanceId: null,
        groupId: boxGroupBId,
        online: false,
        proxyId: null,
      })
    },
  )
})
