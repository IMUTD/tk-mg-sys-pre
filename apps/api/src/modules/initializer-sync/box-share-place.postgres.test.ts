import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"

import { createMigratedTestDatabase, hasConfiguredTestDatabase } from "../../db/test-database"
import { applyInitializerSnapshot } from "./repository"

const integrationTest = hasConfiguredTestDatabase ? test : test.skip

integrationTest(
  "initializer reassignment moves box entries without detaching prior tenant NAS entries",
  async () => {
    const db = await createMigratedTestDatabase()
    const sql = db.client
    try {
      const admin1 = {
        id: "admin-1",
        username: "admin-1",
        email: "admin-1@example.test",
        passwordHash: "$2b$10$fixture",
        enabled: true,
      }
      const admin2 = {
        id: "admin-2",
        username: "admin-2",
        email: "admin-2@example.test",
        passwordHash: "$2b$10$fixture",
        enabled: true,
      }
      const box = {
        id: "box-place-test",
        ip: "10.0.0.10",
        type: "rk3588",
        firmware: "1.0",
        memory: "8G",
        memoryPct: 20,
        disk: "128G",
        diskPct: 10,
        online: true,
        lastSeenAt: null,
        adminId: "admin-1",
      }
      await applyInitializerSnapshot(sql, "box-place", {
        admins: [admin1, admin2],
        boxes: [box],
      })

      const users = await sql<{ email: string; id: string }[]>`
        select email, id::text as id from app_user
        where email in (${admin1.email}, ${admin2.email})
      `
      const admin1Id = users.find((u) => u.email === admin1.email)?.id
      const admin2Id = users.find((u) => u.email === admin2.email)?.id
      const devices = await sql<{ id: string }[]>`
        select id::text as id from device where external_id = ${box.id}
      `
      const deviceId = devices[0]?.id
      if (admin1Id === undefined || admin2Id === undefined || deviceId === undefined) {
        throw new Error("Missing initialized fixtures")
      }

      const scanId = randomUUID()
      const nasId = randomUUID()
      await sql`
        insert into box_share_scan (id, device_id, status, finished_at)
        values (${scanId}::uuid, ${deviceId}::uuid, 'complete', now())
      `
      await sql`
        insert into box_share_entry (
          device_id, bucket, relative_path, parent_path, name, kind, category,
          size_bytes, sha256, last_scan_id, assignee_user_id, box_online, place
        ) values (
          ${deviceId}::uuid, 'video', 'clip.mp4', '', 'clip.mp4', 'file', 'video',
          1024, '', ${scanId}::uuid, ${admin1Id}::uuid, true, 'box'
        )
      `
      await sql`
        insert into box_share_entry (
          device_id, bucket, relative_path, parent_path, name, kind, category,
          size_bytes, sha256, last_scan_id, assignee_user_id, box_online, place, nas_id, nas_key
        ) values (
          ${deviceId}::uuid, 'video', 'nas-clip.mp4', '', 'nas-clip.mp4', 'file', 'video',
          2048, '', ${scanId}::uuid, ${admin1Id}::uuid, true, 'nas', ${nasId}::uuid,
          ${`${admin1Id}/video/nas-clip.mp4`}
        )
      `

      await applyInitializerSnapshot(sql, "box-place", {
        admins: [admin1, admin2],
        boxes: [{ ...box, adminId: "admin-2" }],
      })

      const reassigned = await sql<{ assigneeUserId: string | null; place: string }[]>`
        select assignee_user_id::text as "assigneeUserId", place
        from box_share_entry
        where device_id = ${deviceId}::uuid
        order by place
      `
      expect([...reassigned]).toEqual([
        { assigneeUserId: admin2Id, place: "box" },
        { assigneeUserId: admin1Id, place: "nas" },
      ])

      await applyInitializerSnapshot(sql, "box-place", {
        admins: [admin1, admin2],
        boxes: [],
      })

      const removed = await sql<{ assigneeUserId: string | null; place: string }[]>`
        select assignee_user_id::text as "assigneeUserId", place
        from box_share_entry
        where device_id = ${deviceId}::uuid
        order by place
      `
      expect([...removed]).toEqual([
        { assigneeUserId: null, place: "box" },
        { assigneeUserId: admin1Id, place: "nas" },
      ])
    } finally {
      await db.close()
    }
  },
  10_000,
)
