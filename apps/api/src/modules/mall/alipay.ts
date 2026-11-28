import { createVerify } from "node:crypto"
import {
  ALIPAY_REQUEST_TIMEOUT_MS,
  type AlipayCredentials,
  decodeBody,
  privateKeyOf,
  publicKeyOf,
  shanghaiTimestamp,
  signedQuery,
  textOf,
} from "../../lib/alipay-client"

export type AlipayConfig = AlipayCredentials & {
  readonly notifyUrl: string
  readonly returnUrl: string
}

/** 超过这个时间支付宝不再收款。本地要多等一会儿再关单，迟到的回调才能落账。 */
export const ALIPAY_PAY_TIMEOUT = "30m"

/**
 * 应用 ID、两把密钥和回调地址都配好才启用，没配时页面只显示人工充值，下单接口返回 503。
 * 没有回调地址时付了款也要等补查才到账；密钥解析不了时每笔下单都会失败。
 * 这两种情况都在启动时拦下来，日志里不带密钥内容。
 */
export const alipayConfigFromEnvironment = (
  environment: Readonly<Record<string, string | undefined>>,
): AlipayConfig | null => {
  const read = (key: string): string => environment[key]?.trim() ?? ""
  const appId = read("ALIPAY_APP_ID")
  const privateKey = read("ALIPAY_PRIVATE_KEY")
  const publicKey = read("ALIPAY_PUBLIC_KEY")
  if (appId === "" || privateKey === "" || publicKey === "") return null
  const notifyUrl = read("ALIPAY_NOTIFY_URL")
  if (notifyUrl === "") {
    console.error("alipay disabled: ALIPAY_NOTIFY_URL is required")
    return null
  }
  try {
    privateKeyOf(privateKey)
    publicKeyOf(publicKey)
  } catch {
    console.error("alipay disabled: ALIPAY_PRIVATE_KEY or ALIPAY_PUBLIC_KEY cannot be parsed")
    return null
  }
  return {
    appId,
    gateway: read("ALIPAY_GATEWAY") || "https://openapi.alipay.com/gateway.do",
    notifyUrl,
    privateKey,
    publicKey,
    returnUrl: read("ALIPAY_RETURN_URL"),
  }
}

const canonical = (params: Readonly<Record<string, string>>): string =>
  Object.keys(params)
    .filter((key) => key !== "sign" && key !== "sign_type" && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&")

export type TradeQuery =
  | {
      readonly amount: string
      readonly kind: "found"
      readonly tradeNo: string
      readonly tradeStatus: string
    }
  /** 支付宝没有这笔交易：买家没走到付款那一步。 */
  | { readonly kind: "absent" }

export type AlipayGateway = {
  /** null 表示现在不知道结果（网关故障、超时、验签失败），以后再查。 */
  query(outTradeNo: string): Promise<TradeQuery | null>
  payUrl(input: {
    readonly amountYuan: string
    readonly outTradeNo: string
    readonly subject: string
  }): string
  verifyNotify(params: Readonly<Record<string, string>>): boolean
}

export const isTradePaid = (status: string): boolean =>
  status === "TRADE_SUCCESS" || status === "TRADE_FINISHED"

export const createAlipayGateway = (
  config: AlipayConfig,
  fetchImpl: typeof fetch = fetch,
): AlipayGateway => ({
  payUrl: ({ amountYuan, outTradeNo, subject }) => {
    const query = signedQuery(
      {
        app_id: config.appId,
        biz_content: JSON.stringify({
          out_trade_no: outTradeNo,
          product_code: "FAST_INSTANT_TRADE_PAY",
          subject,
          timeout_express: ALIPAY_PAY_TIMEOUT,
          total_amount: amountYuan,
        }),
        charset: "utf-8",
        format: "JSON",
        method: "alipay.trade.page.pay",
        notify_url: config.notifyUrl,
        return_url: config.returnUrl,
        sign_type: "RSA2",
        timestamp: shanghaiTimestamp(),
        version: "1.0",
      },
      config.privateKey,
    )
    return `${config.gateway}?${query}`
  },
  query: async (outTradeNo) => {
    try {
      const method = "alipay.trade.query"
      const response = await fetchImpl(config.gateway, {
        body: signedQuery(
          {
            app_id: config.appId,
            biz_content: JSON.stringify({ out_trade_no: outTradeNo }),
            charset: "utf-8",
            format: "JSON",
            method,
            sign_type: "RSA2",
            timestamp: shanghaiTimestamp(),
            version: "1.0",
          },
          config.privateKey,
        ),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        method: "POST",
        signal: AbortSignal.timeout(ALIPAY_REQUEST_TIMEOUT_MS),
      })
      const raw = Buffer.from(await response.arrayBuffer())
      // 验签要用原始字节：响应可能是 GBK，先解码再验会失败。
      const matched = /"alipay_trade_query_response":(\{.*\}),"sign":"([^"]+)"/s.exec(
        raw.toString("latin1"),
      )
      if (matched === null) return null
      const verifier = createVerify("RSA-SHA256")
      const signed = Buffer.from(matched[1] ?? "", "latin1")
      verifier.update(signed)
      if (!verifier.verify(publicKeyOf(config.publicKey), matched[2] ?? "", "base64")) return null
      // 只解析验过签的那段。整体解析时，后面追加的同名字段会覆盖验过的内容。
      const node = JSON.parse(
        decodeBody(signed, response.headers.get("content-type") ?? ""),
      ) as Readonly<Record<string, unknown>>
      if (textOf(node, "sub_code") === "ACQ.TRADE_NOT_EXIST") return { kind: "absent" }
      if (textOf(node, "code") !== "10000" || textOf(node, "out_trade_no") !== outTradeNo) {
        return null
      }
      return {
        amount: textOf(node, "total_amount"),
        kind: "found",
        tradeNo: textOf(node, "trade_no"),
        tradeStatus: textOf(node, "trade_status"),
      }
    } catch {
      return null
    }
  },
  verifyNotify: (params) => {
    const { app_id: appId, sign = "" } = params
    if (sign === "" || appId !== config.appId) return false
    const verifier = createVerify("RSA-SHA256")
    verifier.update(canonical(params), "utf8")
    try {
      return verifier.verify(publicKeyOf(config.publicKey), sign, "base64")
    } catch {
      return false
    }
  },
})
