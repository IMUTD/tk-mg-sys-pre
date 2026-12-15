import { EditOutlined, PlusOutlined } from "@ant-design/icons"
import { App, Button, Card, Input, Modal, Space } from "antd"
import { type ReactNode, useEffect, useState } from "react"

import { apiFetch } from "../../lib/api/api-fetch"
import { NasObjectList } from "./nas-list"
import { isHttpUrl, type NasCard, probeNasLogin, readNasCards, readNasPrefix } from "./nas-s3"

type NasCardsProps = {
  readonly canDelete: boolean
  readonly canWrite: boolean
}

type Draft = {
  readonly bucket: string
  readonly endpoint: string
  readonly hasPassword: boolean
  readonly id: string
  readonly loginUrl: string
  readonly name: string
  readonly password: string
  readonly username: string
}

const emptyDraft = (): Draft => ({
  bucket: "",
  endpoint: "",
  hasPassword: false,
  id: crypto.randomUUID(),
  loginUrl: "",
  name: "",
  password: "",
  username: "",
})

const s3Address = (card: Pick<NasCard, "endpoint" | "loginUrl">): string =>
  card.endpoint.length > 0 ? card.endpoint : card.loginUrl

const draftFrom = (card: NasCard): Draft => ({
  bucket: card.bucket,
  endpoint: card.endpoint,
  hasPassword: card.hasPassword,
  id: card.id,
  loginUrl: s3Address(card),
  name: card.name,
  password: "",
  username: card.username,
})

type PersistCard = NasCard & { readonly password?: string }

export const NasCards = ({ canDelete, canWrite }: NasCardsProps): ReactNode => {
  const { message, modal } = App.useApp()
  const [items, setItems] = useState<readonly NasCard[]>([])
  const [prefix, setPrefix] = useState("")
  const [draft, setDraft] = useState<Draft | null>(null)
  const [listing, setListing] = useState<NasCard | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      const response = await apiFetch("/api/storage/configuration", { credentials: "same-origin" })
      if (!response.ok || cancelled) return
      const payload: unknown = await response.json()
      setItems(readNasCards(payload))
      setPrefix(readNasPrefix(payload))
    }
    void load().catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const persist = async (next: readonly PersistCard[]): Promise<boolean> => {
    const response = await apiFetch("/api/storage/configuration", {
      body: JSON.stringify({
        items: next.map((item) => ({
          bucket: item.bucket,
          endpoint: item.endpoint,
          id: item.id,
          loginUrl: item.loginUrl,
          name: item.name,
          ...(item.password && item.password.length > 0 ? { password: item.password } : {}),
          username: item.username,
        })),
      }),
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      method: "PATCH",
    })
    if (!response.ok) {
      message.error("没有保存")
      return false
    }
    const payload: unknown = await response.json()
    setItems(readNasCards(payload))
    setPrefix(readNasPrefix(payload))
    return true
  }

  const saveDraft = async (): Promise<void> => {
    if (draft === null) return
    const trimmedUrl = draft.loginUrl.trim()
    if (
      draft.name.trim().length === 0 ||
      trimmedUrl.length === 0 ||
      draft.username.trim().length === 0 ||
      (!draft.hasPassword && draft.password.length === 0) ||
      !/^[a-z0-9-]{3,63}$/.test(draft.bucket.trim())
    ) {
      message.error("名称、地址、用户名、密码、目录都要填")
      return
    }
    if (!isHttpUrl(trimmedUrl)) {
      message.error("地址必须以 http:// 或 https:// 开头")
      return
    }
    const nextCard: PersistCard = {
      bucket: draft.bucket.trim(),
      endpoint: draft.endpoint,
      hasPassword: draft.hasPassword || draft.password.length > 0,
      id: draft.id,
      loginUrl: trimmedUrl,
      name: draft.name.trim(),
      ...(draft.password.length > 0 ? { password: draft.password } : {}),
      prefix: "",
      username: draft.username.trim(),
    }
    const others = items.filter((item) => item.id !== nextCard.id)
    setBusy(true)
    try {
      const saved = await persist([...others, nextCard])
      if (saved) {
        setDraft(null)
        message.success("已保存")
      }
    } catch {
      message.error("没有保存")
    } finally {
      setBusy(false)
    }
  }

  const testDraft = async (): Promise<void> => {
    if (draft === null) return
    if (draft.password.length === 0) {
      message.warning("请先输入密码再执行本地联通测试")
      return
    }
    setBusy(true)
    try {
      const result = await probeNasLogin(
        draft.loginUrl,
        draft.username,
        draft.password,
        draft.bucket,
        prefix,
      )
      if (result.ok) {
        setDraft({
          ...draft,
          endpoint: result.endpoint,
          loginUrl: result.endpoint.length > 0 ? result.endpoint : draft.loginUrl,
        })
        message.success(result.message)
        return
      }
      message.error(result.message)
    } finally {
      setBusy(false)
    }
  }

  const testCard = async (card: NasCard): Promise<void> => {
    setBusy(true)
    try {
      const response = await apiFetch("/api/storage/nas-refresh", {
        body: JSON.stringify({ nasId: card.id }),
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
      if (!response.ok) {
        message.error("没有连通")
        return
      }
      const body = (await response.json().catch(() => null)) as { queued?: boolean } | null
      if (body?.queued) message.success("已下发盒子巡检，请在数据列表查看")
      else message.warning("当前没有在线盒子可执行检测")
    } catch {
      message.error("没有连通")
    } finally {
      setBusy(false)
    }
  }

  const removeCard = (card: NasCard): void => {
    void modal.confirm({
      cancelText: "取消",
      content: `确定删除「${card.name}」吗？`,
      okText: "确定",
      onOk: () => persist(items.filter((item) => item.id !== card.id)),
      title: "提示",
    })
  }

  return (
    <>
      {canWrite ? (
        <div className="storage-nas-add">
          <Button
            icon={<PlusOutlined aria-hidden />}
            onClick={() => setDraft(emptyDraft())}
            type="primary"
          >
            新增
          </Button>
        </div>
      ) : null}
      {items.length === 0 ? (
        <Card className="storage-empty">暂无 NAS 配置</Card>
      ) : (
        <div className="storage-card-grid">
          {items.map((item) => (
            <Card
              className="storage-card"
              extra={
                canWrite || canDelete ? (
                  <Space size={0}>
                    {canWrite ? (
                      <Button
                        icon={<EditOutlined aria-hidden />}
                        onClick={() => setDraft(draftFrom(item))}
                        size="small"
                        type="link"
                      >
                        编辑
                      </Button>
                    ) : null}
                    {canDelete ? (
                      <Button danger onClick={() => removeCard(item)} size="small" type="link">
                        删除
                      </Button>
                    ) : null}
                  </Space>
                ) : null
              }
              key={item.id}
              title={item.name}
            >
              <p className="storage-endpoint">{s3Address(item)}</p>
              <p className="storage-meta">
                {item.username} · {item.bucket}
              </p>
              <Space className="storage-card-actions" wrap>
                <Button disabled={busy} onClick={() => void testCard(item)}>
                  联通测试
                </Button>
                <Button onClick={() => setListing(item)}>数据列表</Button>
                <Button
                  onClick={() => {
                    const address = s3Address(item)
                    if (!isHttpUrl(address)) {
                      message.error("无效的 NAS 地址")
                      return
                    }
                    window.open(address, "_blank", "noopener,noreferrer")
                  }}
                >
                  打开 NAS
                </Button>
              </Space>
            </Card>
          ))}
        </div>
      )}
      <NasObjectList card={listing} onClose={() => setListing(null)} />
      <Modal
        cancelText="取消"
        confirmLoading={busy}
        destroyOnHidden
        okText="保存"
        onCancel={() => setDraft(null)}
        onOk={() => void saveDraft()}
        open={draft !== null}
        title={draft !== null && draft.hasPassword ? "编辑 NAS" : "新增 NAS"}
      >
        {draft === null ? null : (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Input
              aria-label="名称"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              placeholder="名称"
              value={draft.name}
            />
            <Input
              aria-label="地址"
              onChange={(event) => setDraft({ ...draft, loginUrl: event.target.value })}
              placeholder="http://192.168.76.19:8010"
              value={draft.loginUrl}
            />
            <Input
              aria-label="用户名"
              onChange={(event) => setDraft({ ...draft, username: event.target.value })}
              placeholder="用户名"
              value={draft.username}
            />
            <Input.Password
              aria-label="密码"
              onChange={(event) => setDraft({ ...draft, password: event.target.value })}
              placeholder={draft.hasPassword ? "留空表示不改" : "密码"}
              value={draft.password}
            />
            <Input
              aria-label="目录"
              onChange={(event) => setDraft({ ...draft, bucket: event.target.value })}
              placeholder="目录，例如 backup"
              value={draft.bucket}
            />
            <Button disabled={busy} onClick={() => void testDraft()}>
              联通测试
            </Button>
          </Space>
        )}
      </Modal>
    </>
  )
}
