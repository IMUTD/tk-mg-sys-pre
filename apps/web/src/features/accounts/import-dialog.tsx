import { UploadOutlined } from "@ant-design/icons"
import { Alert, Button, Form, Input, Modal, Radio, Select, Space, Table } from "antd"
import { type ChangeEvent, type ReactNode, useMemo, useRef, useState } from "react"

import {
  ACCOUNT_IMPORT_DELIMITER_OPTIONS,
  type AccountImportDelimiterPreset,
  APP_OPTIONS,
  accountPhone,
  type MytAccount,
  parseImportAccounts,
} from "./myt-account"

type AccountImportDialogProps = {
  readonly nextId: number
  readonly now: string
  readonly onCancel: () => void
  readonly onImported: (accounts: readonly MytAccount[]) => Promise<void> | void
}

const MAX_IMPORT_FILE_BYTES = 2_000_000
const MAX_IMPORT_ITEMS = 500
const PREVIEW_LIMIT = 5

const sampleDelimiterText = (preset: AccountImportDelimiterPreset, custom: string): string => {
  if (preset === "auto") return "----"
  if (preset === "custom") return custom.length > 0 ? custom : "----"
  if (preset === "\t") return " [Tab] "
  if (preset === " ") return " "
  return preset
}

export const AccountImportDialog = ({
  nextId,
  now,
  onCancel,
  onImported,
}: AccountImportDialogProps): ReactNode => {
  const [app, setApp] = useState("tiktok")
  const [content, setContent] = useState("")
  const [customDelimiter, setCustomDelimiter] = useState(";")
  const [delimiterPreset, setDelimiterPreset] = useState<AccountImportDelimiterPreset>("auto")
  const [fileError, setFileError] = useState("")
  const [fileName, setFileName] = useState("")
  const [importing, setImporting] = useState(false)
  const [inputMode, setInputMode] = useState<"file" | "text">("text")
  const [region, setRegion] = useState("")
  const [remark, setRemark] = useState("")
  const [tag, setTag] = useState("")
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const activeDelimiter = delimiterPreset === "custom" ? customDelimiter : delimiterPreset
  const delimiterValid = delimiterPreset !== "custom" || customDelimiter.length > 0
  const groupInvalid = tag.includes("+")

  const parsed = useMemo(
    () =>
      delimiterValid
        ? parseImportAccounts(
            {
              app,
              content,
              delimiter: activeDelimiter,
              region,
              remark,
              tag,
            },
            nextId,
            now,
          )
        : { invalidLines: [], items: [] },
    [activeDelimiter, app, content, delimiterValid, nextId, now, region, remark, tag],
  )

  const hasContent = content.trim().length > 0
  const exceedsLimit = parsed.items.length > MAX_IMPORT_ITEMS
  const canSubmit =
    hasContent &&
    delimiterValid &&
    !groupInvalid &&
    !exceedsLimit &&
    parsed.items.length > 0 &&
    parsed.invalidLines.length === 0
  const sep = sampleDelimiterText(delimiterPreset, customDelimiter)
  const placeholder = `每行一个账号，字段顺序：账号${sep}密码${sep}邮箱${sep}邮箱密码${sep}服务器ID${sep}令牌${sep}电话（后置字段可省略）`

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (file === undefined) return
    setFileError("")
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setFileError("导入文件不能超过 2 MB")
      return
    }
    try {
      const text = await file.text()
      setContent(text)
      setFileName(file.name)
    } catch {
      setFileError("读取文件失败，请确认文件为 UTF-8 文本格式")
    }
  }

  const submit = async (): Promise<void> => {
    if (!canSubmit) return
    setImporting(true)
    try {
      await onImported(parsed.items)
    } finally {
      setImporting(false)
    }
  }

  return (
    <Modal
      footer={
        <div className="dialog-footer">
          <Button onClick={onCancel}>取消</Button>
          <Button
            disabled={!canSubmit}
            loading={importing}
            onClick={() => void submit()}
            type="primary"
          >
            确认导入
          </Button>
        </div>
      }
      onCancel={onCancel}
      open
      title="导入账号"
      width={780}
    >
      <Form labelCol={{ style: { width: 110 } }} layout="horizontal" size="small">
        <Form.Item label="导入方式">
          <Radio.Group
            onChange={(event) => setInputMode(event.target.value)}
            optionType="button"
            options={[
              { label: "粘贴文本", value: "text" },
              { label: "文件导入", value: "file" },
            ]}
            value={inputMode}
          />
        </Form.Item>
        <Form.Item label="APP">
          <Select
            aria-label="导入APP"
            onChange={setApp}
            options={[...APP_OPTIONS]}
            style={{ width: 220 }}
            value={app}
            virtual={false}
          />
        </Form.Item>
        <Form.Item label="字段分隔符">
          <Space wrap>
            <Select
              aria-label="字段分隔符"
              onChange={(value: AccountImportDelimiterPreset) => setDelimiterPreset(value)}
              options={[...ACCOUNT_IMPORT_DELIMITER_OPTIONS]}
              style={{ width: 280 }}
              value={delimiterPreset}
              virtual={false}
            />
            {delimiterPreset === "custom" ? (
              <Input
                aria-label="自定义分隔符"
                maxLength={16}
                onChange={(event) => setCustomDelimiter(event.target.value)}
                placeholder="输入分隔符，例如 ; 或 ##"
                style={{ width: 200 }}
                value={customDelimiter}
              />
            ) : null}
          </Space>
        </Form.Item>
        <Form.Item label="账号分组">
          <Input
            aria-label="导入分组"
            onChange={(event) => setTag(event.target.value)}
            placeholder="可选，导入账号默认所属分组"
            value={tag}
          />
        </Form.Item>
        <Form.Item label="归属地">
          <Input
            aria-label="导入归属地"
            onChange={(event) => setRegion(event.target.value)}
            placeholder="可选，例如 US、JP"
            value={region}
          />
        </Form.Item>
        <Form.Item label="用户备注">
          <Input
            aria-label="导入备注"
            onChange={(event) => setRemark(event.target.value)}
            placeholder="可选，导入账号默认备注"
            value={remark}
          />
        </Form.Item>
        {inputMode === "file" ? (
          <Form.Item label="导入文件" required>
            <Space orientation="vertical" size="small" style={{ width: "100%" }}>
              <Space wrap>
                <input
                  accept=".txt,.csv,text/plain,text/csv"
                  aria-label="选择账号文件"
                  onChange={(event) => void handleFileChange(event)}
                  ref={fileInputRef}
                  style={{ display: "none" }}
                  type="file"
                />
                <Button
                  icon={<UploadOutlined aria-hidden />}
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择文件
                </Button>
                {fileName.length > 0 ? (
                  <>
                    <span>{fileName}</span>
                    <Button
                      onClick={() => {
                        setContent("")
                        setFileName("")
                        setFileError("")
                      }}
                      size="small"
                      type="link"
                    >
                      清除
                    </Button>
                  </>
                ) : (
                  <span className="muted">
                    支持 .txt / .csv 文本文件，每行一个账号，不超过 2 MB
                  </span>
                )}
              </Space>
              {fileError.length > 0 ? <Alert showIcon title={fileError} type="error" /> : null}
              {hasContent ? (
                <Input.TextArea
                  aria-label="账号内容"
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={placeholder}
                  rows={6}
                  value={content}
                />
              ) : null}
            </Space>
          </Form.Item>
        ) : (
          <Form.Item label="账号内容" required>
            <Input.TextArea
              aria-label="账号内容"
              onChange={(event) => setContent(event.target.value)}
              placeholder={placeholder}
              rows={8}
              value={content}
            />
            <div className="muted material-import-hint">{placeholder}</div>
          </Form.Item>
        )}
        {groupInvalid ? (
          <Alert showIcon title="分组名称不能包含 + 符号" type="error" />
        ) : !delimiterValid ? (
          <Alert showIcon title="请输入自定义分隔符" type="warning" />
        ) : hasContent && parsed.invalidLines.length > 0 ? (
          <Alert
            showIcon
            title={`第 ${parsed.invalidLines
              .slice(0, 3)
              .map((item) => item.lineNumber)
              .join(
                "、",
              )} 行格式无法解析（共 ${parsed.invalidLines.length} 行异常），请检查字段分隔符或行内容`}
            type="warning"
          />
        ) : exceedsLimit ? (
          <Alert
            showIcon
            title={`单次最多导入 ${MAX_IMPORT_ITEMS} 条账号（当前 ${parsed.items.length} 条）`}
            type="warning"
          />
        ) : hasContent && parsed.items.length > 0 ? (
          <Space orientation="vertical" size="small" style={{ width: "100%" }}>
            <Alert
              showIcon
              title={`已解析 ${parsed.items.length} 条账号，可以导入`}
              type="success"
            />
            <Table
              columns={[
                { dataIndex: "username", key: "username", title: "账号" },
                {
                  key: "password",
                  render: (_value: unknown, item: MytAccount) =>
                    item.password.length > 0 ? "已填写" : "-",
                  title: "密码",
                },
                {
                  key: "email",
                  render: (_value: unknown, item: MytAccount) =>
                    item.extra.task_param_copy.parsed_reg_resource["email"] || "-",
                  title: "邮箱",
                },
                {
                  key: "emailPassword",
                  render: (_value: unknown, item: MytAccount) =>
                    item.extra.task_param_copy.parsed_reg_resource["emailPassword"]
                      ? "已填写"
                      : "-",
                  title: "邮箱密码",
                },
                {
                  key: "msClientId",
                  render: (_value: unknown, item: MytAccount) =>
                    item.extra.task_param_copy.parsed_reg_resource["msClientId"] || "-",
                  title: "服务器ID",
                },
                {
                  key: "msToken",
                  render: (_value: unknown, item: MytAccount) =>
                    item.extra.task_param_copy.parsed_reg_resource["msToken"] ? "已填写" : "-",
                  title: "令牌",
                },
                {
                  key: "phone",
                  render: (_value: unknown, item: MytAccount) => accountPhone(item) || "-",
                  title: "电话",
                },
              ]}
              dataSource={[...parsed.items.slice(0, PREVIEW_LIMIT)]}
              pagination={false}
              rowKey="id"
              scroll={{ x: "max-content" }}
              size="small"
            />
          </Space>
        ) : null}
      </Form>
    </Modal>
  )
}
