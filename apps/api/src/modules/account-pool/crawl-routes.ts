import type { Context, Hono } from "hono"
import { canViewPage, Permission } from "../../lib/authorization"
import { PageKey } from "../../lib/pages"
import type { AuditRepository } from "../audit/service"
import type { AuthService } from "../auth/service"
import {
  authorizeOperationRequest,
  hasOperationAuthorizationFailure,
} from "../resources/route-authorization"
import {
  CrawlExportKindSchema,
  CrawlStartSchema,
  type CrawlVideoRow,
  crawlAccountsCsv,
  crawlExportInterruptedLine,
  crawlVideosCsvHeader,
  crawlVideosCsvRows,
} from "./crawl-model"
import type { CrawlRepository } from "./crawl-repository"
import { PoolError, PoolIdSchema } from "./pool-model"

const respond = async (context: Context, operation: () => Promise<Response>): Promise<Response> => {
  try {
    return await operation()
  } catch (error) {
    if (!(error instanceof PoolError)) throw error
    const status =
      error.code === "account_pool_not_found"
        ? 404
        : error.code.startsWith("account_pool_crawl_")
          ? 409
          : 400
    return context.json({ error: error.code }, status)
  }
}

const encodeFilename = (value: string): string =>
  encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )

// The byte-order mark must survive for spreadsheet software, so bodies are sent as raw bytes.
const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

/** Pulls one batch at a time, so a large export never sits in the API's memory at once. */
const videoStream = (batches: AsyncIterable<readonly CrawlVideoRow[]>): ReadableStream => {
  const iterator = batches[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(encode(crawlVideosCsvHeader())),
    pull: async (controller) => {
      try {
        const next = await iterator.next()
        if (next.done) controller.close()
        else controller.enqueue(encode(crawlVideosCsvRows(next.value)))
      } catch (error) {
        // The status line has already gone out, so the only way left to say it failed is the
        // body itself. Only the error's kind is logged; driver messages can hold connection data.
        console.error("Crawl video export interrupted", error instanceof Error ? error.name : "")
        controller.enqueue(encode(crawlExportInterruptedLine()))
        controller.close()
      }
    },
    cancel: async () => {
      await iterator.return?.()
    },
  })
}

type Body = ConstructorParameters<typeof Response>[0]
const download = (kind: string, poolName: string, body: Body): Response => {
  const name = poolName.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")
  return new Response(body, {
    headers: {
      "cache-control": "no-store",
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${kind}.csv"; filename*=UTF-8''${encodeFilename(`${name}-${kind}.csv`)}`,
    },
  })
}

export const registerPoolCrawlRoutes = (
  app: Hono,
  authService: AuthService,
  auditRepository: AuditRepository,
  repository: CrawlRepository,
): void => {
  const root = "/api/groups/:groupId/operations/account-pools/:poolId/crawl"
  // Crawl data lists individual accounts, so the account page is required as well.
  const scoped = async (
    context: Context,
    action: string,
    write: boolean,
    operation: (scope: { groupId: string; actorId: string; poolId: string }) => Promise<Response>,
  ): Promise<Response> => {
    const auth = await authorizeOperationRequest(
      context,
      authService,
      auditRepository,
      action,
      write ? Permission.OperationsWrite : Permission.OperationsRead,
      PageKey.AccountPool,
    )
    if (hasOperationAuthorizationFailure(auth)) return auth.response
    if (!canViewPage(auth.principal.scope, PageKey.Accounts))
      return context.json({ error: "permission_denied" }, 403)
    const poolId = PoolIdSchema.safeParse(context.req.param("poolId"))
    if (!poolId.success) return context.json({ error: "invalid_account_pool_id" }, 400)
    return respond(context, () =>
      operation({ groupId: auth.groupId, actorId: auth.principal.userId, poolId: poolId.data }),
    )
  }

  app.get(root, (context) =>
    scoped(context, "account-pool.crawl.status", false, async ({ groupId, poolId }) =>
      context.json(await repository.status(groupId, poolId)),
    ),
  )
  app.post(root, (context) =>
    scoped(context, "account-pool.crawl.start", true, async ({ groupId, actorId, poolId }) => {
      const body: unknown = await context.req.json().catch(() => null)
      const input = CrawlStartSchema.safeParse(body)
      if (!input.success) return context.json({ error: "invalid_account_pool_request" }, 400)
      return context.json(await repository.start(groupId, actorId, poolId, input.data.mode), 201)
    }),
  )
  app.post(`${root}/cancel`, (context) =>
    scoped(context, "account-pool.crawl.cancel", true, async ({ groupId, actorId, poolId }) =>
      context.json(await repository.cancel(groupId, actorId, poolId)),
    ),
  )
  app.get(`${root}/export`, (context) =>
    scoped(context, "account-pool.crawl.export", false, async ({ groupId, poolId }) => {
      const kind = CrawlExportKindSchema.safeParse(context.req.query("kind"))
      if (!kind.success) return context.json({ error: "invalid_account_pool_request" }, 400)
      if (kind.data === "videos") {
        const videos = await repository.exportVideos(groupId, poolId)
        return download(kind.data, videos.name, videoStream(videos.batches))
      }
      const accounts = await repository.exportAccounts(groupId, poolId)
      return download(kind.data, accounts.name, encode(crawlAccountsCsv(accounts.rows)))
    }),
  )
}
