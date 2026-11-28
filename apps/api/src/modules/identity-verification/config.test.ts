import { expect, it } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { identityProviderAvailable, parseIdentityConfig } from "./config"

it("defaults off when credentials are absent", () => {
  // Given / When
  const config = parseIdentityConfig({})
  // Then
  expect(config.mode).toBe("off")
})
it("requires cloud credentials and face scene id when enabled", () => {
  // Given / When / Then
  expect(() =>
    parseIdentityConfig({
      ADMIN_IDENTITY_MODE: "enforced",
      IDENTITY_HMAC_KEY: "0123456789abcdef0123456789abcdef",
    }),
  ).toThrow()
  expect(() =>
    parseIdentityConfig({
      ADMIN_IDENTITY_MODE: "optional",
      IDENTITY_HMAC_KEY: "0123456789abcdef0123456789abcdef",
      ALIBABA_CLOUD_ACCESS_KEY_ID: "test",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "test",
    }),
  ).toThrow("ALIYUN_FACE_SCENE_ID")
})
it("parses configured mode, region, and face scene id when valid", () => {
  // Given / When
  const config = parseIdentityConfig({
    ADMIN_IDENTITY_MODE: "optional",
    ALIYUN_IDENTITY_REGION: "cn-shanghai",
    ALIYUN_FACE_SCENE_ID: "1000000006",
    IDENTITY_HMAC_KEY: "0123456789abcdef0123456789abcdef",
    ALIBABA_CLOUD_ACCESS_KEY_ID: "test",
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: "test",
  })
  // Then
  expect(config.mode).toBe("optional")
  expect(config.region).toBe("cn-shanghai")
  expect(config.faceSceneId).toBe(1000000006)
})
it("ignores blank optional secrets when mode is off", () => {
  // Given / When
  const config = parseIdentityConfig({
    ADMIN_IDENTITY_MODE: "off",
    ALIBABA_CLOUD_ACCESS_KEY_ID: "",
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
    ALIYUN_FACE_SCENE_ID: "",
    IDENTITY_HMAC_KEY: "",
  })
  // Then
  expect(config.mode).toBe("off")
  expect(config.faceSceneId).toBeUndefined()
})

const alipayKeys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const alipayEnvironment = {
  ADMIN_IDENTITY_MODE: "optional",
  ALIBABA_CLOUD_ACCESS_KEY_ID: "test",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "test",
  IDENTITY_HMAC_KEY: "0123456789abcdef0123456789abcdef",
  IDENTITY_FACE_PROVIDER: "alipay",
  ALIPAY_APP_ID: "2021000000000001",
  ALIPAY_PRIVATE_KEY: alipayKeys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  ALIPAY_PUBLIC_KEY: alipayKeys.publicKey.export({ format: "pem", type: "spki" }).toString(),
}
it("defaults the face provider to aliyun", () => {
  // Given / When
  const config = parseIdentityConfig({})
  // Then
  expect(config.faceProvider).toBe("aliyun")
  expect(config.alipay).toBeUndefined()
})
it("alipay face provider does not require ALIYUN_FACE_SCENE_ID", () => {
  // Given / When
  const config = parseIdentityConfig(alipayEnvironment)
  // Then
  expect(config.faceProvider).toBe("alipay")
  expect(config.faceSceneId).toBeUndefined()
  expect(config.alipay?.appId).toBe("2021000000000001")
  expect(config.alipay?.gateway).toBe("https://openapi.alipay.com/gateway.do")
  expect(identityProviderAvailable(config)).toBe(true)
})
it("alipay face provider uses ALIPAY_GATEWAY when given", () => {
  // Given / When
  const config = parseIdentityConfig({
    ...alipayEnvironment,
    ALIPAY_GATEWAY: "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
  })
  // Then
  expect(config.alipay?.gateway).toBe("https://openapi-sandbox.dl.alipaydev.com/gateway.do")
})
it("alipay face provider requires the app id and both keys", () => {
  for (const name of ["ALIPAY_APP_ID", "ALIPAY_PRIVATE_KEY", "ALIPAY_PUBLIC_KEY"]) {
    // Given
    const environment: Record<string, string | undefined> = { ...alipayEnvironment }
    delete environment[name]
    // When / Then
    expect(() => parseIdentityConfig(environment)).toThrow(name)
  }
})
it("alipay face provider rejects unparsable keys without echoing them", () => {
  // Given / When
  let message = ""
  try {
    parseIdentityConfig({ ...alipayEnvironment, ALIPAY_PRIVATE_KEY: "not-a-key-LEAKME" })
  } catch (error) {
    message = String(error)
  }
  // Then
  expect(message).toContain("ALIPAY_PRIVATE_KEY")
  expect(message).not.toContain("LEAKME")
})
it("rejects an unknown IDENTITY_FACE_PROVIDER", () => {
  // Given / When / Then
  expect(() => parseIdentityConfig({ IDENTITY_FACE_PROVIDER: "wechat" })).toThrow()
})
it("ignores face provider settings when mode is off", () => {
  // Given / When
  const config = parseIdentityConfig({
    ADMIN_IDENTITY_MODE: "off",
    IDENTITY_FACE_PROVIDER: "alipay",
  })
  // Then
  expect(config.mode).toBe("off")
  expect(identityProviderAvailable(config)).toBe(false)
})
