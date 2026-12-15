import { Hono } from "hono"
import { registerIdentityGate } from "./modules/access/identity-gate"
import { registerFoundationAccessRoutes } from "./modules/access/routes"
import type { CrawlRepository } from "./modules/account-pool/crawl-repository"
import { registerPoolCrawlRoutes } from "./modules/account-pool/crawl-routes"
import { registerPoolRoutes } from "./modules/account-pool/pool-routes"
import type { PoolService } from "./modules/account-pool/pool-service"
import { registerAccountPoolRoutes } from "./modules/account-pool/routes"
import type { AccountPoolService } from "./modules/account-pool/service"
import { registerAccountRoutes } from "./modules/accounts/routes"
import type { AccountService } from "./modules/accounts/service"
import { registerAuditRoutes } from "./modules/audit/routes"
import type { AuditExplorerRepository, AuditRepository } from "./modules/audit/service"
import { withIdentityAccess } from "./modules/auth/identity-session"
import type { LoginRateLimiter } from "./modules/auth/login-rate-limit"
import { registerAuthRoutes } from "./modules/auth/routes"
import type { AuthService } from "./modules/auth/service"
import { registerDeviceCommandRoutes } from "./modules/device-commands/routes"
import type { DeviceCommandService } from "./modules/device-commands/service"
import { registerDeviceRoutes } from "./modules/devices/routes"
import type { DeviceService } from "./modules/devices/service"
import { registerIdentityRoutes } from "./modules/identity-verification/routes"
import type { IdentityService } from "./modules/identity-verification/types"
import { registerMallRoutes } from "./modules/mall/routes"
import type { MallService } from "./modules/mall/service"
import type { MemberRepository } from "./modules/members/repository"
import { registerMemberRoutes } from "./modules/members/routes"
import type { MemberService } from "./modules/members/service"
import { registerProxyRoutes } from "./modules/proxies/routes"
import type { ProxyService } from "./modules/proxies/service"
import { registerResourceRoutes } from "./modules/resources/routes"
import type { ResourceService } from "./modules/resources/service"
import { registerSettingsRoutes } from "./modules/settings/routes"
import type { SettingsService } from "./modules/settings/service"
import { registerStorageRoutes } from "./modules/storage/routes"
import type { StorageService } from "./modules/storage/service"
import { registerTaskExecutionRoutes } from "./modules/task-execution/routes"
import type { TaskExecutionService } from "./modules/task-execution/service"

type AppOptions = {
  readonly identityService?: IdentityService
  readonly authCookieSecure?: boolean
  readonly loginRateLimiter?: LoginRateLimiter
  readonly systemActorId?: string
  readonly auditExplorerRepository?: AuditExplorerRepository
  readonly auditRepository?: AuditRepository
  readonly authService?: AuthService
  readonly accessGroupRepository?: Pick<MemberRepository, "listGroups">
  readonly accountPoolService?: AccountPoolService
  readonly poolService?: PoolService
  readonly crawlRepository?: CrawlRepository
  readonly accountService?: AccountService
  readonly deviceService?: DeviceService
  readonly deviceCommandService?: DeviceCommandService
  readonly mallService?: MallService
  readonly memberService?: MemberService
  readonly proxyService?: ProxyService
  readonly resourceService?: ResourceService
  readonly settingsService?: SettingsService
  readonly storageService?: StorageService
  readonly taskExecutionService?: TaskExecutionService
}

export const createApp = (options: AppOptions = {}): Hono => {
  const app = new Hono()

  app.get("/health", (context) => context.json({ status: "ok" }))

  if (options.authService !== undefined && options.auditRepository !== undefined) {
    const identityService = options.identityService
    const authService =
      identityService === undefined
        ? options.authService
        : withIdentityAccess(options.authService, (userId) => identityService.getAccess(userId))
    if (options.identityService !== undefined) {
      registerIdentityGate(app, authService)
      registerIdentityRoutes(app, { authService, service: options.identityService })
    }
    registerAuthRoutes(app, authService, options.authCookieSecure ?? true, {
      auditRepository: options.auditRepository,
      loginRateLimiter: options.loginRateLimiter,
      systemActorId: options.systemActorId,
    })
    registerFoundationAccessRoutes(
      app,
      authService,
      options.auditRepository,
      options.accessGroupRepository,
    )
    if (options.settingsService !== undefined) {
      registerSettingsRoutes(app, authService, options.auditRepository, options.settingsService)
    }
    if (options.storageService !== undefined) {
      registerStorageRoutes(app, authService, options.auditRepository, options.storageService)
    }
    if (options.memberService !== undefined) {
      registerMemberRoutes(app, authService, options.auditRepository, options.memberService)
    }
    if (options.auditExplorerRepository !== undefined) {
      registerAuditRoutes(
        app,
        authService,
        options.auditRepository,
        options.auditExplorerRepository,
      )
    }
    if (options.deviceService !== undefined) {
      registerDeviceRoutes(app, authService, options.auditRepository, options.deviceService)
    }
    if (options.deviceCommandService !== undefined) {
      registerDeviceCommandRoutes(
        app,
        authService,
        options.auditRepository,
        options.deviceCommandService,
      )
    }
    if (options.resourceService !== undefined) {
      registerResourceRoutes(app, authService, options.auditRepository, options.resourceService)
    }
    if (options.accountService !== undefined) {
      registerAccountRoutes(app, authService, options.auditRepository, options.accountService)
    }
    if (options.accountPoolService !== undefined) {
      registerAccountPoolRoutes(
        app,
        authService,
        options.auditRepository,
        options.accountPoolService,
      )
    }
    if (options.poolService !== undefined) {
      registerPoolRoutes(app, authService, options.auditRepository, options.poolService)
    }
    if (options.crawlRepository !== undefined) {
      registerPoolCrawlRoutes(app, authService, options.auditRepository, options.crawlRepository)
    }
    if (options.mallService !== undefined) {
      registerMallRoutes(app, options.authService, options.auditRepository, options.mallService)
    }
    if (options.proxyService !== undefined) {
      registerProxyRoutes(app, authService, options.auditRepository, options.proxyService)
    }
    if (options.taskExecutionService !== undefined) {
      registerTaskExecutionRoutes(
        app,
        authService,
        options.auditRepository,
        options.taskExecutionService,
      )
    }
  }

  return app
}
