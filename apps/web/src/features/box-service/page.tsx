import { AutoComplete, Card, Input, Select, Space, Table, Typography } from "antd"
import { useCallback, useEffect, useMemo, useState } from "react"
import { apiFetch } from "../../lib/api/api-fetch"

import { ExpiryCell } from "./expiry-cell"
import { type ExpiryState, expiringDays, expirySortKey, expiryState } from "./service-time"

type BoxRow = {
  readonly externalId: string
  readonly host: string
  readonly limited: boolean
  readonly name: string
  readonly ownerEmail?: string
  readonly ownerName?: string
  readonly serviceUntil: string | null
}

type Catalog = {
  readonly boxes: readonly BoxRow[]
}

const stateFilters: readonly { readonly label: string; readonly value: ExpiryState }[] = [
  { label: "未开通", value: "none" },
  { label: "已到期", value: "expired" },
  { label: `${expiringDays} 天内到期`, value: "expiring" },
  { label: "正常", value: "active" },
]

const UNASSIGNED_OWNER = "未分配"

const ownerDisplay = (row: BoxRow): string => {
  const name = row.ownerName?.trim() ?? ""
  const email = row.ownerEmail?.trim() ?? ""
  if (name === "" && email === "") return UNASSIGNED_OWNER
  if (name !== "" && email !== "") return `${name}（${email}）`
  return name || email
}

const readError = async (response: Response): Promise<string> => {
  const body = (await response.json().catch(() => null)) as { error?: string } | null
  return body?.error ?? "请求失败"
}

export const BoxServicePage = () => {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [ownerQuery, setOwnerQuery] = useState("")
  const [keyword, setKeyword] = useState("")
  const [state, setState] = useState<"" | ExpiryState>("")
  const [page, setPage] = useState(1)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await apiFetch("/api/box-service", { credentials: "include" })
      if (!response.ok) {
        setError(await readError(response))
        return
      }
      setCatalog((await response.json()) as Catalog)
      setError("")
    } catch {
      setError("请求失败，请稍后重试")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const ownerOptions = useMemo(() => {
    const labels = new Set<string>()
    for (const row of catalog?.boxes ?? []) labels.add(ownerDisplay(row))
    return [...labels]
      .sort((a, b) => {
        if (a === UNASSIGNED_OWNER) return 1
        if (b === UNASSIGNED_OWNER) return -1
        return a.localeCompare(b, "zh-CN")
      })
      .map((label) => ({ label, value: label }))
  }, [catalog])

  const ownerFiltered = useMemo(() => {
    const query = ownerQuery.trim().toLowerCase()
    if (query === "") return catalog?.boxes ?? []
    return (catalog?.boxes ?? []).filter((row) =>
      [row.ownerName, row.ownerEmail, ownerDisplay(row)].some((value) =>
        (value ?? "").toLowerCase().includes(query),
      ),
    )
  }, [catalog, ownerQuery])

  const counts = useMemo(() => {
    const result: Record<ExpiryState, number> = { active: 0, expired: 0, expiring: 0, none: 0 }
    for (const row of ownerFiltered) result[expiryState(row.serviceUntil)] += 1
    return result
  }, [ownerFiltered])

  const boxes = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    return ownerFiltered
      .filter((row) => state === "" || expiryState(row.serviceUntil) === state)
      .filter(
        (row) =>
          query === "" ||
          [row.name, row.host, row.externalId].some((value) =>
            (value ?? "").toLowerCase().includes(query),
          ),
      )
      .sort(
        (a, b) =>
          expirySortKey(a.serviceUntil) - expirySortKey(b.serviceUntil) ||
          a.name.localeCompare(b.name, "zh-CN"),
      )
  }, [ownerFiltered, keyword, state])

  return (
    <Card title="盒子使用时长">
      <Typography.Paragraph type="secondary">
        时长绑在设备 ID 上，IP
        变化不影响。受限的盒子未开通或已到期时不能下发新任务，已经在排队的任务会照常执行完；测试阶段只有部分盒子受限。本页只有平台方能进入，列出所有盒子，包括还没分配的。
      </Typography.Paragraph>
      <Space wrap style={{ display: "flex", marginBottom: 16 }}>
        <AutoComplete
          allowClear
          aria-label="管理员筛选"
          filterOption={(input, option) =>
            String(option?.label ?? "")
              .toLowerCase()
              .includes(input.trim().toLowerCase())
          }
          options={ownerOptions}
          placeholder="管理员 / 管理员邮箱"
          style={{ width: 260 }}
          value={ownerQuery}
          onChange={(value) => {
            setOwnerQuery(typeof value === "string" ? value : "")
            setPage(1)
          }}
        />
        <Input
          allowClear
          placeholder="IP、名字、设备 ID"
          style={{ width: 280 }}
          value={keyword}
          onChange={(event) => {
            setKeyword(event.target.value)
            setPage(1)
          }}
        />
        <Select
          allowClear
          placeholder="到期状态"
          style={{ width: 160 }}
          value={state || undefined}
          options={stateFilters.map((item) => ({
            label: `${item.label}（${counts[item.value]}）`,
            value: item.value,
          }))}
          onChange={(value) => {
            setState(value ?? "")
            setPage(1)
          }}
        />
      </Space>
      {error !== "" ? <Typography.Paragraph type="danger">{error}</Typography.Paragraph> : null}
      <Table<BoxRow>
        rowKey="externalId"
        loading={loading}
        dataSource={boxes}
        pagination={{
          current: page,
          pageSize: 10,
          showSizeChanger: false,
          onChange: (nextPage) => setPage(nextPage),
        }}
        columns={[
          {
            key: "owner",
            render: (_value: unknown, row: BoxRow) => ownerDisplay(row),
            title: "管理员",
          },
          { title: "名称", dataIndex: "name" },
          { title: "设备 ID", dataIndex: "externalId" },
          { title: "当前 IP", dataIndex: "host" },
          {
            title: "使用到期",
            dataIndex: "serviceUntil",
            render: (_value: string | null, row: BoxRow) => (
              <ExpiryCell limited={row.limited} serviceUntil={row.serviceUntil} />
            ),
          },
        ]}
      />
    </Card>
  )
}
