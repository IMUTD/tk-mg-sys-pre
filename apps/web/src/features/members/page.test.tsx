import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { AntdApp } from "../../app/antd-app"
import type { AuthApi } from "../../app/router"
import { defaultPagesForRole } from "../../lib/pages"
import { AuthProvider } from "../auth/auth-provider"
import type { Member, MembersApi } from "./api"
import { MemberPermissionPanel } from "./member-permission-panel"
import { MemberPage } from "./page"

const secondary: Member = {
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  displayName: "考拉",
  email: "koala@example.com",
  enabled: true,
  groupIds: [],
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  level: "secondary",
  role: "operations_director",
}

const fakeApi = (members: readonly Member[] = [secondary]): MembersApi => ({
  create: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(async () => members),
  listMemberPermissions: vi.fn(async () => [...defaultPagesForRole("operations_director")]),
  listPages: vi.fn(async () => []),
  replaceMemberPermissions: vi.fn(async (_id, pages) => pages),
  suggestDisplayName: vi.fn(async () => "考拉"),
  update: vi.fn(),
})

const user = {
  email: "box-admin@example.com",
  scope: {
    groupIds: ["11111111-1111-4111-8111-111111111111"],
    pages: [...defaultPagesForRole("administrator")],
    permissions: [],
    restrictGroups: true,
    role: "administrator" as const,
  },
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
}

const authApi: AuthApi = {
  login: async () => ({ kind: "authenticated", user }),
  logout: async () => undefined,
  session: async () => ({ kind: "authenticated", user }),
}

describe("members and permissions", () => {
  it("does not offer the platform-only box time pages to a member", async () => {
    render(
      <AntdApp>
        <MemberPermissionPanel api={fakeApi()} member={secondary} onClose={() => {}} />
      </AntdApp>,
    )
    expect(await screen.findByRole("switch", { name: "盒子管理可查看" })).toBeInTheDocument()
    expect(screen.queryByRole("switch", { name: "盒子时长可查看" })).not.toBeInTheDocument()
    expect(screen.queryByRole("switch", { name: "时长订单可查看" })).not.toBeInTheDocument()
  })

  it("clears the platform-only box time pages when saving a member's permissions", async () => {
    const api = fakeApi()
    render(
      <AntdApp>
        <MemberPermissionPanel api={api} member={secondary} onClose={() => {}} />
      </AntdApp>,
    )
    await screen.findByRole("switch", { name: "盒子管理可查看" })
    await userEvent.click(screen.getByRole("button", { name: "保存权限" }))
    await vi.waitFor(() => expect(api.replaceMemberPermissions).toHaveBeenCalled())
    const saved = vi.mocked(api.replaceMemberPermissions).mock.lastCall?.[1] ?? []
    const box = (key: string) => saved.find((page) => page.key === key)
    expect(box("/operations/devices")).toMatchObject({ canView: true })
    expect(box("/operations/box-service")).toEqual({
      canDelete: false,
      canView: false,
      key: "/operations/box-service",
    })
    expect(box("/operations/box-orders")).toMatchObject({ canDelete: false, canView: false })
  })

  it("does not offer administrator as a role to filter by", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <AntdApp>
        <QueryClientProvider client={queryClient}>
          <AuthProvider api={authApi}>
            <MemberPage api={fakeApi()} />
          </AuthProvider>
        </QueryClientProvider>
      </AntdApp>,
    )
    expect(await screen.findByText("koala@example.com")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("combobox", { name: "筛选角色" }))
    expect(await screen.findByTitle("运营部长")).toBeInTheDocument()
    expect(screen.queryByTitle("管理员")).not.toBeInTheDocument()
  })

  it("does not offer administrator when editing a member", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <AntdApp>
        <QueryClientProvider client={queryClient}>
          <AuthProvider api={authApi}>
            <MemberPage api={fakeApi()} />
          </AuthProvider>
        </QueryClientProvider>
      </AntdApp>,
    )
    await userEvent.click(await screen.findByRole("button", { name: "编辑 考拉" }))
    const dialog = await screen.findByRole("dialog")
    await userEvent.click(within(dialog).getByRole("combobox", { name: "角色" }))
    expect(await screen.findByTitle("运营员")).toBeInTheDocument()
    expect(screen.queryByTitle("管理员")).not.toBeInTheDocument()
  })
}, 30_000)
