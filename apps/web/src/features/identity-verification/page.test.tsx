import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { ConfigProvider } from "antd"
import { describe, expect, it, vi } from "vitest"
import type { IdentitySummary } from "./api"
import { IdentityVerificationPage } from "./page"

const initial: IdentitySummary = {
  mode: "enforced",
  required: true,
  canVerify: true,
  status: "unverified",
  canAccessBusiness: false,
  version: 0,
  isPlatformAdmin: false,
  currentAttemptId: null,
  maskedName: null,
  maskedNumber: null,
  lastErrorCode: null,
  verifiedAt: null,
  faceInProgress: false,
  providerAvailable: true,
  consentVersion: "2026-11-05-v1",
}
const renderPage = (data = initial) => {
  const api = {
    me: vi.fn(async () => data),
    submit: vi.fn(async () => ({
      id: "attempt",
      status: "verified" as const,
      errorCode: null,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    })),
  }
  const onVerified = vi.fn(async () => {})
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <IdentityVerificationPage userId="user" api={api} onVerified={onVerified} />
    </QueryClientProvider>,
  )
  return { api, onVerified }
}
describe("identity upload page", () => {
  it("uses a new request key after a lost response is found to have failed", async () => {
    let current = initial
    const keys: string[] = []
    const api = {
      me: async () => current,
      submit: async (_file: File, _consent: string, key: string) => {
        keys.push(key)
        current = {
          ...initial,
          status: "error",
          currentAttemptId: "attempt-one",
          lastErrorCode: "identity_provider_unavailable",
        }
        throw new TypeError("Response lost")
      },
    }
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <IdentityVerificationPage userId="user" api={api} onVerified={async () => {}} />
      </QueryClientProvider>,
    )
    await screen.findByRole("button", { name: /提交认证/ })
    await userEvent.upload(
      screen.getByLabelText("身份证人像面"),
      new File(["photo"], "id.png", { type: "image/png" }),
    )
    await userEvent.click(screen.getByRole("checkbox"))
    await userEvent.click(screen.getByRole("button", { name: /提交认证/ }))
    await screen.findByText("网络请求未完成，请刷新状态后再试。")
    await waitFor(() => expect(screen.getByRole("button", { name: /提交认证/ })).toBeEnabled())
    await userEvent.click(screen.getByRole("button", { name: /提交认证/ }))
    expect(keys).toHaveLength(2)
    expect(keys[1]).not.toBe(keys[0])
  })
  it("requires both a photo and separate consent before submitting", async () => {
    const { api } = renderPage()
    const button = await screen.findByRole("button", { name: /提交认证/ })
    expect(button).toBeDisabled()
    await userEvent.upload(
      screen.getByLabelText("身份证人像面"),
      new File(["photo"], "id.png", { type: "image/png" }),
    )
    expect(button).toBeDisabled()
    expect(api.submit).not.toHaveBeenCalled()
  })
  it("asks for a face check after the document has passed", async () => {
    renderPage({
      ...initial,
      status: "pending_face",
      maskedName: "张*",
    })
    expect(await screen.findByRole("button", { name: "开始人脸识别" })).toBeVisible()
    expect(screen.getByText("证件姓名 张*")).toBeVisible()
    expect(screen.queryByLabelText("身份证人像面")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "查询核验结果" })).not.toBeInTheDocument()
  })
  it("starts face verification using getMetaInfo object or string and navigates to https url", async () => {
    const faceWindow = window as Window & { getMetaInfo?: (() => unknown) | undefined }
    const previous = faceWindow.getMetaInfo
    faceWindow.getMetaInfo = () => ({ zimVer: "3.0.0", bioMetaInfo: "4.1.0" })
    const startFace = vi.fn(async () => ({
      certifyId: "face-certify-01",
      certifyUrl: "https://t.aliyun.com/face-web",
    }))
    const navigateToFace = vi.fn()
    try {
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <IdentityVerificationPage
            userId="user"
            api={{
              me: async () => ({ ...initial, status: "pending_face", maskedName: "张*" }),
              submit: vi.fn(),
              startFace,
            }}
            navigateToFace={navigateToFace}
            onVerified={async () => {}}
          />
        </QueryClientProvider>,
      )
      await userEvent.click(await screen.findByRole("button", { name: "开始人脸识别" }))
      await waitFor(() =>
        expect(startFace).toHaveBeenCalledWith(
          JSON.stringify({ zimVer: "3.0.0", bioMetaInfo: "4.1.0" }),
          expect.stringMatching(/^(WEB|H5)$/),
        ),
      )
      expect(navigateToFace).toHaveBeenCalledWith("https://t.aliyun.com/face-web")
    } finally {
      faceWindow.getMetaInfo = previous
    }
  })
  it("confirms face verification on return from Aliyun and supports manual recheck when pending", async () => {
    const previousUrl = window.location.href
    window.history.replaceState(null, "", "/profile?face=1")
    let current: IdentitySummary = {
      ...initial,
      status: "pending_face",
      faceInProgress: true,
      maskedName: "张*",
    }
    let checks = 0
    const onVerified = vi.fn(async () => {})
    const completeFace = vi.fn(async () => {
      checks += 1
      if (checks === 1) return current
      current = {
        ...current,
        status: "verified",
        faceInProgress: false,
        canAccessBusiness: true,
        version: 2,
      }
      return current
    })
    try {
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <IdentityVerificationPage
            userId="user"
            api={{
              me: async () => current,
              submit: vi.fn(),
              completeFace,
            }}
            onVerified={onVerified}
          />
        </QueryClientProvider>,
      )
      expect(
        await screen.findByText(
          "尚未检测到人脸核验结果。如已完成刷脸，请稍候点击“查询核验结果”，或重新开始人脸识别。",
        ),
      ).toBeVisible()
      expect(window.location.search).toBe("")
      await userEvent.click(screen.getByRole("button", { name: /查询核验结果/ }))
      expect(await screen.findByText("已认证", { exact: true })).toBeVisible()
      await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1))
    } finally {
      window.history.replaceState(null, "", previousUrl)
    }
  })
  it("shows masked name and ID number when verified without another upload or entry action", async () => {
    renderPage({
      ...initial,
      status: "verified",
      canAccessBusiness: true,
      maskedName: "张*丰",
      maskedNumber: "1101**********1234",
    })
    expect(await screen.findByText("已认证", { exact: true })).toBeVisible()
    expect(screen.getByText("张*丰", { exact: true })).toBeVisible()
    expect(screen.getByText("1101**********1234", { exact: true })).toBeVisible()
    expect(screen.queryByRole("button", { name: "进入系统" })).not.toBeInTheDocument()
    expect(screen.queryByLabelText("身份证人像面")).not.toBeInTheDocument()
  })
  it("refreshes the session when a pending verification is later confirmed", async () => {
    // Given
    let current: IdentitySummary = { ...initial, status: "verifying" }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const onVerified = vi.fn(async () => {})
    render(
      <QueryClientProvider client={client}>
        <IdentityVerificationPage
          userId="user"
          api={{ me: async () => current, submit: vi.fn() }}
          onVerified={onVerified}
        />
      </QueryClientProvider>,
    )
    await screen.findByText("认证中", { exact: true })

    // When
    current = { ...initial, status: "verified", canAccessBusiness: true, version: 1 }
    await client.refetchQueries({ queryKey: ["identity", "user"] })

    // Then
    expect(await screen.findByText("已认证", { exact: true })).toBeVisible()
    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1))
    expect(screen.queryByLabelText("身份证人像面")).not.toBeInTheDocument()
  })
})

describe("alipay face verification", () => {
  const certifyUrl = "https://openapi.example/gateway.do?method=alipay.user.certify.open.certify"
  const pending: IdentitySummary = {
    ...initial,
    status: "pending_face",
    faceProvider: "alipay",
    maskedName: "张*",
  }
  const renderAlipay = (
    options: {
      readonly me?: () => Promise<IdentitySummary>
      readonly completeFace?: () => Promise<IdentitySummary>
      readonly onVerified?: () => Promise<void>
    } = {},
  ) => {
    const startFace = vi.fn(async (_meta?: string, _client?: "WEB" | "H5") => ({
      certifyId: "CERT-1",
      certifyUrl,
    }))
    const completeFace = vi.fn(options.completeFace ?? (async () => pending))
    const navigateToFace = vi.fn()
    // jsdom 不触发动画结束事件，关掉动画弹窗才会立刻出现和消失。
    const view = render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <IdentityVerificationPage
            userId="user"
            api={{
              me: options.me ?? (async () => pending),
              submit: vi.fn(),
              startFace,
              completeFace,
            }}
            facePollMs={20}
            navigateToFace={navigateToFace}
            onVerified={options.onVerified ?? (async () => {})}
          />
        </QueryClientProvider>
      </ConfigProvider>,
    )
    return { completeFace, navigateToFace, startFace, view }
  }
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  it("shows a QR modal on desktop and never loads the Aliyun SDK", async () => {
    const { navigateToFace, startFace } = renderAlipay({
      completeFace: async () => ({ ...pending, faceInProgress: true }),
    })
    await userEvent.click(await screen.findByRole("button", { name: "开始人脸识别" }))
    const dialog = await screen.findByRole("dialog")
    const code = await within(dialog).findByRole("img", { name: "支付宝扫码二维码" })
    await waitFor(() => expect(code).toBeVisible())
    expect(startFace).toHaveBeenCalledWith(undefined, "WEB")
    expect(navigateToFace).not.toHaveBeenCalled()
    expect(document.querySelector('script[src*="alicdn"]')).toBeNull()
    expect(screen.getByText(/人脸核身由支付宝完成/)).toBeVisible()
  })

  it("navigates to the https certify url on mobile without a modal", async () => {
    const agent = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148")
    try {
      const { navigateToFace, startFace } = renderAlipay()
      await userEvent.click(await screen.findByRole("button", { name: "开始人脸识别" }))
      await waitFor(() => expect(navigateToFace).toHaveBeenCalledWith(certifyUrl))
      expect(startFace).toHaveBeenCalledWith(undefined, "H5")
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    } finally {
      agent.mockRestore()
    }
  })

  it("polls the result and closes the modal once verified", async () => {
    let current: IdentitySummary = { ...pending, faceInProgress: true }
    let checks = 0
    const onVerified = vi.fn(async () => {})
    const { completeFace } = renderAlipay({
      me: async () => current,
      onVerified,
      completeFace: async () => {
        checks += 1
        if (checks >= 3)
          current = { ...current, status: "verified", faceInProgress: false, version: 2 }
        return current
      },
    })
    await userEvent.click(await screen.findByRole("button", { name: "开始人脸识别" }))
    await screen.findByRole("dialog")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    expect(completeFace.mock.calls.length).toBeGreaterThanOrEqual(3)
    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1))
    expect(await screen.findByText("已认证", { exact: true })).toBeVisible()
  })

  it("stops polling when the modal is closed", async () => {
    const { completeFace } = renderAlipay({
      completeFace: async () => ({ ...pending, faceInProgress: true }),
    })
    await userEvent.click(await screen.findByRole("button", { name: "开始人脸识别" }))
    const dialog = await screen.findByRole("dialog")
    await waitFor(() => expect(completeFace).toHaveBeenCalled())
    await userEvent.click(within(dialog).getByRole("button", { name: /关\s*闭/ }))
    await sleep(60)
    const settled = completeFace.mock.calls.length
    await sleep(160)
    expect(completeFace.mock.calls.length).toBe(settled)
  })

  it("stops polling when the page unmounts", async () => {
    const { completeFace, view } = renderAlipay({
      completeFace: async () => ({ ...pending, faceInProgress: true }),
    })
    await userEvent.click(await screen.findByRole("button", { name: "开始人脸识别" }))
    await screen.findByRole("dialog")
    await waitFor(() => expect(completeFace).toHaveBeenCalled())
    view.unmount()
    cleanup()
    await sleep(60)
    const settled = completeFace.mock.calls.length
    await sleep(160)
    expect(completeFace.mock.calls.length).toBe(settled)
  })

  it("closes the modal and shows the rejection when the face check fails", async () => {
    let current: IdentitySummary = { ...pending, faceInProgress: true }
    renderAlipay({
      me: async () => current,
      completeFace: async () => {
        current = { ...current, faceInProgress: false, lastErrorCode: "face_liveness_failed" }
        return current
      },
    })
    await userEvent.click(await screen.findByRole("button", { name: "开始人脸识别" }))
    await screen.findByRole("dialog")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    expect(screen.getByRole("button", { name: "开始人脸识别" })).toBeEnabled()
  })
})
