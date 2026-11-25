import { expect, it } from "bun:test"
import { parseIdentityConfig } from "./config"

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
