import { createPrivateKey, createPublicKey, createSign, createVerify } from "node:crypto"

export type AlipayCredentials = {
  readonly appId: string
  readonly gateway: string
  readonly privateKey: string
  readonly publicKey: string
}

export const ALIPAY_REQUEST_TIMEOUT_MS = 10_000

const pemBody = (value: string): string =>
  value
    .replace(/-----[^-]+-----/g, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "")

/** 控制台给的裸 base64 可能是 PKCS8，也可能是支付宝密钥工具生成的 PKCS1，两种都要认。 */
export const privateKeyOf = (value: string) => {
  if (value.includes("BEGIN")) return createPrivateKey(value.replace(/\\n/g, "\n"))
  const key = Buffer.from(pemBody(value), "base64")
  try {
    return createPrivateKey({ format: "der", key, type: "pkcs8" })
  } catch {
    return createPrivateKey({ format: "der", key, type: "pkcs1" })
  }
}

export const publicKeyOf = (value: string) =>
  createPublicKey(
    value.includes("BEGIN")
      ? value.replace(/\\n/g, "\n")
      : {
          format: "der",
          key: Buffer.from(pemBody(value), "base64"),
          type: "spki",
        },
  )

export const shanghaiTimestamp = (): string => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "2-digit",
    second: "2-digit",
    timeZone: "Asia/Shanghai",
    year: "numeric",
  }).formatToParts(new Date())
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ""
  return `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`
}

export const signedQuery = (
  params: Readonly<Record<string, string>>,
  privateKey: string,
): string => {
  const filled = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== ""))
  const signer = createSign("RSA-SHA256")
  // 请求签名要带上 sign_type，回调验签时才去掉。
  signer.update(
    Object.keys(filled)
      .sort()
      .map((key) => `${key}=${filled[key]}`)
      .join("&"),
    "utf8",
  )
  const sign = signer.sign(privateKeyOf(privateKey), "base64")
  return new URLSearchParams({ ...filled, sign }).toString()
}

export const decodeBody = (body: Buffer, contentType: string): string => {
  const charset =
    /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().toLowerCase().replaceAll("_", "-") ?? "utf-8"
  return charset === "gbk" || charset === "gb2312" || charset === "gb18030"
    ? new TextDecoder("gb18030").decode(body)
    : new TextDecoder("utf-8").decode(body)
}

export const textOf = (node: Readonly<Record<string, unknown>>, key: string): string => {
  const value = node[key]
  return typeof value === "string" ? value : ""
}

const requestParams = (
  credentials: AlipayCredentials,
  method: string,
  bizContent: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> => ({
  app_id: credentials.appId,
  biz_content: JSON.stringify(bizContent),
  charset: "utf-8",
  format: "JSON",
  method,
  sign_type: "RSA2",
  timestamp: shanghaiTimestamp(),
  version: "1.0",
})

/** 页面跳转类接口（如身份认证的 certify）：不发请求，只生成带签名的网关地址。 */
export const signedGatewayUrl = (
  credentials: AlipayCredentials,
  method: string,
  bizContent: Readonly<Record<string, unknown>>,
): string =>
  `${credentials.gateway}?${signedQuery(requestParams(credentials, method, bizContent), credentials.privateKey)}`

/**
 * 调用支付宝网关并返回已验签的响应节点；网关故障、超时、取不到节点、验签失败一律返回 null。
 * 验签用原始字节（响应可能是 GBK），并且只解析验过签的那段，
 * 后面追加的同名字段不能覆盖验过的内容。
 */
export const callAlipay = async (
  credentials: AlipayCredentials,
  method: string,
  bizContent: Readonly<Record<string, unknown>>,
  fetchImpl: typeof fetch = fetch,
): Promise<Readonly<Record<string, unknown>> | null> => {
  try {
    const response = await fetchImpl(credentials.gateway, {
      body: signedQuery(requestParams(credentials, method, bizContent), credentials.privateKey),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      method: "POST",
      signal: AbortSignal.timeout(ALIPAY_REQUEST_TIMEOUT_MS),
    })
    const raw = Buffer.from(await response.arrayBuffer())
    const nodeKey = `${method.replaceAll(".", "_")}_response`
    const matched = new RegExp(`"${nodeKey}":(\\{.*\\}),"sign":"([^"]+)"`, "s").exec(
      raw.toString("latin1"),
    )
    if (matched === null) return null
    const signed = Buffer.from(matched[1] ?? "", "latin1")
    const verifier = createVerify("RSA-SHA256")
    verifier.update(signed)
    if (!verifier.verify(publicKeyOf(credentials.publicKey), matched[2] ?? "", "base64"))
      return null
    return JSON.parse(decodeBody(signed, response.headers.get("content-type") ?? "")) as Readonly<
      Record<string, unknown>
    >
  } catch {
    return null
  }
}
