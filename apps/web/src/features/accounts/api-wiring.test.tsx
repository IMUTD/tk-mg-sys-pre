import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AntdApp } from "../../app/antd-app"
import { AccountsListPage } from "./list-page"

afterEach(() => vi.unstubAllGlobals())

describe("account page API wiring", () => {
  it("loads all live and recycled pages, batches credentials and clears data when changing groups", async () => {
    const firstGroup = "11111111-1111-4111-8111-111111111111"
    const secondGroup = "22222222-2222-4222-8222-222222222222"
    const credentialBatches: { groupId: string; ids: string[] }[] = []
    const pages: { groupId: string; page: number; deleted: boolean }[] = []
    const record = (index: number, groupId: string, deleted = false) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-${index.toString().padStart(12, "0")}`,
      groupId,
      identifier: `${groupId === firstGroup ? "first" : "second"}.account.${index}`,
      name: "Account fixture",
      status: "ready",
      platformUid: `${index}`,
      updatedAt: "2026-10-06T00:00:00Z",
      deleted,
      deletedAt: deleted ? new Date().toISOString() : null,
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request) => {
        const url = new URL(input.url)
        if (url.pathname === "/api/labels/catalog")
          return Response.json({
            administratorId: null,
            canDelete: false,
            scope: url.searchParams.get("scope"),
            groups: [],
            remarks: [],
          })
        if (url.pathname === "/api/devices" || url.pathname.endsWith("/transfers"))
          return Response.json([])
        if (url.pathname.endsWith("/devices")) return Response.json({ items: [] })
        if (url.pathname.endsWith("/proxies")) return Response.json({ items: [], total: 0 })
        const groupId = url.pathname.includes(firstGroup) ? firstGroup : secondGroup
        if (url.pathname.endsWith("/credentials")) {
          const body = (await input.json()) as { ids: string[] }
          credentialBatches.push({ groupId, ids: body.ids })
          return Response.json(
            body.ids.map((id) => ({
              id,
              password: "fixture-secret",
              emailPassword: "",
              msToken: "",
              pop3Password: "",
              totp: "",
            })),
          )
        }
        const page = Number(url.searchParams.get("page"))
        const deleted = url.searchParams.get("deleted") === "true"
        pages.push({ groupId, page, deleted })
        const items =
          groupId === secondGroup
            ? deleted
              ? []
              : [record(999, groupId)]
            : deleted
              ? [record(502, groupId, true)]
              : page === 1
                ? Array.from({ length: 500 }, (_, index) => record(index, groupId))
                : [record(500, groupId)]
        return Response.json({
          items,
          page,
          pageSize: 500,
          total: groupId === secondGroup ? (deleted ? 0 : 1) : deleted ? 1 : 501,
        })
      }),
    )
    const page = (groupId: string) => (
      <MemoryRouter>
        <AntdApp>
          <AccountsListPage canWrite groupId={groupId} />
        </AntdApp>
      </MemoryRouter>
    )
    const view = render(page(firstGroup))
    expect(await screen.findByText("first.account.0")).toBeVisible()
    expect(pages).toEqual([
      { groupId: firstGroup, page: 1, deleted: false },
      { groupId: firstGroup, page: 2, deleted: false },
      { groupId: firstGroup, page: 1, deleted: true },
    ])
    expect(credentialBatches.map((batch) => batch.ids.length)).toEqual([500, 2])
    expect(credentialBatches.every((batch) => batch.groupId === firstGroup)).toBe(true)
    expect(screen.queryByText("first.account.502")).not.toBeInTheDocument()
    view.rerender(page(secondGroup))
    expect(await screen.findByText("second.account.999")).toBeVisible()
    await waitFor(() => expect(screen.queryByText("first.account.0")).not.toBeInTheDocument())
    expect(credentialBatches.at(-1)?.groupId).toBe(secondGroup)
    expect(credentialBatches.at(-1)?.ids).toHaveLength(1)
  })

  it("creates, updates with proxy binding, recycles, and permanently deletes through the backend API", async () => {
    const user = userEvent.setup()
    const groupId = "11111111-1111-4111-8111-111111111111"
    const proxyId = "22222222-2222-4222-8222-222222222222"
    const accountId = "33333333-3333-4333-8333-333333333333"
    const calls: { method: string; path: string; body: unknown }[] = []
    type StoredAccount = {
      id: string
      groupId: string
      app: string
      identifier: string
      name: string
      platformUid: string
      proxyId: string | null
      region: string
      status: string
      tags: string[]
      note: string
      deleted: boolean
      deletedAt: string | null
      updatedAt: string
    }
    let stored: StoredAccount | null = null
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request) => {
        const url = new URL(input.url)
        const method = input.method.toUpperCase()
        const body = method === "GET" ? null : await input.json().catch(() => null)
        if (url.pathname === "/api/labels/catalog" || url.pathname === "/api/labels")
          return Response.json({
            administratorId: groupId,
            canDelete: true,
            scope: url.searchParams.get("scope"),
            groups: [],
            remarks: [],
          })
        if (url.pathname === "/api/devices" || url.pathname.endsWith("/transfers"))
          return Response.json([])
        if (url.pathname.endsWith("/devices")) return Response.json({ items: [] })
        if (url.pathname.endsWith("/proxies"))
          return Response.json({
            items: [
              {
                id: proxyId,
                groupId,
                displayId: 7,
                name: "美西代理",
                note: "美西代理",
                tags: ["美区"],
                status: "ready",
                createdAt: "2026-11-22T00:00:00Z",
                updatedAt: "2026-11-22T00:00:00Z",
                configuration: {
                  protocol: "socks5",
                  host: "198.51.100.7",
                  port: 1080,
                  kind: "static",
                  save: false,
                  tun: false,
                  safe: false,
                  turbo: false,
                  acceleratorId: null,
                  acceleratorIds: [],
                  region: "US",
                  expiredAt: null,
                  refreshUrl: "",
                  favorite: false,
                  v2Protocol: null,
                },
                credentialState: "none",
                revision: 1,
                bindingCount: 0,
                checkResult: null,
              },
            ],
            total: 1,
          })
        if (url.pathname.endsWith("/credentials")) return Response.json([])
        if (url.pathname.endsWith("/operations/accounts") && method === "GET") {
          const deleted = url.searchParams.get("deleted") === "true"
          const items = stored !== null && Boolean(stored.deleted) === deleted ? [stored] : []
          return Response.json({ items, page: 1, pageSize: 500, total: items.length })
        }
        calls.push({ method, path: url.pathname, body })
        if (url.pathname.endsWith("/operations/accounts") && method === "POST") {
          const payload = (body ?? {}) as Partial<StoredAccount>
          stored = {
            id: accountId,
            groupId,
            app: payload.app ?? "tiktok",
            identifier: payload.identifier ?? "",
            name: payload.name ?? "未命名账号",
            platformUid: payload.platformUid ?? "",
            proxyId: payload.proxyId ?? null,
            region: payload.region ?? "",
            status: payload.status ?? "ready",
            tags: payload.tags ?? [],
            note: payload.note ?? "",
            deleted: false,
            deletedAt: null,
            updatedAt: "2026-11-22T00:00:00Z",
          }
          return Response.json(stored, { status: 201 })
        }
        if (url.pathname.endsWith(`/operations/accounts/${accountId}`) && method === "PATCH") {
          const payload = (body ?? {}) as Partial<StoredAccount>
          if (stored === null) throw new Error("missing stored account")
          stored = { ...stored, ...payload, updatedAt: "2026-11-22T01:00:00Z" }
          return Response.json(stored)
        }
        if (url.pathname.endsWith("/operations/accounts/recycle") && method === "POST") {
          if (stored !== null)
            stored = { ...stored, deleted: true, deletedAt: new Date().toISOString() }
          return Response.json({ affected: 1 })
        }
        if (url.pathname.endsWith("/operations/accounts/batch/delete") && method === "POST") {
          stored = null
          return Response.json({ affected: 1 })
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`)
      }),
    )

    render(
      <MemoryRouter>
        <AntdApp>
          <AccountsListPage canDelete canWrite groupId={groupId} />
        </AntdApp>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole("button", { name: "新增" }))
    const createDialog = await screen.findByRole("dialog")
    await user.click(within(createDialog).getByLabelText("uid"))
    await user.paste("uid-1001")
    await user.click(within(createDialog).getByLabelText("账号"))
    await user.paste("api.user")
    await user.click(within(createDialog).getByLabelText("归属地"))
    await user.paste("US")
    await user.click(within(createDialog).getByRole("button", { name: "确认" }))
    expect(await screen.findByText("api.user")).toBeVisible()
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: `/api/groups/${groupId}/operations/accounts`,
      body: expect.objectContaining({
        identifier: "api.user",
        platformUid: "uid-1001",
        proxyId: null,
        region: "US",
      }),
    })

    await user.click(screen.getByLabelText("选择 api.user"))
    await user.click(screen.getByRole("button", { name: "修改" }))
    const editDialog = await screen.findByRole("dialog")
    await user.clear(within(editDialog).getByLabelText("账号"))
    await user.click(within(editDialog).getByLabelText("账号"))
    await user.paste("api.user.edited")
    await user.click(within(editDialog).getByLabelText("代理"))
    await user.click(await screen.findByText(/198\.51\.100\.7/))
    await user.click(within(editDialog).getByRole("button", { name: "确认" }))
    expect(await screen.findByText("api.user.edited")).toBeVisible()
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      path: `/api/groups/${groupId}/operations/accounts/${accountId}`,
      body: expect.objectContaining({
        identifier: "api.user.edited",
        proxyId,
      }),
    })

    const editedCheckbox = screen.getByLabelText("选择 api.user.edited")
    if (!(editedCheckbox instanceof HTMLInputElement && editedCheckbox.checked))
      await user.click(editedCheckbox)
    const toolbar = document.querySelector(".resource-crud-toolbar")
    if (!(toolbar instanceof HTMLElement)) throw new Error("missing toolbar")
    await user.click(within(toolbar).getByRole("button", { name: "删除" }))
    const recycleConfirm = await screen.findByRole("dialog")
    await user.click(within(recycleConfirm).getByRole("button", { name: "确定" }))
    await waitFor(() => expect(screen.queryByText("api.user.edited")).not.toBeInTheDocument())
    expect(calls[2]).toMatchObject({
      method: "POST",
      path: `/api/groups/${groupId}/operations/accounts/recycle`,
      body: { ids: [accountId] },
    })

    await user.click(screen.getByRole("button", { name: "回收站" }))
    const recycleDialog = await screen.findByRole("dialog")
    expect(await within(recycleDialog).findByText("api.user.edited")).toBeVisible()
    await user.click(within(recycleDialog).getByRole("button", { name: "彻底删除" }))
    const hardDeleteConfirm = (await screen.findAllByRole("dialog")).at(-1)
    if (hardDeleteConfirm === undefined) throw new Error("missing hard delete confirm")
    await user.click(within(hardDeleteConfirm).getByRole("button", { name: "确认删除" }))
    await waitFor(() =>
      expect(within(recycleDialog).queryByText("api.user.edited")).not.toBeInTheDocument(),
    )
    expect(calls[3]).toMatchObject({
      method: "POST",
      path: `/api/groups/${groupId}/operations/accounts/batch/delete`,
      body: { ids: [accountId] },
    })
  }, 30_000)

  it("imports accounts through the backend API with credentials, server ID, token and phone", async () => {
    const user = userEvent.setup()
    const groupId = "11111111-1111-4111-8111-111111111111"
    type CreatedPayload = {
      app?: string
      extra?: Record<string, unknown>
      identifier?: string
      name?: string
      note?: string
      region?: string
      resourceSecrets?: Record<string, string>
      secret?: string
      tags?: string[]
    }
    const createdBodies: CreatedPayload[] = []
    const stored: {
      id: string
      groupId: string
      app: string
      identifier: string
      name: string
      extra: Record<string, unknown>
      status: string
      tags: string[]
      note: string
      region: string
      deleted: boolean
      deletedAt: string | null
      updatedAt: string
    }[] = []

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request) => {
        const url = new URL(input.url)
        const method = input.method.toUpperCase()
        if (url.pathname === "/api/labels/catalog" || url.pathname === "/api/labels")
          return Response.json({
            administratorId: groupId,
            canDelete: true,
            scope: url.searchParams.get("scope"),
            groups: [],
            remarks: [],
          })
        if (url.pathname === "/api/devices" || url.pathname.endsWith("/transfers"))
          return Response.json([])
        if (url.pathname.endsWith("/devices")) return Response.json({ items: [] })
        if (url.pathname.endsWith("/proxies")) return Response.json({ items: [], total: 0 })
        if (url.pathname.endsWith("/credentials")) return Response.json([])
        if (url.pathname.endsWith("/operations/accounts") && method === "GET") {
          const deleted = url.searchParams.get("deleted") === "true"
          const items = deleted ? [] : stored
          return Response.json({ items, page: 1, pageSize: 500, total: items.length })
        }
        if (url.pathname.endsWith("/operations/accounts") && method === "POST") {
          const payload = (await input.json()) as CreatedPayload
          createdBodies.push(payload)
          const item = {
            id: `44444444-4444-4444-8444-${String(stored.length + 1).padStart(12, "0")}`,
            groupId,
            app: payload.app ?? "tiktok",
            identifier: payload.identifier ?? "",
            name: payload.name ?? "未命名账号",
            extra: payload.extra ?? {},
            status: "ready",
            tags: payload.tags ?? [],
            note: payload.note ?? "",
            region: payload.region ?? "",
            deleted: false,
            deletedAt: null,
            updatedAt: "2026-11-25T14:00:00Z",
          }
          stored.push(item)
          return Response.json(item, { status: 201 })
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`)
      }),
    )

    render(
      <MemoryRouter>
        <AntdApp>
          <AccountsListPage canDelete canWrite groupId={groupId} />
        </AntdApp>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole("button", { name: "导入" }))
    const dialog = await screen.findByRole("dialog")
    const textArea = within(dialog).getByLabelText("账号内容")
    await user.click(textArea)
    await user.paste(
      "demo.user----demo-pass==----demo.mail@outlook.com----demo-mail-pass----00000000-0000-4000-8000-000000000001----M.C521_BL2.0.U.MsaArtifacts.secret----+15550009999",
    )
    await user.click(within(dialog).getByRole("button", { name: "确认导入" }))

    expect(await screen.findByText("demo.user")).toBeVisible()
    expect(screen.getByText("+15550009999")).toBeVisible()
    expect(createdBodies).toHaveLength(1)
    expect(createdBodies[0]).toMatchObject({
      identifier: "demo.user",
      secret: "demo-pass==",
      extra: {
        task_param_copy: {
          parsed_reg_resource: {
            email: "demo.mail@outlook.com",
            msClientId: "00000000-0000-4000-8000-000000000001",
            phone: "+15550009999",
          },
        },
      },
      resourceSecrets: {
        emailPassword: "demo-mail-pass",
        msToken: "M.C521_BL2.0.U.MsaArtifacts.secret",
      },
    })
  }, 30_000)
})
