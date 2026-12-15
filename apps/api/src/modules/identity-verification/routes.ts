import type { Context, Handler, Hono } from "hono"
import { z } from "zod"
import { type UserId, UserIdSchema } from "../../lib/authorization"
import { resolveSessionPrincipal } from "../access/session-cookie"
import type { AuthService } from "../auth/service"
import {
  listQuerySchema,
  readBoundedBody,
  readIdentityMultipart,
  requireSameOrigin,
} from "./http-input"
import { IdentityError, type IdentityService } from "./types"
import { unbindSchema } from "./unbind"

export const registerIdentityRoutes = (
  app: Hono,
  dependencies: { readonly authService: AuthService; readonly service: IdentityService },
): void => {
  const { authService, service } = dependencies
  const endpoint =
    (handler: (context: Context, userId: UserId) => Promise<Response>): Handler =>
    async (context) => {
      context.header("Cache-Control", "no-store")
      try {
        const principal = await resolveSessionPrincipal(context, authService)
        if (!principal) throw new IdentityError("authentication_required", 401)
        if (context.req.method === "POST") requireSameOrigin(context.req.raw)
        return await handler(context, principal.userId)
      } catch (error) {
        if (error instanceof IdentityError)
          return context.json(
            { error: error.code, ...(error.attemptId ? { attemptId: error.attemptId } : {}) },
            error.status,
          )
        if (
          error instanceof z.ZodError ||
          error instanceof SyntaxError ||
          error instanceof TypeError
        )
          return context.json({ error: "invalid_request" }, 400)
        // Unexpected storage failures are never serialized with query parameters or raw provider data.
        if (error instanceof Error) return context.json({ error: "identity_unavailable" }, 503)
        throw error
      }
    }
  app.get(
    "/api/identity-verification/me",
    endpoint(async (context, userId) => context.json(await service.getMe(userId))),
  )
  app.post(
    "/api/identity-verification/attempts",
    endpoint(async (context, userId) => {
      const form = await readIdentityMultipart(context.req.raw)
      const attempt = await service.submit({
        ...form,
        userId,
        idempotencyKey: context.req.header("Idempotency-Key") ?? "",
      })
      return context.json({ attempt }, attempt.status === "verifying" ? 202 : 200)
    }),
  )
  app.post(
    "/api/identity-verification/face",
    endpoint(async (context, userId) => {
      const bytes = await readBoundedBody(context.req.raw)
      const body = z
        .object({
          clientType: z.enum(["WEB", "H5"]).optional(),
          metaInfo: z.string().min(2).max(4096).optional(),
        })
        .parse(JSON.parse(new TextDecoder().decode(bytes)))
      const origin = context.req.header("origin") ?? ""
      return context.json(
        await service.startFace({
          userId,
          ...(body.metaInfo !== undefined ? { metaInfo: body.metaInfo } : {}),
          origin,
          ...(body.clientType !== undefined ? { clientType: body.clientType } : {}),
        }),
      )
    }),
  )
  app.post(
    "/api/identity-verification/face/result",
    endpoint(async (context, userId) => context.json(await service.completeFace(userId))),
  )
  app.post(
    "/api/identity-verification/cancel",
    endpoint(async (context, userId) => context.json(await service.cancelPendingFace(userId))),
  )
  app.get(
    "/api/identity-verification/attempts/:id",
    endpoint(async (context, userId) =>
      context.json({
        attempt: await service.getAttempt(userId, z.uuid().parse(context.req.param("id"))),
      }),
    ),
  )
  app.get(
    "/api/platform/identity-verifications",
    endpoint(async (context, actorId) =>
      context.json(await service.list(actorId, listQuerySchema.parse(context.req.query()))),
    ),
  )
  app.get(
    "/api/platform/identity-verifications/:userId/attempts",
    endpoint(async (context, actorId) =>
      context.json({
        attempts: await service.listAttempts(
          actorId,
          UserIdSchema.parse(context.req.param("userId")),
        ),
        unbindings: await service.listUnbindings(
          actorId,
          UserIdSchema.parse(context.req.param("userId")),
        ),
      }),
    ),
  )
  app.post(
    "/api/platform/identity-verifications/:userId/unbind",
    endpoint(async (context, actorId) => {
      const bytes = await readBoundedBody(context.req.raw)
      const body = unbindSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
      return context.json(
        await service.unbind({
          ...body,
          actorId,
          userId: UserIdSchema.parse(context.req.param("userId")),
          idempotencyKey: context.req.header("Idempotency-Key") ?? "",
        }),
      )
    }),
  )
}
