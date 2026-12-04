import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { identityApi, type PlatformIdentity } from "./api"
import { PlatformIdentityPage } from "./platform-page"

const row: PlatformIdentity = {
  userId: "10000000-0000-4000-8000-000000000001",
  email: "tenant@example.test",
  displayName: "租户管理员",
  enabled: true,
  level: "primary",
  mode: "enforced",
  required: true,
  canVerify: true,
  status: "verified",
  canAccessBusiness: true,
  version: 2,
  isPlatformAdmin: false,
  currentAttemptId: null,
  maskedName: "李*",
  maskedNumber: "1101**********1234",
  lastErrorCode: null,
  verifiedAt: "2026-11-05T00:00:00Z",
  faceInProgress: false,
  providerAvailable: true,
  consentVersion: "2026-11-05-v1",
}
describe("platform identity management", () => {
  it("requires a reason and operator password before unbinding the displayed version", async () => {
    const unbind = vi.fn(async () => ({ status: "unbound" as const, version: 3, replayed: false }))
    const api = {
      ...identityApi,
      list: async () => ({ items: [row], total: 1, page: 1, pageSize: 20 }),
      unbind,
    }
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <PlatformIdentityPage viewerId="platform" api={api} />
      </QueryClientProvider>,
    )
    expect(await screen.findByText("1101**********1234")).toBeVisible()
    await userEvent.click(screen.getByRole("button", { name: "解除绑定" }))
    const dialog = await screen.findByRole("dialog")
    await userEvent.click(within(dialog).getByRole("button", { name: "确认解绑" }))
    expect(unbind).not.toHaveBeenCalled()
    await userEvent.type(within(dialog).getByLabelText("解绑原因"), "管理员申请更换身份资料")
    await userEvent.type(within(dialog).getByLabelText("我的登录密码"), "operator-test-password")
    await userEvent.click(within(dialog).getByRole("button", { name: "确认解绑" }))
    await vi.waitFor(() =>
      expect(unbind).toHaveBeenCalledWith(
        row.userId,
        {
          expectedVersion: 2,
          reason: "管理员申请更换身份资料",
          operatorPassword: "operator-test-password",
        },
        expect.any(String),
      ),
    )
  })
  it("manages every account, second-level ones included, and filters by account type", async () => {
    const member: PlatformIdentity = {
      ...row,
      userId: "10000000-0000-4000-8000-000000000002",
      email: "member@example.test",
      displayName: "运营员",
      level: "secondary",
    }
    const list = vi.fn(async (_params: URLSearchParams) => ({
      items: [row, member],
      total: 2,
      page: 1,
      pageSize: 20,
    }))
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <PlatformIdentityPage viewerId="platform" api={{ ...identityApi, list }} />
      </QueryClientProvider>,
    )
    expect(await screen.findByText("实名认证管理")).toBeVisible()
    expect(screen.queryByText("管理员实名认证管理")).not.toBeInTheDocument()
    const memberRow = await screen.findByRole("row", { name: /member@example\.test/ })
    expect(within(memberRow).getByText("二级账号")).toBeVisible()
    const adminRow = screen.getByRole("row", { name: /tenant@example\.test/ })
    expect(within(adminRow).getByText("管理员")).toBeVisible()
    await userEvent.click(screen.getByRole("combobox", { name: "账号类型筛选" }))
    await userEvent.click(await screen.findByTitle("二级账号"))
    await vi.waitFor(() => expect(list.mock.lastCall?.[0].get("level")).toBe("secondary"))
  })
  it("allows platform unbinding for an account waiting on face verification", async () => {
    const pendingRow: PlatformIdentity = {
      ...row,
      status: "pending_face",
      canAccessBusiness: false,
      verifiedAt: null,
      faceInProgress: true,
    }
    const api = {
      ...identityApi,
      list: async () => ({ items: [pendingRow], total: 1, page: 1, pageSize: 20 }),
    }
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <PlatformIdentityPage viewerId="platform" api={api} />
      </QueryClientProvider>,
    )
    expect(await screen.findByText("待人脸识别")).toBeVisible()
    expect(screen.getByRole("button", { name: "解除绑定" })).toBeEnabled()
  })
})
