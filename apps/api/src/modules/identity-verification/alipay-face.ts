import {
  type AlipayCredentials,
  callAlipay,
  signedGatewayUrl,
  textOf,
} from "../../lib/alipay-client"
import type { FaceInitInput, FaceOutcome, FaceSession } from "./types"

const INITIALIZE = "alipay.user.certify.open.initialize"
const CERTIFY = "alipay.user.certify.open.certify"
const QUERY = "alipay.user.certify.open.query"
const SUCCESS_CODE = "10000"

const unavailable = (): FaceOutcome => ({
  errorCode: "identity_provider_unavailable",
  requestId: null,
  status: "error",
})

/**
 * 支付宝身份认证（人脸）。接口名和字段来自社区资料，未对真实服务验证，联调时可能要调整。
 * 姓名和证件号只放进发往支付宝的请求体，不写日志、不进错误信息。
 * 查询只认 passed === "T"，其余一律当作未完成；拿不准时绝不判定为被拒绝。
 */
export const createAlipayFaceProvider = (
  credentials: AlipayCredentials,
  fetchImpl: typeof fetch = fetch,
): {
  readonly startFace: (input: FaceInitInput) => Promise<FaceSession>
  readonly describeFace: (certifyId: string) => Promise<FaceOutcome>
} => ({
  startFace: async (input) => {
    const node = await callAlipay(
      credentials,
      INITIALIZE,
      {
        biz_code: "FACE",
        identity_param: {
          cert_name: input.name,
          cert_no: input.number,
          cert_type: "IDENTITY_CARD",
          identity_type: "CERT_INFO",
        },
        merchant_config: { return_url: input.returnUrl },
        outer_order_no: input.outerOrderNo,
      },
      fetchImpl,
    )
    const certifyId = node === null ? "" : textOf(node, "certify_id")
    if (node === null || textOf(node, "code") !== SUCCESS_CODE || certifyId === "")
      throw new Error("identity_provider_unavailable")
    return {
      certifyId,
      certifyUrl: signedGatewayUrl(credentials, CERTIFY, { certify_id: certifyId }),
    }
  },
  describeFace: async (certifyId) => {
    const node = await callAlipay(credentials, QUERY, { certify_id: certifyId }, fetchImpl)
    if (node === null || textOf(node, "code") !== SUCCESS_CODE) return unavailable()
    return textOf(node, "passed") === "T"
      ? { requestId: null, status: "passed" }
      : { requestId: null, status: "pending" }
  },
})
