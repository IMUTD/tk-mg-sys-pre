import { useQuery } from "@tanstack/react-query"
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Modal,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd"
import { useEffect, useRef, useState } from "react"
import { type IdentityApi, IdentityRequestError, identityApi } from "./api"
import { QrCode } from "./qr-code"
import { identityErrorText, statusLabels } from "./status"

// 二维码和链接 35 分钟后失效（与后端 FACE_TTL_MS 一致），轮询到点就停。
const FACE_POLL_LIMIT_MS = 35 * 60_000
const FACE_SDK_URL = "https://o.alicdn.com/yd-cloudauth/cloudauth-cdn/jsvm_all.js"
let pendingFaceSdkLoad: Promise<void> | null = null

const readFaceMetaGetter = (): (() => unknown) | undefined => {
  const candidate = (window as Window & { getMetaInfo?: unknown }).getMetaInfo
  return typeof candidate === "function" ? (candidate as () => unknown) : undefined
}

const normalizeFaceMeta = (value: unknown): string => {
  const serialized = typeof value === "string" ? value : JSON.stringify(value)
  if (typeof serialized !== "string" || serialized.length < 2)
    throw new IdentityRequestError("face_sdk_unavailable")
  try {
    const parsed: unknown = JSON.parse(serialized)
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      throw new IdentityRequestError("face_sdk_unavailable")
  } catch {
    throw new IdentityRequestError("face_sdk_unavailable")
  }
  return serialized
}

const loadFaceSdk = (): Promise<void> => {
  if (pendingFaceSdkLoad !== null) return pendingFaceSdkLoad
  pendingFaceSdkLoad = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script")
    script.src = FACE_SDK_URL
    script.async = true
    script.onload = () => {
      pendingFaceSdkLoad = null
      resolve()
    }
    script.onerror = () => {
      pendingFaceSdkLoad = null
      script.remove()
      reject(new IdentityRequestError("face_sdk_unavailable"))
    }
    document.head.append(script)
  })
  return pendingFaceSdkLoad
}

const loadFaceMeta = async (): Promise<string> => {
  const existing = readFaceMetaGetter()
  if (existing !== undefined) return normalizeFaceMeta(existing())
  await loadFaceSdk()
  const loaded = readFaceMetaGetter()
  if (loaded === undefined) throw new IdentityRequestError("face_sdk_unavailable")
  return normalizeFaceMeta(loaded())
}

const detectFaceClientType = (): "WEB" | "H5" =>
  /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MicroMessenger/i.test(navigator.userAgent)
    ? "H5"
    : "WEB"

export const IdentityVerificationPage = ({
  userId,
  onVerified,
  api = identityApi,
  navigateToFace = (url) => window.location.assign(url),
  facePollMs = 3_000,
}: {
  readonly userId: string
  readonly onVerified: () => Promise<void>
  readonly api?: Pick<IdentityApi, "me" | "submit"> &
    Partial<Pick<IdentityApi, "startFace" | "completeFace" | "cancelPendingFace">>
  readonly navigateToFace?: (url: string) => void
  readonly facePollMs?: number
}) => {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState("")
  const [consent, setConsent] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [startingFace, setStartingFace] = useState(false)
  const [confirmingFace, setConfirmingFace] = useState(false)
  const [cancellingFace, setCancellingFace] = useState(false)
  const [faceNotice, setFaceNotice] = useState("")
  const [qrUrl, setQrUrl] = useState("")
  const [error, setError] = useState("")
  const key = useRef<string | null>(null)
  const synchronizedVersion = useRef<number | null>(null)
  const faceReturnStarted = useRef(false)
  const state = useQuery({
    queryKey: ["identity", userId],
    queryFn: api.me,
    refetchInterval: (query) => (query.state.data?.status === "verifying" ? 2_000 : false),
  })
  const completedAttempt =
    state.data !== undefined &&
    ["verified", "rejected", "error", "unbound"].includes(state.data.status)
      ? `${state.data.status}:${state.data.currentAttemptId}`
      : null
  useEffect(() => {
    if (completedAttempt !== null) key.current = null
  }, [completedAttempt])
  const verifiedVersion = state.data?.status === "verified" ? state.data.version : null
  useEffect(() => {
    if (verifiedVersion === null || verifiedVersion === synchronizedVersion.current) return
    synchronizedVersion.current = verifiedVersion
    setFile(null)
    setConsent(false)
    setFaceNotice("")
    void onVerified()
  }, [verifiedVersion, onVerified])
  const confirmFace = async () => {
    if (api.completeFace === undefined || confirmingFace) return
    setConfirmingFace(true)
    setError("")
    setFaceNotice("")
    try {
      const updated = await api.completeFace()
      await state.refetch()
      if (updated.status === "pending_face" && updated.lastErrorCode === null)
        setFaceNotice(
          "尚未检测到人脸核验结果。如已完成刷脸，请稍候点击“查询核验结果”，或重新开始人脸识别。",
        )
    } catch (failure) {
      setError(identityErrorText(failure))
      await state.refetch()
    } finally {
      setConfirmingFace(false)
    }
  }
  const confirmFaceRef = useRef(confirmFace)
  confirmFaceRef.current = confirmFace
  const status = state.data?.status
  const pollFace = async (): Promise<boolean> => {
    if (api.completeFace === undefined) return false
    try {
      const updated = await api.completeFace()
      await state.refetch()
      return updated.status === "pending_face" && updated.faceInProgress
    } catch {
      // 网络抖动时下一轮再查；用户也可以关掉弹窗后手动点“查询核验结果”。
      return true
    }
  }
  const pollFaceRef = useRef(pollFace)
  pollFaceRef.current = pollFace
  const polling = qrUrl !== "" && api.completeFace !== undefined
  useEffect(() => {
    if (!polling) return
    const startedAt = Date.now()
    let stopped = false
    let busy = false
    const timer = window.setInterval(() => {
      if (stopped || busy) return
      if (Date.now() - startedAt > FACE_POLL_LIMIT_MS) {
        setQrUrl("")
        return
      }
      busy = true
      void pollFaceRef.current().then((keepWaiting) => {
        busy = false
        if (!stopped && !keepWaiting) setQrUrl("")
      })
    }, facePollMs)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [polling, facePollMs])
  useEffect(() => {
    if (faceReturnStarted.current || status !== "pending_face" || api.completeFace === undefined)
      return
    const url = new URL(window.location.href)
    if (url.searchParams.get("face") !== "1") return
    faceReturnStarted.current = true
    url.searchParams.delete("face")
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`)
    void confirmFaceRef.current()
  }, [api.completeFace, status])
  useEffect(() => {
    if (file === null || typeof URL.createObjectURL !== "function") {
      setPreview("")
      return
    }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const choose = (selected: File | undefined) => {
    key.current = null
    setError("")
    if (selected === undefined) {
      setFile(null)
      return
    }
    if (!["image/jpeg", "image/png"].includes(selected.type) || selected.size > 2_000_000) {
      setFile(null)
      setError("请选择不超过 2 MB 的 JPG 或 PNG 身份证人像面照片。")
      return
    }
    setFile(selected)
  }
  const submit = async () => {
    if (file === null || !consent || state.data === undefined || submitting) return
    setSubmitting(true)
    setError("")
    const requestKey = key.current ?? crypto.randomUUID()
    key.current = requestKey
    try {
      const attempt = await api.submit(file, state.data.consentVersion, requestKey)
      if (attempt.status !== "verifying") key.current = null
      await state.refetch()
      if (attempt.status !== "verified" && attempt.errorCode !== null)
        setError(identityErrorText(new IdentityRequestError(attempt.errorCode)))
    } catch (failure) {
      setError(identityErrorText(failure))
      if (failure instanceof IdentityRequestError && failure.attemptId !== undefined)
        key.current = null
      await state.refetch()
    } finally {
      setSubmitting(false)
    }
  }
  const beginFace = async () => {
    if (api.startFace === undefined || startingFace || confirmingFace) return
    setStartingFace(true)
    setError("")
    setFaceNotice("")
    try {
      const clientType = detectFaceClientType()
      // 支付宝不需要阿里云的设备指纹，也就不加载它的脚本。
      const session =
        state.data?.faceProvider === "alipay"
          ? await api.startFace(undefined, clientType)
          : await api.startFace(await loadFaceMeta(), clientType)
      const target = new URL(session.certifyUrl)
      if (target.protocol !== "https:")
        throw new IdentityRequestError("identity_provider_unavailable")
      if (state.data?.faceProvider === "alipay" && clientType === "WEB") {
        setQrUrl(target.toString())
        setStartingFace(false)
        return
      }
      navigateToFace(target.toString())
    } catch (failure) {
      setError(identityErrorText(failure))
      setStartingFace(false)
    }
  }
  const cancelPending = async () => {
    if (api.cancelPendingFace === undefined || cancellingFace || startingFace || confirmingFace)
      return
    setCancellingFace(true)
    setError("")
    setFaceNotice("")
    setQrUrl("")
    try {
      await api.cancelPendingFace()
      setFile(null)
      setConsent(false)
      key.current = null
      await state.refetch()
    } catch (failure) {
      setError(identityErrorText(failure))
      await state.refetch()
    } finally {
      setCancellingFace(false)
    }
  }
  if (state.isPending)
    return (
      <Spin description="正在读取认证状态…">
        <div style={{ minHeight: 160 }} />
      </Spin>
    )
  if (state.isError || state.data === undefined)
    return (
      <Alert
        type="error"
        title="无法读取认证状态"
        action={<Button onClick={() => void state.refetch()}>重试</Button>}
      />
    )
  const data = state.data
  const processing = submitting || data.status === "verifying"
  return (
    <Card title="实名认证">
      <Space orientation="vertical" size="large" style={{ width: "100%" }}>
        <Tag color={data.status === "verified" ? "success" : "processing"}>
          {statusLabels[data.status]}
        </Tag>
        {data.status === "verified" ? (
          data.maskedName !== null || data.maskedNumber !== null ? (
            <Descriptions column={1} size="small" style={{ overflowWrap: "anywhere" }}>
              {data.maskedName !== null ? (
                <Descriptions.Item label="姓名">{data.maskedName}</Descriptions.Item>
              ) : null}
              {data.maskedNumber !== null ? (
                <Descriptions.Item label="身份证号">{data.maskedNumber}</Descriptions.Item>
              ) : null}
            </Descriptions>
          ) : null
        ) : !data.canVerify ? (
          <Alert type="info" title="当前账号无需认证或认证功能尚未开放" />
        ) : data.status === "pending_face" ? (
          <>
            <Alert
              showIcon
              type="info"
              title="证件已通过，请继续完成人脸识别"
              description={`人脸核身由${data.faceProvider === "alipay" ? "支付宝" : "阿里云"}完成。本系统不保存人脸照片，只记录核验是否通过。`}
            />
            {!data.providerAvailable && (
              <Alert type="warning" title="认证服务尚未就绪，请联系平台管理员" />
            )}
            {data.maskedName !== null ? <span>证件姓名 {data.maskedName}</span> : null}
            {confirmingFace && <Alert showIcon type="info" title="正在确认人脸核验结果，请稍候…" />}
            {faceNotice !== "" && <Alert showIcon type="info" title={faceNotice} />}
            {error !== "" && <Alert showIcon type="error" title={error} />}
            {error === "" && data.lastErrorCode !== null && (
              <Alert
                type="warning"
                title={identityErrorText(new IdentityRequestError(data.lastErrorCode))}
              />
            )}
            <Space wrap>
              <Button
                disabled={!data.providerAvailable || confirmingFace}
                loading={startingFace}
                onClick={() => void beginFace()}
                type="primary"
              >
                开始人脸识别
              </Button>
              {data.faceInProgress && api.completeFace !== undefined && (
                <Button
                  disabled={startingFace || cancellingFace}
                  loading={confirmingFace}
                  onClick={() => void confirmFace()}
                >
                  查询核验结果
                </Button>
              )}
              {api.cancelPendingFace !== undefined && (
                <Button
                  disabled={startingFace || confirmingFace}
                  loading={cancellingFace}
                  onClick={() => void cancelPending()}
                >
                  重新上传证件
                </Button>
              )}
            </Space>
            <Modal
              destroyOnHidden
              footer={<Button onClick={() => setQrUrl("")}>关闭</Button>}
              onCancel={() => setQrUrl("")}
              open={qrUrl !== ""}
              title="用支付宝扫码完成人脸识别"
            >
              <Space
                orientation="vertical"
                size="middle"
                style={{ alignItems: "center", width: "100%" }}
              >
                {qrUrl !== "" && <QrCode value={qrUrl} />}
                <Typography.Paragraph type="secondary">
                  请用手机支付宝扫描二维码，在手机上完成人脸识别。完成后本页会自动更新，二维码 35
                  分钟内有效。
                </Typography.Paragraph>
              </Space>
            </Modal>
          </>
        ) : (
          <>
            <Alert
              showIcon
              type="info"
              title="上传身份证人像面"
              description="系统先核验姓名与身份证号。证件通过后还需要完成人脸识别，两项都通过才算认证完成。"
            />
            {!data.providerAvailable && (
              <Alert type="warning" title="认证服务尚未就绪，请联系平台管理员" />
            )}
            {processing && (
              <Alert
                showIcon
                type="info"
                title="正在核验，请勿重复提交"
                description="页面会自动更新状态；关闭页面不会撤回已经发出的核验。"
              />
            )}
            {error !== "" && <Alert showIcon type="error" title={error} />}
            {error === "" && data.lastErrorCode !== null && (
              <Alert
                type="warning"
                title={identityErrorText(new IdentityRequestError(data.lastErrorCode))}
              />
            )}
            <label htmlFor="identity-photo">身份证人像面</label>
            <input
              style={{ maxWidth: "100%" }}
              id="identity-photo"
              type="file"
              accept="image/jpeg,image/png"
              disabled={processing}
              onChange={(event) => choose(event.target.files?.[0])}
            />
            {preview !== "" && (
              <img
                alt="待提交的身份证人像面预览"
                src={preview}
                style={{ maxWidth: "100%", maxHeight: 220, objectFit: "contain" }}
              />
            )}
            <Typography.Paragraph type="secondary">
              支持 JPG、PNG，单张不超过 2
              MB。本系统不长期保存身份证原图；核验材料会传输给阿里云处理。系统保存必要的加密身份信息和认证记录。
            </Typography.Paragraph>
            <Checkbox
              checked={consent}
              disabled={processing}
              onChange={(event) => setConsent(event.target.checked)}
            >
              我已阅读上述说明，同意将本人身份证照片提供给阿里云进行身份信息核验，并将核验结果用于管理员实名认证。
            </Checkbox>
            <Button
              type="primary"
              loading={processing}
              disabled={file === null || !consent || !data.providerAvailable || processing}
              onClick={() => void submit()}
            >
              提交认证
            </Button>
          </>
        )}
      </Space>
    </Card>
  )
}
