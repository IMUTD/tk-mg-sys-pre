import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { BoxServicePage } from "./page"

afterEach(() => {
  vi.unstubAllGlobals()
})

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  })

describe("box service read-only page", () => {
  it("renders BoxServicePage read-only and filters by administrator name or email", async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          boxes: [
            {
              externalId: "box-a",
              host: "10.0.0.1",
              limited: false,
              name: "测试盒子A",
              ownerEmail: "alice@example.com",
              ownerName: "管理员甲",
              serviceUntil: null,
            },
            {
              externalId: "box-b",
              host: "10.0.0.2",
              limited: false,
              name: "测试盒子B",
              ownerEmail: "bob@example.com",
              ownerName: "管理员乙",
              serviceUntil: null,
            },
            {
              externalId: "box-free",
              host: "10.0.0.3",
              limited: false,
              name: "未分配盒子",
              ownerEmail: "",
              ownerName: "",
              serviceUntil: null,
            },
          ],
        }),
      ),
    )

    render(<BoxServicePage />)
    expect(await screen.findByText("测试盒子A")).toBeInTheDocument()
    expect(screen.getByText("管理员甲（alice@example.com）")).toBeInTheDocument()
    expect(screen.getByText("未分配")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /续费/ })).toBeNull()

    const ownerInput = screen.getByRole("combobox", { name: "管理员筛选" })
    await user.type(ownerInput, "管理员甲")
    expect(screen.getByText("测试盒子A")).toBeInTheDocument()
    expect(screen.queryByText("测试盒子B")).toBeNull()
    expect(screen.queryByText("未分配盒子")).toBeNull()

    await user.clear(ownerInput)
    await user.type(ownerInput, "bob@example.com")
    expect(screen.getByText("测试盒子B")).toBeInTheDocument()
    expect(screen.queryByText("测试盒子A")).toBeNull()

    await user.clear(ownerInput)
    await user.type(ownerInput, "未分配")
    expect(screen.getByText("未分配盒子")).toBeInTheDocument()
    expect(screen.queryByText("测试盒子A")).toBeNull()
  })

  it("shows an error and clears loading when BoxServicePage fetch rejects", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down")
      }),
    )

    const { container } = render(<BoxServicePage />)
    expect(await screen.findByText("请求失败，请稍后重试")).toBeInTheDocument()
    await waitFor(() => expect(container.querySelector(".ant-spin-spinning")).toBeNull())
  })
})
