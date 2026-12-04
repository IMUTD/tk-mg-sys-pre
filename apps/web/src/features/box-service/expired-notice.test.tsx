import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { SERVICE_EXPIRED_TEXT, ServiceExpiredNotice } from "./expired-notice"

describe("box time expiry notice", () => {
  it("sends a box administrator to the platform, since only the platform renews", () => {
    render(<ServiceExpiredNotice />)
    expect(screen.getByText(SERVICE_EXPIRED_TEXT)).toBeInTheDocument()
    expect(SERVICE_EXPIRED_TEXT).toBe("盒子已到期，需由平台方在「客户中心 › 盒子时长」续费")
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })
})
