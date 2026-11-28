import { Readable } from "node:stream"
import CloudAuth, {
  DescribeFaceVerifyRequest,
  Id2MetaVerifyWithOCRAdvanceRequest,
  InitFaceVerifyRequest,
} from "@alicloud/cloudauth20190307"
import { $OpenApiUtil } from "@alicloud/openapi-core"
import { RetryOptions, RuntimeOptions } from "@darabonba/typescript"
import { createAlipayFaceProvider } from "./alipay-face"
import { type IdentityConfig, identityProviderAvailable } from "./config"
import { parseFaceDescribe, parseFaceInit } from "./face-result"
import { parseProviderResponse } from "./provider-result"
import type { FaceOutcome, FaceSession, IdentityProvider, ProviderResult } from "./types"

export const createAliyunIdentityClient = (config: IdentityConfig) =>
  new CloudAuth(
    new $OpenApiUtil.Config({
      accessKeyId: config.accessKeyId,
      accessKeySecret: config.accessKeySecret,
      securityToken: config.securityToken,
      regionId: config.region,
      endpoint: `cloudauth.${config.region}.aliyuncs.com`,
      protocol: "https",
      connectTimeout: 3000,
      readTimeout: 10000,
      retryOptions: new RetryOptions({ retryable: false }),
    }),
  )
export const createIdentityRuntime = () =>
  new RuntimeOptions({
    autoretry: false,
    maxAttempts: 1,
    connectTimeout: 3000,
    readTimeout: 10000,
    retryOptions: new RetryOptions({ retryable: false }),
  })
export const providerFailure = (errorCode: string): ProviderResult => ({
  status: "error",
  errorCode,
  code: null,
  bizCode: null,
  requestId: null,
})
const faceFailure = (errorCode: string): FaceOutcome => ({
  status: "error",
  errorCode,
  requestId: null,
})
export const createAliyunIdentityProvider = (config: IdentityConfig): IdentityProvider => {
  const client = identityProviderAvailable(config) ? createAliyunIdentityClient(config) : null
  return {
    startFace: async (input): Promise<FaceSession> => {
      if (client === null || config.faceSceneId === undefined)
        throw new Error("identity_provider_unavailable")
      const response = await client.initFaceVerifyWithOptions(
        new InitFaceVerifyRequest({
          sceneId: config.faceSceneId,
          outerOrderNo: input.outerOrderNo,
          productCode: "ID_PRO",
          certType: "IDENTITY_CARD",
          certName: input.name,
          certNo: input.number,
          metaInfo: input.metaInfo,
          returnUrl: input.returnUrl,
          certifyUrlType: input.clientType,
          model: "LIVENESS",
        }),
        createIdentityRuntime(),
      )
      const session = parseFaceInit(response.body)
      if (session === null) throw new Error("identity_provider_invalid_response")
      return session
    },
    describeFace: async (certifyId): Promise<FaceOutcome> => {
      if (client === null || config.faceSceneId === undefined)
        return faceFailure("identity_provider_unavailable")
      try {
        const response = await client.describeFaceVerifyWithOptions(
          new DescribeFaceVerifyRequest({ certifyId, sceneId: config.faceSceneId }),
          createIdentityRuntime(),
        )
        return parseFaceDescribe(response.body)
      } catch (error) {
        if (error instanceof Error) return faceFailure("identity_provider_unavailable")
        throw error
      }
    },
    verify: async (image) => {
      if (client === null) return providerFailure("identity_provider_unavailable")
      const stream = Readable.from(image)
      try {
        const response = await client.id2MetaVerifyWithOCRAdvance(
          new Id2MetaVerifyWithOCRAdvanceRequest({ certFileObject: stream }),
          createIdentityRuntime(),
        )
        return parseProviderResponse(response.body)
      } catch (error) {
        // The SDK can include raw response data in errors; only stable local codes leave this boundary.
        if (error instanceof Error) return providerFailure("identity_provider_unavailable")
        throw error
      } finally {
        stream.destroy()
      }
    },
  }
}

/**
 * 证件 OCR 一直走阿里云；人脸这一步按 IDENTITY_FACE_PROVIDER 选择，
 * 选支付宝时只覆盖 startFace / describeFace。
 */
export const createIdentityProvider = (
  config: IdentityConfig,
  fetchImpl?: typeof fetch,
): IdentityProvider => {
  const aliyun = createAliyunIdentityProvider(config)
  const { alipay } = config
  // 认证关闭或密钥没配齐时保持阿里云的实现：它没有客户端，人脸方法只会返回“服务不可用”，
  // 既不会让启动失败，也不会在认证关闭后继续调用支付宝。
  if (
    config.faceProvider !== "alipay" ||
    alipay === undefined ||
    !identityProviderAvailable(config)
  )
    return aliyun
  return { ...aliyun, ...createAlipayFaceProvider(alipay, fetchImpl) }
}
