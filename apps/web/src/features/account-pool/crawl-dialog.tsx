import { DownloadOutlined } from "@ant-design/icons"
import type { TableColumnsType } from "antd"
import { Alert, App, Button, Modal, Progress, Space, Table, Tag } from "antd"
import { type ReactNode, useCallback, useEffect, useState } from "react"

import { type AccountPoolsApi, type CrawlState, poolRequestError } from "./api"
import { CRAWL_OUTCOMES, crawlOutcomeColor, crawlOutcomeLabel } from "./crawl-labels"

export type CrawlDialogApi = Pick<
  AccountPoolsApi,
  "crawlStatus" | "startCrawl" | "cancelCrawl" | "exportCrawl"
>
type CrawlDialogProps = {
  readonly api: CrawlDialogApi
  readonly canWrite: boolean
  readonly groupId: string
  readonly onClose: () => void
  readonly poolId: string
  readonly poolName: string
  readonly pollMs?: number
}

const JOB_LABELS = {
  queued: { color: "default", text: "排队中" },
  running: { color: "processing", text: "采集中" },
  done: { color: "success", text: "已完成" },
  cancelled: { color: "warning", text: "已停止" },
  failed: { color: "error", text: "启动失败" },
} as const

type Issue = CrawlState["issues"][number]
const issueColumns: TableColumnsType<Issue> = [
  { dataIndex: "username", ellipsis: true, key: "username", title: "用户名", width: 180 },
  {
    key: "status",
    render: (_value: unknown, item: Issue) => (
      <Tag color={crawlOutcomeColor(item.status)}>{crawlOutcomeLabel(item.status)}</Tag>
    ),
    title: "结果",
    width: 110,
  },
  { dataIndex: "note", key: "note", title: "原因" },
]

const saveFile = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.download = filename
  link.href = url
  link.click()
  URL.revokeObjectURL(url)
}

export const CrawlDialog = ({
  api,
  canWrite,
  groupId,
  onClose,
  poolId,
  poolName,
  pollMs = 3000,
}: CrawlDialogProps): ReactNode => {
  const { message } = App.useApp()
  const [state, setState] = useState<CrawlState | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: Revision reloads after a start or stop.
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      let again = true
      try {
        const next = await api.crawlStatus(groupId, poolId)
        if (!active) return
        setState(next)
        setLoadError(false)
        again = next.job?.status === "queued" || next.job?.status === "running"
      } catch {
        if (!active) return
        setLoadError(true)
      }
      if (again) timer = setTimeout(() => void load(), pollMs)
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, groupId, poolId, pollMs, revision])

  const run = useCallback(
    async (operation: () => Promise<unknown>): Promise<void> => {
      setBusy(true)
      try {
        await operation()
      } catch (error) {
        message.error(await poolRequestError(error))
      } finally {
        setBusy(false)
        setRevision((value) => value + 1)
      }
    },
    [message],
  )
  const download = async (kind: "accounts" | "videos"): Promise<void> => {
    try {
      saveFile(await api.exportCrawl(groupId, poolId, kind), `${poolName}-${kind}.csv`)
    } catch (error) {
      message.error(await poolRequestError(error))
    }
  }

  const job = state?.job ?? null
  const active = job?.status === "queued" || job?.status === "running"
  const done = job === null ? 0 : job.total - job.counts.pending
  const summary =
    job === null
      ? ""
      : CRAWL_OUTCOMES.filter((outcome) => job.counts[outcome] > 0)
          .map((outcome) => `${crawlOutcomeLabel(outcome)} ${job.counts[outcome]}`)
          .join(" · ")

  return (
    <Modal footer={null} onCancel={onClose} open title={`采集数据 - ${poolName}`} width={760}>
      <p className="stats-notice">
        抓取公开主页上的关注、粉丝、视频数量和能读到的每条视频播放量。能抓到多少存多少，结果只显示在账号池里，不改账号资料。
      </p>
      {loadError ? <Alert message="采集进度加载失败" showIcon type="error" /> : null}
      {state !== null && job === null ? <p>尚未采集过</p> : null}
      {job === null ? null : (
        <>
          <Space wrap>
            <Tag color={JOB_LABELS[job.status].color}>{JOB_LABELS[job.status].text}</Tag>
            <span>{`已处理 ${done} / ${job.total}`}</span>
          </Space>
          <Progress
            percent={job.total === 0 ? 0 : Math.floor((done / job.total) * 100)}
            size="small"
          />
          {summary.length > 0 ? <p>{summary}</p> : null}
          {job.status === "queued" ? (
            <Alert
              message="排队中：需要采集进程在运行，任务按先后顺序处理。"
              showIcon
              type="info"
            />
          ) : null}
          {job.note.length > 0 ? (
            <Alert message={job.note} showIcon type={job.status === "failed" ? "error" : "info"} />
          ) : null}
        </>
      )}
      <Space className="stats-summary" wrap>
        {canWrite ? (
          <>
            <Button
              disabled={busy || active || state === null}
              onClick={() => void run(() => api.startCrawl(groupId, poolId, "all"))}
              type="primary"
            >
              采集全部
            </Button>
            <Button
              disabled={busy || active || job === null}
              onClick={() => void run(() => api.startCrawl(groupId, poolId, "incomplete"))}
            >
              只补未完成
            </Button>
            {active ? (
              <Button
                danger
                disabled={busy}
                onClick={() => void run(() => api.cancelCrawl(groupId, poolId))}
                title="正在采集的账号抓完后停止"
              >
                停止
              </Button>
            ) : null}
          </>
        ) : null}
        <Button
          disabled={job === null}
          icon={<DownloadOutlined aria-hidden />}
          onClick={() => void download("accounts")}
        >
          导出账号 CSV
        </Button>
        <Button
          disabled={job === null}
          icon={<DownloadOutlined aria-hidden />}
          onClick={() => void download("videos")}
        >
          导出视频 CSV
        </Button>
      </Space>
      {state === null || state.issues.length === 0 ? null : (
        <Table<Issue>
          columns={issueColumns}
          dataSource={[...state.issues]}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          rowKey="accountId"
          size="small"
          title={() => "未完整采集的账号（最多列出 200 个，全部见导出文件）"}
        />
      )}
    </Modal>
  )
}
