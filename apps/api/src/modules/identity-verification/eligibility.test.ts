import { describe, expect, test } from "bun:test"
import { parseIdentityConfig } from "./config"
import { type Actor, type Binding, eligible, summary } from "./repository"

const config = parseIdentityConfig({
  ADMIN_IDENTITY_MODE: "enforced",
  ALIBABA_CLOUD_ACCESS_KEY_ID: "test",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "test",
  ALIYUN_FACE_SCENE_ID: "1000000001",
  IDENTITY_HMAC_KEY: "0123456789abcdef0123456789abcdef",
})
const binding: Binding = {
  status: "unverified",
  version: 0,
  currentAttemptId: null,
  maskedName: null,
  maskedNumber: null,
  lastErrorCode: null,
  verifiedAt: null,
}
const actor = (patch: Partial<Actor> = {}): Actor => ({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  enabled: true,
  role: "operator",
  provisionedBy: "sys",
  isPlatform: false,
  passwordHash: "hash",
  email: "member@example.com",
  displayName: "成员",
  ...patch,
})

describe("identity eligibility", () => {
  test("requires every human account when mode is enforced", () => {
    for (const role of ["administrator", "operator", "engineer"]) {
      const result = summary(
        actor({
          role,
          provisionedBy: role === "administrator" ? "init-tool" : "sys",
        }),
        binding,
        config,
      )
      expect(result.required).toBe(true)
      expect(result.canVerify).toBe(true)
      expect(result.canAccessBusiness).toBe(false)
    }
    const platform = summary(
      actor({ role: "administrator", isPlatform: true, email: "platform@example.com" }),
      binding,
      config,
    )
    expect(platform.required).toBe(true)
    expect(platform.canVerify).toBe(true)
    expect(platform.isPlatformAdmin).toBe(true)
  })

  test("leaves the internal system actor outside verification", () => {
    for (const email of [
      "system-dddddddd-dddd-4ddd-8ddd-dddddddddddd@execution.internal",
      "system-dddddddd-dddd-4ddd-8ddd-dddddddddddd@tk-mg.internal",
    ]) {
      expect(
        eligible(
          actor({
            enabled: false,
            role: "administrator",
            isPlatform: true,
            email,
          }),
        ),
      ).toBe(false)
    }
    const system = actor({
      enabled: false,
      role: "administrator",
      isPlatform: true,
      email: "system-dddddddd-dddd-4ddd-8ddd-dddddddddddd@execution.internal",
    })
    expect(eligible(system)).toBe(false)
    const result = summary(system, binding, config)
    expect(result.status).toBe("not_required")
    expect(result.required).toBe(false)
    expect(result.canVerify).toBe(false)
  })
})
