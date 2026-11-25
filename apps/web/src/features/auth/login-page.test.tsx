import { QueryClient } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type AuthApi, WebApp } from "../../app/router"
import type { SessionUser } from "../../lib/api/auth-api"

const unverified = {
  mode: "enforced" as const,
  required: true,
  canVerify: true,
  status: "unverified" as const,
  canAccessBusiness: false,
  version: 0,
  isPlatformAdmin: true,
  currentAttemptId: null,
  maskedName: null,
  maskedNumber: null,
  lastErrorCode: null,
  verifiedAt: null,
  providerAvailable: true,
  consentVersion: "2026-11-05-v1",
}

const user = {
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "admin@example.com",
  isPlatformAdmin: true,
  identity: unverified,
  scope: {
    role: "administrator" as const,
    permissions: [],
    groupIds: [],
    pages: [{ key: "/overview", canView: true, canDelete: false }],
  },
} satisfies SessionUser

afterEach(() => vi.unstubAllGlobals())

describe("login identity gate", () => {
  it("opens identity verification when the account is not verified", async () => {
    let loggedIn = false
    const api: AuthApi = {
      login: async () => {
        loggedIn = true
        return { kind: "authenticated", user }
      },
      session: async () =>
        loggedIn ? { kind: "authenticated", user } : { kind: "unauthenticated" },
      logout: async () => undefined,
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(unverified)),
    )
    render(
      <WebApp
        api={api}
        initialPath="/login"
        queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      />,
    )

    await userEvent.type(screen.getByRole("textbox", { name: "邮箱" }), "admin@example.com")
    await userEvent.type(screen.getByLabelText("密码"), "correct-horse-battery-staple")
    await userEvent.click(screen.getByRole("button", { name: "登录" }))

    expect(await screen.findByText("请先完成实名认证，认证后即可使用系统功能。")).toBeVisible()
    expect(await screen.findByLabelText("身份证人像面")).toBeVisible()
    expect(screen.queryByText("哈蜜瓜云控 / 运营概览")).not.toBeInTheDocument()
  })

  it("returns to the login page when logout is clicked before verification", async () => {
    let loggedIn = true
    const api: AuthApi = {
      login: async () => ({ kind: "authenticated", user }),
      session: async () =>
        loggedIn ? { kind: "authenticated", user } : { kind: "unauthenticated" },
      logout: async () => {
        loggedIn = false
      },
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(unverified)),
    )
    render(
      <WebApp
        api={api}
        initialPath="/profile"
        queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      />,
    )

    await userEvent.click(await screen.findByRole("button", { name: "退出登录" }))

    expect(await screen.findByRole("button", { name: /^登录$/ })).toBeVisible()
    expect(screen.queryByRole("button", { name: "退出登录" })).not.toBeInTheDocument()
  })
})
