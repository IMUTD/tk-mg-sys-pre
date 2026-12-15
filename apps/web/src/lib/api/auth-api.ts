import ky, { HTTPError, TimeoutError } from "ky"
import { ZodError, z } from "zod"
import { advanceApiSession } from "./access-events"

export const RoleSchema = z.enum([
  "administrator",
  "operations_director",
  "operator",
  "sales_director",
  "salesperson",
  "engineering_director",
  "engineer",
])
export type Role = z.infer<typeof RoleSchema>

const PageAccessSchema = z.object({
  canDelete: z.boolean(),
  canView: z.boolean(),
  key: z.string(),
})

const ScopeSchema = z.object({
  customer: z.boolean().optional(),
  groupIds: z.array(z.string().uuid()),
  pages: z.array(PageAccessSchema),
  permissions: z.array(z.string()),
  restrictGroups: z.boolean().optional(),
  role: RoleSchema,
})

export const IdentityAccessSchema = z.object({
  mode: z.enum(["off", "optional", "enforced"]),
  required: z.boolean(),
  canVerify: z.boolean(),
  status: z.enum([
    "unverified",
    "verifying",
    "pending_face",
    "verified",
    "rejected",
    "error",
    "unbound",
    "not_required",
  ]),
  canAccessBusiness: z.boolean(),
  version: z.number().int().nonnegative(),
  isPlatformAdmin: z.boolean(),
})

export const SessionUserSchema = z.object({
  identity: IdentityAccessSchema.optional(),
  isPlatformAdmin: z.boolean().optional(),
  displayName: z.string().min(1).optional(),
  email: z.string().email(),
  scope: ScopeSchema,
  userId: z.string().uuid(),
})
export type SessionUser = z.infer<typeof SessionUserSchema>

export const memberDisplayName = (user: SessionUser): string => {
  const name = user.displayName?.trim()
  return name !== undefined && name.length > 0 ? name : user.email
}

const SessionResponseSchema = z.object({ user: SessionUserSchema })
const LoginResponseSchema = SessionResponseSchema

export const LoginInputSchema = z.object({
  email: z.string().trim().email("请输入有效邮箱").max(254, "邮箱过长"),
  password: z.string().min(1, "请输入密码").max(128, "密码最多 128 位"),
})
export type LoginInput = z.infer<typeof LoginInputSchema>

export type SessionState =
  | { readonly kind: "authenticated"; readonly user: SessionUser }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "unavailable" }

export type LoginResult =
  | SessionState
  | { readonly kind: "rate_limited"; readonly retryAfterSeconds?: number }

export interface AuthApi {
  login(input: LoginInput): Promise<LoginResult>
  logout(): Promise<void>
  session(): Promise<SessionState>
}

const isAuthenticationFailure = (error: HTTPError): boolean => error.response.status === 401

const unavailable = (): SessionState => ({ kind: "unavailable" })

export const resolveApiBaseUrl = (apiBaseUrl: string, currentLocation: string): string => {
  const rootRelativePath = apiBaseUrl.startsWith("/") ? apiBaseUrl : `/${apiBaseUrl}`
  return new URL(rootRelativePath, currentLocation).toString()
}

const parseSession = (payload: unknown): SessionState => ({
  kind: "authenticated",
  user: SessionResponseSchema.parse(payload).user,
})

const recoverSessionFailure = (error: unknown): SessionState | null => {
  if (error instanceof HTTPError) {
    return isAuthenticationFailure(error) ? { kind: "unauthenticated" } : unavailable()
  }
  if (error instanceof TimeoutError || error instanceof TypeError || error instanceof ZodError) {
    return unavailable()
  }
  return null
}

export const createAuthApi = (apiBaseUrl = "/api"): AuthApi => {
  const client = ky.create({
    credentials: "include",
    prefixUrl: resolveApiBaseUrl(apiBaseUrl, window.location.href),
    retry: 0,
    timeout: 7_000,
  })

  return {
    login: async (input) => {
      try {
        const payload: unknown = await client.post("auth/login", { json: input }).json()
        const user = LoginResponseSchema.parse(payload).user
        advanceApiSession()
        return {
          kind: "authenticated",
          user,
        }
      } catch (error) {
        if (error instanceof HTTPError && error.response.status === 429) {
          const retryAfter = Number.parseInt(error.response.headers.get("retry-after") ?? "", 10)
          return Number.isFinite(retryAfter) && retryAfter > 0
            ? { kind: "rate_limited", retryAfterSeconds: retryAfter }
            : { kind: "rate_limited" }
        }
        const recovered = recoverSessionFailure(error)
        if (recovered !== null) {
          return recovered
        }
        throw error
      }
    },
    logout: async () => {
      advanceApiSession()
      try {
        await client.post("auth/logout")
      } catch (error) {
        if (
          error instanceof HTTPError ||
          error instanceof TimeoutError ||
          error instanceof TypeError
        ) {
          return
        }
        throw error
      }
    },
    session: async () => {
      try {
        const payload: unknown = await client.get("auth/session").json()
        return parseSession(payload)
      } catch (error) {
        const recovered = recoverSessionFailure(error)
        if (recovered !== null) {
          return recovered
        }
        throw error
      }
    },
  }
}
