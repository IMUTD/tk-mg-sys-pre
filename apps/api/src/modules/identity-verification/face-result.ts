import { z } from "zod"
import type { FaceOutcome, FaceSession } from "./types"

const initSchema = z.object({
  code: z.string().max(20),
  requestId: z.string().max(100).optional(),
  resultObject: z
    .object({
      certifyId: z.string().regex(/^[\w-]{8,64}$/),
      certifyUrl: z.string().url().max(2000),
    })
    .optional(),
})
const describeSchema = z.object({
  code: z.string().max(20),
  requestId: z.string().max(100).optional(),
  resultObject: z
    .object({
      passed: z.string().max(8).optional(),
      subCode: z.string().max(20).optional(),
    })
    .optional(),
})

const faceError = (subCode: string | undefined): string => {
  switch (subCode) {
    case "201":
      return "identity_mismatch"
    case "204":
    case "207":
      return "face_mismatch"
    case "205":
      return "face_liveness_failed"
    default:
      return "face_rejected"
  }
}

export const parseFaceInit = (value: unknown): FaceSession | null => {
  const parsed = initSchema.safeParse(value)
  if (!parsed.success || parsed.data.code !== "200" || parsed.data.resultObject === undefined)
    return null
  const url = parsed.data.resultObject.certifyUrl
  if (!url.startsWith("https://")) return null
  return { certifyId: parsed.data.resultObject.certifyId, certifyUrl: url }
}

export const parseFaceDescribe = (value: unknown): FaceOutcome => {
  const parsed = describeSchema.safeParse(value)
  if (!parsed.success)
    return { status: "error", errorCode: "identity_provider_invalid_response", requestId: null }
  const requestId = parsed.data.requestId ?? null
  if (parsed.data.code === "424") return { status: "pending", requestId }
  if (parsed.data.code === "403") return { status: "error", errorCode: "rate_limited", requestId }
  if (parsed.data.code !== "200")
    return { status: "error", errorCode: "identity_provider_unavailable", requestId }
  const result = parsed.data.resultObject
  if (result?.passed === "T" && result.subCode === "200") return { status: "passed", requestId }
  if (result?.passed === "F")
    return { status: "rejected", errorCode: faceError(result.subCode), requestId }
  return { status: "error", errorCode: "identity_provider_invalid_response", requestId }
}
