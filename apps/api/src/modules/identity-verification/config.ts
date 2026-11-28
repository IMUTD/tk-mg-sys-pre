import { z } from "zod"
import { type AlipayCredentials, privateKeyOf, publicKeyOf } from "../../lib/alipay-client"

export type FaceProviderName = "aliyun" | "alipay"

const DEFAULT_ALIPAY_GATEWAY = "https://openapi.alipay.com/gateway.do"

const schema = z.object({
  ADMIN_IDENTITY_MODE: z.enum(["off", "optional", "enforced"]).default("off"),
  ALIYUN_IDENTITY_REGION: z.enum(["cn-beijing", "cn-shanghai"]).default("cn-beijing"),
  ALIBABA_CLOUD_ACCESS_KEY_ID: z.string().min(1).optional(),
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: z.string().min(1).optional(),
  ALIBABA_CLOUD_SECURITY_TOKEN: z.string().min(1).optional(),
  IDENTITY_HMAC_KEY: z
    .string()
    .refine((value) => Buffer.byteLength(value, "utf8") === 32)
    .optional(),
  IDENTITY_HMAC_KEY_VERSION: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,32}$/)
    .default("v1"),
  IDENTITY_DAILY_LIMIT: z.coerce.number().int().positive().max(1000000).default(1000),
  IDENTITY_USER_DAILY_LIMIT: z.coerce.number().int().positive().max(1000).default(5),
  ALIYUN_FACE_SCENE_ID: z.coerce.number().int().positive().safe().optional(),
  IDENTITY_FACE_PROVIDER: z.enum(["aliyun", "alipay"]).default("aliyun"),
  ALIPAY_APP_ID: z.string().trim().min(1).optional(),
  ALIPAY_PRIVATE_KEY: z.string().trim().min(1).optional(),
  ALIPAY_PUBLIC_KEY: z.string().trim().min(1).optional(),
  ALIPAY_GATEWAY: z.string().trim().min(1).optional(),
})
export const parseIdentityConfig = (environment: Readonly<Record<string, string | undefined>>) => {
  const result = schema.safeParse(
    Object.fromEntries(
      Object.entries(environment).map(([key, value]) => [key, value === "" ? undefined : value]),
    ),
  )
  if (!result.success)
    throw new IdentityConfigurationError(
      `Invalid identity configuration: ${result.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
    )
  const parsed = result.data
  if (parsed.ADMIN_IDENTITY_MODE !== "off" && !parsed.IDENTITY_HMAC_KEY)
    throw new IdentityConfigurationError(
      "IDENTITY_HMAC_KEY is required when identity verification is enabled",
    )
  if (
    parsed.ADMIN_IDENTITY_MODE !== "off" &&
    (!parsed.ALIBABA_CLOUD_ACCESS_KEY_ID || !parsed.ALIBABA_CLOUD_ACCESS_KEY_SECRET)
  )
    throw new IdentityConfigurationError(
      "ALIBABA_CLOUD_ACCESS_KEY_ID and ALIBABA_CLOUD_ACCESS_KEY_SECRET are required when identity verification is enabled",
    )
  const enabled = parsed.ADMIN_IDENTITY_MODE !== "off"
  if (
    enabled &&
    parsed.IDENTITY_FACE_PROVIDER === "aliyun" &&
    parsed.ALIYUN_FACE_SCENE_ID === undefined
  )
    throw new IdentityConfigurationError(
      "ALIYUN_FACE_SCENE_ID is required when identity verification is enabled",
    )
  const alipay = alipayCredentials(parsed, enabled)
  return {
    mode: parsed.ADMIN_IDENTITY_MODE,
    region: parsed.ALIYUN_IDENTITY_REGION,
    accessKeyId: parsed.ALIBABA_CLOUD_ACCESS_KEY_ID,
    accessKeySecret: parsed.ALIBABA_CLOUD_ACCESS_KEY_SECRET,
    securityToken: parsed.ALIBABA_CLOUD_SECURITY_TOKEN,
    hmacKey: parsed.IDENTITY_HMAC_KEY,
    hmacKeyVersion: parsed.IDENTITY_HMAC_KEY_VERSION,
    dailyLimit: parsed.IDENTITY_DAILY_LIMIT,
    userDailyLimit: parsed.IDENTITY_USER_DAILY_LIMIT,
    faceSceneId: parsed.ALIYUN_FACE_SCENE_ID,
    faceProvider: parsed.IDENTITY_FACE_PROVIDER as FaceProviderName,
    alipay,
  }
}
export type IdentityConfig = ReturnType<typeof parseIdentityConfig>

/** 只有选了支付宝才读 ALIPAY_*；错误信息只写变量名，不带密钥内容。 */
const alipayCredentials = (
  parsed: z.infer<typeof schema>,
  enabled: boolean,
): AlipayCredentials | undefined => {
  if (parsed.IDENTITY_FACE_PROVIDER !== "alipay") return undefined
  const missing = (
    [
      ["ALIPAY_APP_ID", parsed.ALIPAY_APP_ID],
      ["ALIPAY_PRIVATE_KEY", parsed.ALIPAY_PRIVATE_KEY],
      ["ALIPAY_PUBLIC_KEY", parsed.ALIPAY_PUBLIC_KEY],
    ] as const
  )
    .filter(([, value]) => value === undefined)
    .map(([name]) => name)
  if (missing.length > 0) {
    if (!enabled) return undefined
    throw new IdentityConfigurationError(
      `${missing.join(", ")} required when IDENTITY_FACE_PROVIDER=alipay`,
    )
  }
  const {
    ALIPAY_APP_ID: appId,
    ALIPAY_PRIVATE_KEY: privateKey,
    ALIPAY_PUBLIC_KEY: publicKey,
  } = parsed
  if (appId === undefined || privateKey === undefined || publicKey === undefined) return undefined
  if (enabled) {
    try {
      privateKeyOf(privateKey)
    } catch {
      throw new IdentityConfigurationError("ALIPAY_PRIVATE_KEY cannot be parsed")
    }
    try {
      publicKeyOf(publicKey)
    } catch {
      throw new IdentityConfigurationError("ALIPAY_PUBLIC_KEY cannot be parsed")
    }
  }
  return {
    appId,
    gateway: parsed.ALIPAY_GATEWAY ?? DEFAULT_ALIPAY_GATEWAY,
    privateKey,
    publicKey,
  }
}
export class IdentityConfigurationError extends Error {
  public constructor(message: string) {
    super(message)
    this.name = "IdentityConfigurationError"
  }
}
export const identityProviderAvailable = (config: IdentityConfig): boolean =>
  config.mode !== "off" &&
  Boolean(
    config.accessKeyId &&
      config.accessKeySecret &&
      config.hmacKey &&
      (config.faceProvider === "alipay"
        ? config.alipay !== undefined
        : config.faceSceneId !== undefined),
  )
