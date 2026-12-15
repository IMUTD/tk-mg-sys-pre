import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { BoxOrdersPage } from "./orders-page"
import { BoxServicePage } from "./page"

afterEach(() => {
  vi.unstubAllGlobals()
})

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  })

describe("box service read-only pages", () => {
  it("renders BoxServicePage read-only without a renew action", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          boxes: [
            {
              externalId: "box-a",
              host: "10.0.0.1",
              limited: false,
              name: "测试盒子",
              serviceUntil: null,
            },
          ],
        }),
      ),
    )

    render(<BoxServicePage />)
    expect(await screen.findByText("测试盒子")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /续费/ })).toBeNull()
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

  it("renders BoxOrdersPage and BoxFeesPanel read-only in platform view without payment actions", async () => {
    const user = userEvent.setup()
    const feesDeferred = Promise.withResolvers<Response>()
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.includes("/api/box-service/fees")) {
          return feesDeferred.promise
        }
        return Promise.resolve(
          jsonResponse({
            orders: [
              {
                alipayTradeNo: "202610300001",
                amount: "100.00",
                buyerEmail: "buyer@test.internal",
                buyerName: "买家甲",
                createdAt: "2026-10-30T08:00:00.000Z",
                deviceMissing: false,
                externalId: "box-a",
                host: "10.0.0.1",
                months: 1,
                name: "A1",
                outTradeNo: "order-a",
                paidAt: "2026-10-30T08:01:00.000Z",
                refundReason: "",
                refundedAt: null,
                status: "paid",
              },
            ],
            page: 1,
            pageSize: 20,
            summary: {
              paidAmount: "100.00",
              paidCount: 1,
              pendingCount: 0,
              refundedAmount: "0.00",
              refundedCount: 0,
            },
            total: 1,
          }),
        )
      }),
    )

    render(<BoxOrdersPage />)
    expect(await screen.findByText("order-a")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /退款|查询支付结果/ })).toBeNull()

    await user.click(screen.getByRole("tab", { name: "费用记录" }))
    // Even while loading, the platform copy and owner column must be rendered directly.
    expect(screen.getByText(/系统账号查看全部费用/)).toBeInTheDocument()
    expect(screen.queryByText(/你和你下级/)).toBeNull()
    expect(screen.getByRole("columnheader", { name: "管理员" })).toBeInTheDocument()

    feesDeferred.resolve(
      jsonResponse({
        available: true,
        fees: [
          {
            amount: "30.00",
            boxId: "box-a",
            createdAt: "2026-10-30T09:00:00.000Z",
            host: "10.0.0.1",
            id: "fee-1",
            name: "A1",
            note: "首月费用",
            ownerEmail: "owner@test.internal",
            ownerName: "管理员乙",
          },
        ],
        summary: { amount: "30.00", count: 1 },
        total: 1,
      }),
    )
    expect(await screen.findByText("管理员乙")).toBeInTheDocument()
  })

  it("recovers from network rejection in BoxOrdersPage without leaving table spinning", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline")
      }),
    )

    const { container } = render(<BoxOrdersPage />)
    expect(await screen.findByText("请求失败，请稍后重试")).toBeInTheDocument()
    await waitFor(() => expect(container.querySelector(".ant-spin-spinning")).toBeNull())
  })
})
