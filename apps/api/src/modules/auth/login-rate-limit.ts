import { createHash } from "node:crypto"

export type LoginRateLimitResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number }

export type LoginRateLimiter = {
  readonly check: (email: string, clientIp: string) => Promise<LoginRateLimitResult>
  readonly recordFailure: (email: string, clientIp: string) => Promise<void>
  readonly reset: (email: string, clientIp: string) => Promise<void>
}

export type LoginRateLimitOptions = {
  readonly emailMaxFailures?: number
  readonly maxTrackedKeys?: number
  readonly now?: () => number
  readonly pairMaxFailures?: number
  readonly windowMs?: number
}

const DEFAULT_WINDOW_MS = 15 * 60_000
const DEFAULT_PAIR_MAX_FAILURES = 10
const DEFAULT_EMAIL_MAX_FAILURES = 20
const DEFAULT_MAX_TRACKED_KEYS = 10_000
const REDIS_LIMITER_TIMEOUT_MS = 500

const normalizeEmail = (email: string): string => email.trim().toLowerCase()

const hashKey = (value: string): string => createHash("sha256").update(value).digest("hex")

export const extractClientIp = (request: Request): string => {
  const forwarded = request.headers.get("x-forwarded-for")
  if (forwarded !== null && forwarded.trim().length > 0) {
    const parts = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    const last = parts.at(-1)
    if (last !== undefined) return last.slice(0, 64)
  }
  const realIp = request.headers.get("x-real-ip")?.trim()
  if (realIp !== undefined && realIp.length > 0) return realIp.slice(0, 64)
  return "direct"
}

export const createInMemoryLoginRateLimiter = (
  options: LoginRateLimitOptions = {},
): LoginRateLimiter => {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
  const pairMax = options.pairMaxFailures ?? DEFAULT_PAIR_MAX_FAILURES
  const emailMax = options.emailMaxFailures ?? DEFAULT_EMAIL_MAX_FAILURES
  const maxKeys = options.maxTrackedKeys ?? DEFAULT_MAX_TRACKED_KEYS
  const now = options.now ?? (() => Date.now())
  const buckets = new Map<string, number[]>()

  const prune = (key: string, current: number): number[] => {
    const cutoff = current - windowMs
    const existing = buckets.get(key)
    if (existing === undefined) return []
    const active = existing.filter((timestamp) => timestamp > cutoff)
    if (active.length === 0) {
      buckets.delete(key)
    } else if (active.length !== existing.length) {
      buckets.set(key, active)
    }
    return active
  }

  const evictIfFull = (current: number): void => {
    if (buckets.size < maxKeys) return
    for (const key of buckets.keys()) {
      prune(key, current)
      if (buckets.size < maxKeys) return
    }
    const oldest = buckets.keys().next().value
    if (oldest !== undefined) buckets.delete(oldest)
  }

  const pairKey = (email: string, clientIp: string): string =>
    `pair:${normalizeEmail(email)}|${clientIp}`
  const emailKey = (email: string): string => `email:${normalizeEmail(email)}`

  const retrySeconds = (timestamps: readonly number[], current: number): number => {
    const oldest = timestamps[0]
    if (oldest === undefined) return Math.ceil(windowMs / 1000)
    return Math.max(1, Math.ceil((oldest + windowMs - current) / 1000))
  }

  return {
    check: async (email, clientIp) => {
      const current = now()
      const pairHits = prune(pairKey(email, clientIp), current)
      if (pairHits.length >= pairMax) {
        return { allowed: false, retryAfterSeconds: retrySeconds(pairHits, current) }
      }
      const emailHits = prune(emailKey(email), current)
      if (emailHits.length >= emailMax) {
        return { allowed: false, retryAfterSeconds: retrySeconds(emailHits, current) }
      }
      return { allowed: true }
    },
    recordFailure: async (email, clientIp) => {
      const current = now()
      for (const key of [pairKey(email, clientIp), emailKey(email)]) {
        const active = prune(key, current)
        if (active.length === 0) evictIfFull(current)
        active.push(current)
        buckets.set(key, active)
      }
    },
    reset: async (email, clientIp) => {
      buckets.delete(pairKey(email, clientIp))
    },
  }
}

export type RedisRateLimitClient = {
  readonly del: (...keys: string[]) => Promise<number>
  readonly get: (key: string) => Promise<string | null>
  readonly incr: (key: string) => Promise<number>
  readonly pexpire: (key: string, milliseconds: number) => Promise<number>
  readonly pttl: (key: string) => Promise<number>
}

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("redis_rate_limit_timeout")), timeoutMs)
      promise.then(resolve, reject)
    })
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export const createRedisLoginRateLimiter = (
  redis: RedisRateLimitClient,
  options: LoginRateLimitOptions = {},
): LoginRateLimiter => {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
  const pairMax = options.pairMaxFailures ?? DEFAULT_PAIR_MAX_FAILURES
  const emailMax = options.emailMaxFailures ?? DEFAULT_EMAIL_MAX_FAILURES
  const fallback = createInMemoryLoginRateLimiter(options)

  const pairKey = (email: string, clientIp: string): string =>
    `auth:login:fail:pair:${hashKey(`${normalizeEmail(email)}|${clientIp}`)}`
  const emailKey = (email: string): string =>
    `auth:login:fail:email:${hashKey(normalizeEmail(email))}`

  const checkBucket = async (key: string, limit: number): Promise<LoginRateLimitResult> => {
    const raw = await withTimeout(redis.get(key), REDIS_LIMITER_TIMEOUT_MS)
    const count = raw === null ? 0 : Number.parseInt(raw, 10)
    if (!Number.isFinite(count) || count < limit) return { allowed: true }
    const ttlMs = await withTimeout(redis.pttl(key), REDIS_LIMITER_TIMEOUT_MS)
    const retryAfterSeconds =
      ttlMs > 0 ? Math.max(1, Math.ceil(ttlMs / 1000)) : Math.ceil(windowMs / 1000)
    return { allowed: false, retryAfterSeconds }
  }

  const incrementBucket = async (key: string): Promise<void> => {
    const count = await withTimeout(redis.incr(key), REDIS_LIMITER_TIMEOUT_MS)
    if (count === 1) {
      await withTimeout(redis.pexpire(key, windowMs), REDIS_LIMITER_TIMEOUT_MS)
    }
  }

  return {
    check: async (email, clientIp) => {
      try {
        const pair = await checkBucket(pairKey(email, clientIp), pairMax)
        if (!pair.allowed) return pair
        return await checkBucket(emailKey(email), emailMax)
      } catch {
        return fallback.check(email, clientIp)
      }
    },
    recordFailure: async (email, clientIp) => {
      try {
        await incrementBucket(pairKey(email, clientIp))
        await incrementBucket(emailKey(email))
      } catch {
        await fallback.recordFailure(email, clientIp)
      }
    },
    reset: async (email, clientIp) => {
      try {
        await withTimeout(redis.del(pairKey(email, clientIp)), REDIS_LIMITER_TIMEOUT_MS)
      } catch {
        await fallback.reset(email, clientIp)
      }
    },
  }
}
