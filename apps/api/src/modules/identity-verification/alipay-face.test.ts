import { describe, expect, it } from "bun:test"
import { createSign, createVerify, generateKeyPairSync } from "node:crypto"
import type { AlipayCredentials } from "../../lib/alipay-client"
import { createAlipayFaceProvider } from "./alipay-face"
import type { FaceInitInput } from "./types"

const merchantKeys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const alipayKeys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const pem = {
  alipayPrivate: alipayKeys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  alipayPublic: alipayKeys.publicKey.export({ format: "pem", type: "spki" }).toString(),
  merchantPrivate: merchantKeys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  merchantPublic: merchantKeys.publicKey.export({ format: "pem", type: "spki" }).toString(),
}
const credentials: AlipayCredentials = {
  appId: "2021000000000001",
  gateway: "https://gateway.invalid/gateway.do",
  privateKey: pem.merchantPrivate,
  publicKey: pem.alipayPublic,
}
const NAME = "张三"
const NUMBER = "11010519491231002X"
const input: FaceInitInput = {
  clientType: "WEB",
  metaInfo: "{}",
  name: NAME,
  number: NUMBER,
  outerOrderNo: "order-1",
  returnUrl: "https://app.example/profile?face=1",
}

const signAs = (privateKey: string, content: string): string => {
  const signer = createSign("RSA-SHA256")
  signer.update(content, "utf8")
  return signer.sign(privateKey, "base64")
}
const reply = (
  nodeKey: string,
  node: Record<string, unknown>,
  privateKey = pem.alipayPrivate,
): Response => {
  const body = JSON.stringify(node)
  return new Response(`{"${nodeKey}":${body},"sign":"${signAs(privateKey, body)}"}`, {
    headers: { "content-type": "application/json;charset=utf-8" },
  })
}
const INITIALIZE = "alipay_user_certify_open_initialize_response"
const QUERY = "alipay_user_certify_open_query_response"
const sentParams = (init: RequestInit | undefined): URLSearchParams =>
  new URLSearchParams(String(init?.body))
const asFetch = (handler: (init: RequestInit | undefined) => Promise<Response>): typeof fetch =>
  (async (_url: unknown, init?: RequestInit) => handler(init)) as unknown as typeof fetch
const providerWith = (handler: (init: RequestInit | undefined) => Promise<Response>) =>
  createAlipayFaceProvider(credentials, asFetch(handler))

describe("alipay face startFace", () => {
  it("sends initialize with the identity and returns a signed certify url", async () => {
    // Given
    let sent: URLSearchParams | null = null
    const provider = providerWith(async (init) => {
      sent = sentParams(init)
      return reply(INITIALIZE, { code: "10000", certify_id: "CERT-1" })
    })
    // When
    const session = await provider.startFace(input)
    // Then
    const params = sent as URLSearchParams | null
    expect(params?.get("method")).toBe("alipay.user.certify.open.initialize")
    expect(JSON.parse(params?.get("biz_content") ?? "{}")).toEqual({
      biz_code: "FACE",
      identity_param: {
        cert_name: NAME,
        cert_no: NUMBER,
        cert_type: "IDENTITY_CARD",
        identity_type: "CERT_INFO",
      },
      merchant_config: { return_url: input.returnUrl },
      outer_order_no: "order-1",
    })
    expect(session.certifyId).toBe("CERT-1")
    const url = new URL(session.certifyUrl)
    expect(url.protocol).toBe("https:")
    expect(url.searchParams.get("method")).toBe("alipay.user.certify.open.certify")
    expect(url.searchParams.get("biz_content")).toBe(JSON.stringify({ certify_id: "CERT-1" }))
    const content = [...url.searchParams.entries()]
      .filter(([key]) => key !== "sign")
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, value]) => `${key}=${value}`)
      .join("&")
    const verifier = createVerify("RSA-SHA256")
    verifier.update(content, "utf8")
    expect(verifier.verify(pem.merchantPublic, url.searchParams.get("sign") ?? "", "base64")).toBe(
      true,
    )
  })

  it("throws a generic error without leaking the identity or keys", async () => {
    // Given
    const failures: Array<() => Promise<Response>> = [
      async () => reply(INITIALIZE, { code: "40004", sub_msg: `${NAME}${NUMBER}` }),
      async () => reply(INITIALIZE, { code: "10000" }),
      async () => {
        throw new DOMException("The operation timed out", "TimeoutError")
      },
      async () => reply(INITIALIZE, { code: "10000", certify_id: "C" }, pem.merchantPrivate),
    ]
    for (const failure of failures) {
      // When
      const error = await providerWith(async () => failure())
        .startFace(input)
        .then(
          () => null,
          (caught: unknown) => caught,
        )
      // Then
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe("identity_provider_unavailable")
      const text = `${String(error)}${(error as Error).stack ?? ""}`
      for (const secret of [NAME, NUMBER, "PRIVATE KEY", pem.merchantPrivate.slice(40, 80)])
        expect(text).not.toContain(secret)
    }
  })
})

describe("alipay face describeFace", () => {
  const describeWith = async (node: Record<string, unknown>, privateKey = pem.alipayPrivate) => {
    let sent: URLSearchParams | null = null
    const outcome = await providerWith(async (init) => {
      sent = sentParams(init)
      return reply(QUERY, node, privateKey)
    }).describeFace("CERT-1")
    const params = sent as URLSearchParams | null
    expect(params?.get("method")).toBe("alipay.user.certify.open.query")
    expect(params?.get("biz_content")).toBe(JSON.stringify({ certify_id: "CERT-1" }))
    return outcome
  }

  it("passes only when passed is exactly T", async () => {
    expect(await describeWith({ code: "10000", passed: "T" })).toEqual({
      requestId: null,
      status: "passed",
    })
    for (const passed of ["F", "t", "", "true", undefined]) {
      const outcome = await describeWith({
        code: "10000",
        ...(passed === undefined ? {} : { passed }),
      })
      expect(outcome).toEqual({ requestId: null, status: "pending" })
    }
  })

  it("reports gateway failure, a failing code and a bad signature as error", async () => {
    const expected = {
      errorCode: "identity_provider_unavailable",
      requestId: null,
      status: "error",
    } as const
    expect(await describeWith({ code: "40004", passed: "T" })).toEqual(expected)
    expect(await describeWith({ code: "10000", passed: "T" }, pem.merchantPrivate)).toEqual(
      expected,
    )
    const unreachable = await providerWith(async () => {
      throw new TypeError("network down")
    }).describeFace("CERT-1")
    expect(unreachable).toEqual(expected)
  })
})
