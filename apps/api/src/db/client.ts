import postgres from "postgres"

const DEFAULT_POOL_MAX = 25

const resolvePoolMax = (): number => {
  const raw = process.env["DATABASE_POOL_MAX"]?.trim()
  if (raw === undefined || raw.length === 0) return DEFAULT_POOL_MAX
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return DEFAULT_POOL_MAX
  return Math.min(100, Math.max(5, parsed))
}

export const createSqlClient = (databaseUrl: string) =>
  postgres(databaseUrl, {
    idle_timeout: 20,
    max: resolvePoolMax(),
  })
