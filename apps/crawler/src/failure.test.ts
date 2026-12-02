import { describe, expect, it } from "bun:test"
import { failureLabel } from "./failure"

describe("failureLabel", () => {
  it("names the error and its code, and nothing that could carry a secret", () => {
    const missing = Object.assign(
      new Error('relation "x" does not exist at postgres://u:secret@host/db'),
      { name: "PostgresError", code: "42P01" },
    )
    expect(failureLabel(missing)).toBe("PostgresError 42P01")
    expect(failureLabel(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(
      "Error ECONNREFUSED",
    )
    expect(failureLabel(Object.assign(new Error("x"), { code: "has spaces secret" }))).toBe("Error")
    expect(failureLabel("boom")).toBe("Error")
  })
})
