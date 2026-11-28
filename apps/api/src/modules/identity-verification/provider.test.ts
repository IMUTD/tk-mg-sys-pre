import { expect, it, spyOn } from "bun:test"
import { createSign, generateKeyPairSync } from "node:crypto"
import { IncomingMessage } from "node:http"
import { createRequire } from "node:module"
import { Socket } from "node:net"
import { Readable } from "node:stream"
import {
  DescribeFaceVerifyResponseBody,
  DescribeFaceVerifyResponseBodyResultObject,
  Id2MetaVerifyWithOCRAdvanceRequest,
  Id2MetaVerifyWithOCRResponseBody,
  Id2MetaVerifyWithOCRResponseBodyResultObject,
  InitFaceVerifyResponseBody,
  InitFaceVerifyResponseBodyResultObject,
} from "@alicloud/cloudauth20190307"
import * as core from "@darabonba/typescript"
import { z } from "zod"
import { parseIdentityConfig } from "./config"
import { parseFaceDescribe, parseFaceInit } from "./face-result"
import {
  createAliyunIdentityClient,
  createAliyunIdentityProvider,
  createIdentityProvider,
  createIdentityRuntime,
} from "./provider"
import { parseProviderResponse } from "./provider-result"

const config = parseIdentityConfig({
  ADMIN_IDENTITY_MODE: "optional",
  ALIBABA_CLOUD_ACCESS_KEY_ID: "test",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "test",
  ALIYUN_FACE_SCENE_ID: "1000000006",
  IDENTITY_HMAC_KEY: "0123456789abcdef0123456789abcdef",
})
const sdkTransport = z
  .custom<{ doAction: typeof core.doAction }>(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      "doAction" in value &&
      typeof value.doAction === "function",
  )
  .parse(createRequire(import.meta.url)("@darabonba/typescript/dist/core"))
const reply = (body: string, statusCode = 200) => {
  const incoming = new IncomingMessage(new Socket())
  incoming.statusCode = statusCode
  incoming.headers = { "content-type": "application/json" }
  incoming.push(Buffer.from(body))
  incoming.push(null)
  return new core.Response(incoming)
}
it("parses actual SDK models while ignoring extra OCR card fields", () => {
  // Given
  const body = new Id2MetaVerifyWithOCRResponseBody({
    code: "200",
    requestId: "req",
    resultObject: new Id2MetaVerifyWithOCRResponseBodyResultObject({
      bizCode: "1",
      cardInfo: JSON.stringify({
        certName: "张三",
        certNo: "11010519491231002X",
        address: "ignored",
        nationality: "ignored",
      }),
    }),
  })
  // When
  const result = parseProviderResponse(body)
  // Then
  expect(result.status).toBe("verified")
})
it("disables retry policy on both the official client and runtime", () => {
  // Given / When
  const client = createAliyunIdentityClient(config)
  const runtime = createIdentityRuntime()
  // Then
  expect(client._retryOptions.retryable).toBe(false)
  expect(runtime.autoretry).toBe(false)
  expect(runtime.connectTimeout).toBe(3000)
  expect(runtime.readTimeout).toBe(10000)
})
for (const failingStage of [1, 2, 3]) {
  it(`does not repeat SDK transport when stage ${failingStage} fails`, async () => {
    // Given
    let calls = 0
    const transport = spyOn(sdkTransport, "doAction").mockImplementation(async () => {
      calls++
      if (calls === failingStage) throw new Error("transport failed with sensitive data")
      if (calls === 1)
        return reply(
          JSON.stringify({
            Bucket: "fixture",
            Endpoint: "oss-cn-beijing.aliyuncs.com",
            ObjectKey: "front",
            AccessKeyId: "fixture",
            EncodedPolicy: "fixture",
            Signature: "fixture",
            UseAccelerate: false,
          }),
        )
      return reply("<PostResponse/>", 201)
    })
    try {
      // When
      const client = createAliyunIdentityClient(config)
      client._openPlatformEndpoint = "127.0.0.1:1"
      const result = await client
        .id2MetaVerifyWithOCRAdvance(
          new Id2MetaVerifyWithOCRAdvanceRequest({ certFileObject: Readable.from("fixture") }),
          createIdentityRuntime(),
        )
        .catch((error: unknown) => error)
      // Then
      expect(calls).toBe(failingStage)
      expect(result).toBeInstanceOf(Error)
    } finally {
      transport.mockRestore()
    }
  })
}
it("parses official face SDK models without retaining face material fields", () => {
  const init = parseFaceInit(
    new InitFaceVerifyResponseBody({
      code: "200",
      requestId: "face-init-req",
      resultObject: new InitFaceVerifyResponseBodyResultObject({
        certifyId: "91707dc296d469ad38e4c5efa6a0f24b",
        certifyUrl: "https://t.aliyun.com/face-session",
      }),
    }),
  )
  expect(init).toEqual({
    certifyId: "91707dc296d469ad38e4c5efa6a0f24b",
    certifyUrl: "https://t.aliyun.com/face-session",
  })
  const described = parseFaceDescribe(
    new DescribeFaceVerifyResponseBody({
      code: "200",
      requestId: "face-desc-req",
      resultObject: new DescribeFaceVerifyResponseBodyResultObject({
        passed: "T",
        subCode: "200",
        materialInfo: JSON.stringify({
          facialPictureFront: { pictureUrl: "https://secret/a.jpg" },
        }),
      }),
    }),
  )
  expect(described).toEqual({ status: "passed", requestId: "face-desc-req" })
  expect(JSON.stringify(described)).not.toContain("secret")
})
it("sends WEB or H5 certifyUrlType on InitFaceVerify and sanitizes transport failures", async () => {
  const captured: { readonly query: Map<string, string> }[] = []
  const transport = spyOn(sdkTransport, "doAction").mockImplementation(async (request) => {
    captured.push({ query: new Map(Object.entries(request.query ?? {})) })
    if (captured.length === 1)
      return reply(
        JSON.stringify({
          Code: "200",
          RequestId: "init-req",
          ResultObject: {
            CertifyId: "91707dc296d469ad38e4c5efa6a0f24b",
            CertifyUrl: "https://t.aliyun.com/web-face",
          },
        }),
      )
    throw new Error("raw cloud error with secret payload")
  })
  try {
    const provider = createAliyunIdentityProvider(config)
    const session = await provider.startFace?.({
      clientType: "WEB",
      metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
      name: "张三",
      number: "11010519491231002X",
      outerOrderNo: "order1234567890",
      returnUrl: "https://admin.example/profile?face=1",
    })
    expect(session).toEqual({
      certifyId: "91707dc296d469ad38e4c5efa6a0f24b",
      certifyUrl: "https://t.aliyun.com/web-face",
    })
    expect(captured[0]?.query.get("CertifyUrlType")).toBe("WEB")
    expect(captured[0]?.query.get("ProductCode")).toBe("ID_PRO")
    expect(captured[0]?.query.get("SceneId")).toBe("1000000006")
    const outcome = await provider.describeFace?.("91707dc296d469ad38e4c5efa6a0f24b")
    expect(outcome).toEqual({
      status: "error",
      errorCode: "identity_provider_unavailable",
      requestId: null,
    })
    expect(JSON.stringify(outcome)).not.toContain("secret payload")
  } finally {
    transport.mockRestore()
  }
})

const faceInput = {
  clientType: "WEB",
  metaInfo: JSON.stringify({ zimVer: "3.0.0" }),
  name: "张三",
  number: "11010519491231002X",
  outerOrderNo: "order1234567890",
  returnUrl: "https://admin.example/profile?face=1",
} as const

it("createIdentityProvider uses the aliyun face methods by default", async () => {
  const captured: string[] = []
  const transport = spyOn(sdkTransport, "doAction").mockImplementation(async (request) => {
    captured.push(String(request.query?.["SceneId"]))
    return reply(
      JSON.stringify({
        Code: "200",
        RequestId: "init-req",
        ResultObject: {
          CertifyId: "91707dc296d469ad38e4c5efa6a0f24b",
          CertifyUrl: "https://t.aliyun.com/web-face",
        },
      }),
    )
  })
  try {
    const provider = createIdentityProvider(config)
    const session = await provider.startFace?.(faceInput)
    expect(session?.certifyId).toBe("91707dc296d469ad38e4c5efa6a0f24b")
    expect(captured).toEqual(["1000000006"])
  } finally {
    transport.mockRestore()
  }
})

it("createIdentityProvider with alipay keeps aliyun verify and routes face calls to alipay", async () => {
  const merchant = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const alipay = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const alipayConfig = parseIdentityConfig({
    ADMIN_IDENTITY_MODE: "optional",
    ALIBABA_CLOUD_ACCESS_KEY_ID: "test",
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: "test",
    IDENTITY_HMAC_KEY: "0123456789abcdef0123456789abcdef",
    IDENTITY_FACE_PROVIDER: "alipay",
    ALIPAY_APP_ID: "2021000000000001",
    ALIPAY_PRIVATE_KEY: merchant.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    ALIPAY_PUBLIC_KEY: alipay.publicKey.export({ format: "pem", type: "spki" }).toString(),
  })
  const methods: string[] = []
  const gateway = (async (_url: unknown, init?: RequestInit) => {
    methods.push(new URLSearchParams(String(init?.body)).get("method") ?? "")
    const body = JSON.stringify({ code: "10000", certify_id: "CERT-1" })
    const signer = createSign("RSA-SHA256")
    signer.update(body, "utf8")
    const sign = signer.sign(alipay.privateKey.export({ format: "pem", type: "pkcs8" }), "base64")
    return new Response(`{"alipay_user_certify_open_initialize_response":${body},"sign":"${sign}"}`)
  }) as unknown as typeof fetch
  const aliyunCalls: unknown[] = []
  const transport = spyOn(sdkTransport, "doAction").mockImplementation(async (request) => {
    aliyunCalls.push(request)
    throw new Error("aliyun must not be called for face")
  })
  try {
    const provider = createIdentityProvider(alipayConfig, gateway)
    const session = await provider.startFace?.(faceInput)
    expect(session?.certifyId).toBe("CERT-1")
    expect(methods).toEqual(["alipay.user.certify.open.initialize"])
    expect(aliyunCalls).toHaveLength(0)
    expect(typeof provider.verify).toBe("function")
  } finally {
    transport.mockRestore()
  }
})

it("createIdentityProvider does not throw or reach alipay while identity verification is off", async () => {
  const merchant = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const alipay = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const withKeys = {
    ALIPAY_APP_ID: "2021000000000001",
    ALIPAY_PRIVATE_KEY: merchant.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    ALIPAY_PUBLIC_KEY: alipay.publicKey.export({ format: "pem", type: "spki" }).toString(),
  }
  let gatewayCalls = 0
  const gateway = (async () => {
    gatewayCalls += 1
    throw new Error("alipay must not be called while identity verification is off")
  }) as unknown as typeof fetch
  for (const environment of [
    { ADMIN_IDENTITY_MODE: "off", IDENTITY_FACE_PROVIDER: "alipay" },
    { ADMIN_IDENTITY_MODE: "off", IDENTITY_FACE_PROVIDER: "alipay", ...withKeys },
  ]) {
    const offConfig = parseIdentityConfig(environment)
    const provider = createIdentityProvider(offConfig, gateway)
    await expect(provider.startFace?.(faceInput)).rejects.toThrow("identity_provider_unavailable")
    expect(await provider.describeFace?.("CERT-1")).toEqual({
      errorCode: "identity_provider_unavailable",
      requestId: null,
      status: "error",
    })
  }
  expect(gatewayCalls).toBe(0)
})
