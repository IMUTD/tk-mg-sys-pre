import { createUnconfiguredDeviceAdapter, type DeviceAdapter } from "@tk-mg/device-adapter"
import { checkSystemActorReadiness } from "@tk-mg/task-execution"
import type { Hono } from "hono"
import Redis from "ioredis"
import { createApp } from "./app"
import { createSqlClient } from "./db/client"
import { purgeExpiredOperationalRows } from "./db/retention"
import { UserIdSchema } from "./lib/authorization"
import { createSecretCipher } from "./lib/crypto"
import { createPostgresCrawlRepository } from "./modules/account-pool/crawl-repository"
import { createPostgresPoolRepository } from "./modules/account-pool/pool-repository"
import { createPoolService } from "./modules/account-pool/pool-service"
import { createPostgresAccountPoolRepository } from "./modules/account-pool/repository"
import { createAccountPoolService } from "./modules/account-pool/service"
import { createPostgresAccountRepository } from "./modules/accounts/repository"
import { createAccountService } from "./modules/accounts/service"
import { createPostgresAuditRepository } from "./modules/audit/service"
import { createRedisLoginRateLimiter } from "./modules/auth/login-rate-limit"
import { createPostgresAuthRepository } from "./modules/auth/postgres-repository"
import { createAuthService } from "./modules/auth/service"
import { registerBoxLink } from "./modules/box-link"
import { registerBoxService } from "./modules/box-service"
import { administratorFor } from "./modules/business-labels"
import { createPostgresCustomerRepository } from "./modules/customers/repository"
import { registerCustomerRoutes } from "./modules/customers/routes"
import { createPostgresDeviceCommandRepository } from "./modules/device-commands/postgres-repository"
import { createDeviceCommandService } from "./modules/device-commands/service"
import { createPostgresDeviceRepository } from "./modules/devices/postgres-repository"
import { createDeviceService } from "./modules/devices/service"
import { createDispatchRepository } from "./modules/dispatch/repository"
import { registerDispatchRoutes } from "./modules/dispatch/routes"
import { type IdentityConfig, parseIdentityConfig } from "./modules/identity-verification/config"
import { createIdentityProvider } from "./modules/identity-verification/provider"
import { createIdentityService } from "./modules/identity-verification/service"
import type { IdentityProvider } from "./modules/identity-verification/types"
import { createPostgresMallRepository } from "./modules/mall/repository"
import { createMallService } from "./modules/mall/service"
import { createPostgresPagePermissionRepository } from "./modules/members/page-permission-repository"
import { createPostgresMemberRepository } from "./modules/members/repository"
import { createMemberService } from "./modules/members/service"
import { createMihomoProbeTransport } from "./modules/proxies/mihomo-probe"
import { createPostgresProxyRepository } from "./modules/proxies/repository"
import { createProxyService } from "./modules/proxies/service"
import { createPostgresResourceRepository } from "./modules/resources/repository"
import { createResourceService } from "./modules/resources/service"
import { createPostgresSettingsRepository } from "./modules/settings/repository"
import { createSettingsService } from "./modules/settings/service"
import { createPostgresStorageRepository } from "./modules/storage/repository"
import { createStorageService } from "./modules/storage/service"
import { createPostgresExecutionTaskRepository } from "./modules/task-execution/postgres-repository"
import { createTaskExecutionService } from "./modules/task-execution/service"

export type ProductionAppConfig = {
  readonly identity?: IdentityConfig
  readonly identityProvider?: IdentityProvider
  readonly authCookieSecure?: boolean
  readonly databaseUrl: string
  readonly redisUrl: string
  readonly secretEncryptionKey: string
  readonly systemActorId: string
  readonly deviceAdapter?: DeviceAdapter
}

export type ProductionApp = {
  readonly cleanupIdentity: () => Promise<number>
  readonly app: Hono
  readonly checkReadiness: () => Promise<void>
  readonly close: () => Promise<void>
  readonly purgeExpiredRows: () => Promise<void>
}
const REDIS_READY_TIMEOUT_MS = 2_000
const REDIS_ERROR_LOG_INTERVAL_MS = 30_000

export const pingRedisWithTimeout = async (
  redis: { readonly ping: () => Promise<unknown> },
  timeoutMs = REDIS_READY_TIMEOUT_MS,
): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Redis readiness check timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      redis.ping().then(
        () => resolve(),
        (error) => reject(error),
      )
    })
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export const createProductionApp = (config: ProductionAppConfig): ProductionApp => {
  const client = createSqlClient(config.databaseUrl)
  const redis = new Redis(config.redisUrl, {
    connectTimeout: REDIS_READY_TIMEOUT_MS,
    maxRetriesPerRequest: 1,
  })
  let lastRedisErrorAt = 0
  redis.on("error", (error) => {
    const now = Date.now()
    if (now - lastRedisErrorAt >= REDIS_ERROR_LOG_INTERVAL_MS) {
      lastRedisErrorAt = now
      console.error(
        `redis connection error: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  })
  const authRepository = createPostgresAuthRepository(client)
  const authService = createAuthService(authRepository)
  const auditRepository = createPostgresAuditRepository(client)
  const cipher = createSecretCipher(config.secretEncryptionKey)
  const deviceRepository = createPostgresDeviceRepository(client)
  const deviceService = createDeviceService({
    auditRepository,
    repository: deviceRepository,
  })
  const deviceCommandService = createDeviceCommandService({
    adapter: config.deviceAdapter ?? createUnconfiguredDeviceAdapter(),
    deviceRepository,
    repository: createPostgresDeviceCommandRepository(client),
  })
  const resourceService = createResourceService({
    auditRepository,
    repository: createPostgresResourceRepository(client),
  })
  const accountService = createAccountService({
    auditRepository,
    cipher,
    repository: createPostgresAccountRepository(client),
  })
  const accountPoolService = createAccountPoolService({
    auditRepository,
    repository: createPostgresAccountPoolRepository(client),
  })
  const poolService = createPoolService(createPostgresPoolRepository(client, cipher))
  const dialTransport = createMihomoProbeTransport(
    process.env["MIHOMO_BINARY"] ?? "/usr/local/bin/mihomo",
  )
  const proxyService = createProxyService({
    auditRepository,
    cipher,
    repository: createPostgresProxyRepository(client),
    dialTransport,
  })
  const settingsService = createSettingsService({
    auditRepository,
    cipher,
    repository: createPostgresSettingsRepository(client),
  })
  const storageService = createStorageService({
    auditRepository,
    cipher,
    repository: createPostgresStorageRepository(client),
    resolveOwnerId: async (userId) => {
      const adminId = await administratorFor(client, userId)
      return adminId === null ? null : UserIdSchema.parse(adminId)
    },
  })
  const memberRepository = createPostgresMemberRepository(client)
  const memberService = createMemberService({
    auditRepository,
    pagePermissions: createPostgresPagePermissionRepository(client),
    repository: memberRepository,
  })
  const mallService = createMallService({
    auditRepository,
    repository: createPostgresMallRepository(client),
  })
  const taskExecutionService = createTaskExecutionService({
    deviceRepository,
    repository: createPostgresExecutionTaskRepository(client, {
      actorId: config.systemActorId,
      actorType: "system",
      requestId: "api",
    }),
  })

  const identityConfig = config.identity ?? parseIdentityConfig({})
  const identityService = createIdentityService({
    sql: client,
    cipher,
    config: identityConfig,
    provider: config.identityProvider ?? createIdentityProvider(identityConfig),
  })
  const app = createApp({
    identityService,
    authCookieSecure: config.authCookieSecure ?? true,
    loginRateLimiter: createRedisLoginRateLimiter(redis),
    systemActorId: config.systemActorId,
    auditRepository,
    auditExplorerRepository: auditRepository,
    accessGroupRepository: memberRepository,
    authService,
    deviceService,
    deviceCommandService,
    mallService,
    memberService,
    accountPoolService,
    poolService,
    crawlRepository: createPostgresCrawlRepository(client, cipher),
    accountService,
    proxyService,
    resourceService,
    settingsService,
    storageService,
    taskExecutionService,
  })
  const dispatchRepository = createDispatchRepository(client, cipher)
  const boxLink = registerBoxLink(
    app,
    client,
    config.databaseUrl,
    authService,
    auditRepository,
    (groupId, taskId) => dispatchRepository.autoReplay(groupId, taskId),
    cipher,
  )
  registerBoxService(app, client, authService, auditRepository)
  registerCustomerRoutes(
    app,
    authService,
    auditRepository,
    createPostgresCustomerRepository(client),
  )
  registerDispatchRoutes(app, client, cipher, authService, auditRepository)
  return {
    app,
    cleanupIdentity: () => identityService.cleanupExpired(),
    checkReadiness: async () => {
      await client`select 1`
      await client`select user_id from admin_identity_verification limit 0`
      await client`select id from identity_verification_attempt limit 0`
      await client`select actor_id from identity_password_failure limit 0`
      await pingRedisWithTimeout(redis)
      await checkSystemActorReadiness(client, config.systemActorId)
      await boxLink.checkReadiness()
    },
    close: async () => {
      await dialTransport.close?.()
      await boxLink.close()
      let quitTimer: ReturnType<typeof setTimeout> | undefined
      try {
        await new Promise<void>((resolve) => {
          quitTimer = setTimeout(resolve, REDIS_READY_TIMEOUT_MS)
          redis.quit().then(
            () => resolve(),
            () => resolve(),
          )
        })
      } finally {
        if (quitTimer !== undefined) clearTimeout(quitTimer)
        redis.disconnect()
      }
      await client.end()
    },
    purgeExpiredRows: async () => {
      await purgeExpiredOperationalRows(client)
      await identityService.cleanupExpired()
    },
  }
}
