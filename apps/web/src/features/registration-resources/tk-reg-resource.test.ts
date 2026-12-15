import { describe, expect, it } from "vitest"

import {
  detectFieldTypeInitial,
  getParsedDataSummary,
  parseSmartData,
  resourcesToCsv,
} from "./tk-reg-resource"

describe("parseSmartData", () => {
  it("detects google email, password and assist email columns", () => {
    // Given
    const raw = "xxx12143@gmail.com----kljo23123----kljoiu@outlook.com"

    // When
    const parsed = parseSmartData(raw)

    // Then
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.mappings.map((mapping) => mapping.type)).toEqual([
      "email",
      "emailPassword",
      "assistEmail",
    ])
  })

  it("detects api sms account and endpoint columns", () => {
    // Given
    const raw = "31123456----https://sms11.com/token=weqe4122132frekrar"

    // When
    const parsed = parseSmartData(raw)

    // Then
    expect(detectFieldTypeInitial(parsed.rows, 0)).toBe("account")
    expect(parsed.mappings.map((mapping) => mapping.type)).toEqual(["account", "api"])
  })
})

describe("registration resource secret redaction", () => {
  it("masks secret fields in table summaries and CSV exports", () => {
    const data = {
      email: "user@outlook.com",
      emailPassword: "PlainEmailPass!",
      msToken: "ms-refresh-token-123",
      pop3Password: "Pop3Secret!",
    }
    const resource = {
      assignTime: null,
      createTime: "2026-12-15 00:00:00",
      data,
      email: "user@outlook.com",
      id: 1,
      recycle: "0" as const,
      remark: "",
      result: "0" as const,
      status: "0" as const,
      tag: "默认",
    }

    const summary = getParsedDataSummary(data)
    const summaryText = JSON.stringify(summary)
    expect(summaryText).toContain("user@outlook.com")
    expect(summaryText).toContain("已配置")
    expect(summaryText).not.toContain("PlainEmailPass!")
    expect(summaryText).not.toContain("ms-refresh-token-123")
    expect(summaryText).not.toContain("Pop3Secret!")

    const csv = resourcesToCsv([resource])
    expect(csv).toContain("user@outlook.com")
    expect(csv).toContain("[已脱敏]")
    expect(csv).not.toContain("PlainEmailPass!")
    expect(csv).not.toContain("ms-refresh-token-123")
    expect(csv).not.toContain("Pop3Secret!")
  })
})
