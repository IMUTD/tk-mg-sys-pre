import { describe, expect, it } from "bun:test"
import { createSign, createVerify, generateKeyPairSync } from "node:crypto"
import { type AlipayCredentials, callAlipay, signedGatewayUrl } from "./alipay-client"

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
const METHOD = "alipay.user.certify.open.query"
const NODE_KEY = "alipay_user_certify_open_query_response"

const signAs = (privateKey: string, content: string): string => {
  const signer = createSign("RSA-SHA256")
  signer.update(content, "utf8")
  return signer.sign(privateKey, "base64")
}
const reply = (node: Record<string, string>, privateKey = pem.alipayPrivate): Response => {
  const body = JSON.stringify(node)
  return new Response(`{"${NODE_KEY}":${body},"sign":"${signAs(privateKey, body)}"}`, {
    headers: { "content-type": "application/json;charset=utf-8" },
  })
}
const asFetch = (handler: (init: RequestInit | undefined) => Promise<Response>): typeof fetch =>
  (async (_url: unknown, init?: RequestInit) => handler(init)) as unknown as typeof fetch

describe("callAlipay", () => {
  it("returns the signed node and sends a request signed with the merchant key", async () => {
    let sent: URLSearchParams | null = null
    const node = await callAlipay(
      credentials,
      METHOD,
      { certify_id: "C1" },
      asFetch(async (init) => {
        sent = new URLSearchParams(String(init?.body))
        return reply({ code: "10000", passed: "T" })
      }),
    )
    expect(node).toEqual({ code: "10000", passed: "T" })
    const params = sent as URLSearchParams | null
    expect(params?.get("method")).toBe(METHOD)
    expect(params?.get("app_id")).toBe(credentials.appId)
    expect(params?.get("biz_content")).toBe(JSON.stringify({ certify_id: "C1" }))
    const content = [...(params?.entries() ?? [])]
      .filter(([key]) => key !== "sign")
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, value]) => `${key}=${value}`)
      .join("&")
    const verifier = createVerify("RSA-SHA256")
    verifier.update(content, "utf8")
    expect(verifier.verify(pem.merchantPublic, params?.get("sign") ?? "", "base64")).toBe(true)
  })

  it("ignores a forged node appended after the signed one", async () => {
    const signed = JSON.stringify({ code: "10000", passed: "F" })
    const forged = JSON.stringify({ code: "10000", passed: "T" })
    const body = `{"${NODE_KEY}":${signed},"sign":"${signAs(pem.alipayPrivate, signed)}","${NODE_KEY}":${forged}}`
    const node = await callAlipay(
      credentials,
      METHOD,
      { certify_id: "C1" },
      asFetch(async () => new Response(body)),
    )
    expect(node?.["passed"]).toBe("F")
  })

  it("returns null on bad signature, missing node, HTTP failure and timeout", async () => {
    const call = (handler: () => Promise<Response>) =>
      callAlipay(
        credentials,
        METHOD,
        { certify_id: "C1" },
        asFetch(async () => handler()),
      )
    expect(await call(async () => reply({ code: "10000" }, pem.merchantPrivate))).toBeNull()
    expect(
      await call(async () => new Response(`{"error_response":{"code":"40002"}}`, { status: 200 })),
    ).toBeNull()
    expect(
      await call(async () => {
        throw new TypeError("network down")
      }),
    ).toBeNull()
    expect(
      await call(async () => {
        throw new DOMException("The operation timed out", "TimeoutError")
      }),
    ).toBeNull()
  })
})

describe("signedGatewayUrl", () => {
  it("signs with RSA2 and carries the biz_content", () => {
    const url = new URL(
      signedGatewayUrl(credentials, "alipay.user.certify.open.certify", { certify_id: "C1" }),
    )
    expect(`${url.origin}${url.pathname}`).toBe(credentials.gateway)
    const params = url.searchParams
    expect(params.get("method")).toBe("alipay.user.certify.open.certify")
    expect(params.get("biz_content")).toBe(JSON.stringify({ certify_id: "C1" }))
    expect(params.get("sign_type")).toBe("RSA2")
    expect(params.get("app_id")).toBe(credentials.appId)
    const content = [...params.entries()]
      .filter(([key]) => key !== "sign")
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, value]) => `${key}=${value}`)
      .join("&")
    const verifier = createVerify("RSA-SHA256")
    verifier.update(content, "utf8")
    expect(verifier.verify(pem.merchantPublic, params.get("sign") ?? "", "base64")).toBe(true)
  })
})
