import { afterEach, describe, expect, it } from "bun:test"

import {
  createMigratedTestDatabase,
  hasConfiguredTestDatabase,
  type MigratedTestDatabase,
} from "../../db/test-database"
import { UserIdSchema } from "../../lib/authorization"
import { createSecretCipher } from "../../lib/crypto"
import { createPostgresAuditRepository } from "../audit/service"
import { administratorFor } from "../business-labels"
import { createPostgresStorageRepository } from "./repository"
import { createStorageService } from "./service"

const databaseIntegrationTest = hasConfiguredTestDatabase ? it : it.skip
const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const credentialSecret = "nas-password"
const key = "12345678901234567890123456789012"
let activeDatabase: MigratedTestDatabase | null = null

afterEach(async () => {
  if (activeDatabase !== null) {
    await activeDatabase.close()
    activeDatabase = null
  }
})

describe("PostgreSQL storage repository", () => {
  databaseIntegrationTest(
    "encrypts the NAS secret and returns it to the storage viewer",
    async () => {
      activeDatabase = await createMigratedTestDatabase()
      const client = activeDatabase.client
      await client`
      insert into app_user (id, email, password_hash, role)
      values (${actorId}, ${"admin@example.com"}, ${"unused"}, ${"administrator"})
    `
      const cipher = createSecretCipher(key)
      const service = createStorageService({
        auditRepository: createPostgresAuditRepository(client),
        cipher,
        repository: createPostgresStorageRepository(client),
      })

      const cardId = "22222222-2222-4222-8222-222222222222"
      const status = await service.update(UserIdSchema.parse(actorId), {
        items: [
          {
            bucket: "backup",
            id: cardId,
            loginUrl: "http://192.168.76.19:8010",
            name: "机房",
            password: credentialSecret,
            username: "admin",
          },
        ],
      })
      const rows = await client<{ readonly encryptedCredentials: string | null }[]>`
      select encrypted_credentials as "encryptedCredentials"
      from storage_setting
      where key = ${`private-cloud:${actorId}`}
    `
      const encryptedCredentials = rows[0]?.encryptedCredentials
      const kept = await service.update(UserIdSchema.parse(actorId), {
        items: [
          {
            bucket: "backup",
            id: cardId,
            loginUrl: "http://192.168.76.19:8010",
            name: "机房",
            username: "admin",
          },
        ],
      })

      expect(status.items[0]?.hasPassword).toBe(true)
      expect(status.items[0]).not.toHaveProperty("password")
      expect(kept.items[0]?.hasPassword).toBe(true)
      expect(kept.items[0]).not.toHaveProperty("password")
      expect(encryptedCredentials).not.toBeNull()
      expect(encryptedCredentials ?? "").not.toContain(credentialSecret)
      expect(cipher.decrypt(encryptedCredentials ?? "")).toContain(credentialSecret)
    },
  )

  databaseIntegrationTest(
    "keys NAS storage by group administrator so secondary engineers see and update the admin config",
    async () => {
      activeDatabase = await createMigratedTestDatabase()
      const client = activeDatabase.client
      const groupId = "11111111-1111-4111-8111-111111111111"
      const engineerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      await client`insert into access_group (id, name) values (${groupId}, 'storage-group')`
      await client`
        insert into app_user (id, email, password_hash, role, provisioned_by)
        values
          (${actorId}, 'init-admin@example.com', 'unused', 'administrator', 'init-tool'),
          (${engineerId}, 'engineer@example.com', 'unused', 'engineer', 'manual')
      `
      await client`
        insert into user_group (user_id, group_id)
        values (${actorId}, ${groupId}), (${engineerId}, ${groupId})
      `
      const service = createStorageService({
        auditRepository: createPostgresAuditRepository(client),
        cipher: createSecretCipher(key),
        repository: createPostgresStorageRepository(client),
        resolveOwnerId: async (userId) => {
          const adminId = await administratorFor(client, userId)
          return adminId === null ? null : UserIdSchema.parse(adminId)
        },
      })
      const cardId = "22222222-2222-4222-8222-222222222222"
      await service.update(UserIdSchema.parse(actorId), {
        items: [
          {
            bucket: "backup",
            id: cardId,
            loginUrl: "http://192.168.76.19:8010",
            name: "机房",
            password: credentialSecret,
            username: "admin",
          },
        ],
      })

      const readByEngineer = await service.getStatus(UserIdSchema.parse(engineerId))
      expect(readByEngineer.prefix).toBe(`${actorId}/`)
      expect(readByEngineer.items).toHaveLength(1)
      expect(readByEngineer.items[0]?.name).toBe("机房")

      const updatedByEngineer = await service.update(UserIdSchema.parse(engineerId), {
        items: [
          {
            bucket: "backup",
            id: cardId,
            loginUrl: "http://192.168.76.19:8010",
            name: "机房-更新",
            username: "admin",
          },
        ],
      })
      expect(updatedByEngineer.prefix).toBe(`${actorId}/`)
      expect(updatedByEngineer.items[0]?.name).toBe("机房-更新")
      expect(updatedByEngineer.items[0]?.hasPassword).toBe(true)

      const rows = await client<{ key: string; updatedBy: string }[]>`
        select key, updated_by::text as "updatedBy" from storage_setting
      `
      expect([...rows]).toEqual([{ key: `private-cloud:${actorId}`, updatedBy: engineerId }])
    },
  )
})
