import { UploadOutlined } from "@ant-design/icons"
import { Alert, Button, Form, Input, Modal, Radio, Select, Space, Switch } from "antd"
import { type ChangeEvent, type ReactNode, useMemo, useRef, useState } from "react"

import {
  type MytProxy,
  PROXY_IMPORT_DELIMITER_OPTIONS,
  PROXY_TYPE_OPTIONS,
  type ProxyImportDelimiterPreset,
  parseImportProxies,
} from "./myt-proxy"

type ProxyImportDialogProps = {
  readonly nextId: number
  readonly now: string
  readonly onCancel: () => void
  readonly onImported: (proxies: readonly MytProxy[]) => Promise<void> | void
}

const MAX_IMPORT_FILE_BYTES = 2_000_000

const sampleDelimiterText = (preset: ProxyImportDelimiterPreset, custom: string): string => {
  if (preset === "auto") return "|"
  if (preset === "custom") return custom.length > 0 ? custom : "|"
  if (preset === "\t") return " [Tab] "
  if (preset === " ") return " "
  return preset
}

export const ProxyImportDialog = ({
  nextId,
  now,
  onCancel,
  onImported,
}: ProxyImportDialogProps): ReactNode => {
  const [autoSeq, setAutoSeq] = useState(false)
  const [content, setContent] = useState("")
  const [customDelimiter, setCustomDelimiter] = useState(";")
  const [delimiterPreset, setDelimiterPreset] = useState<ProxyImportDelimiterPreset>("auto")
  const [expiredTime, setExpiredTime] = useState("")
  const [fileError, setFileError] = useState("")
  const [fileName, setFileName] = useState("")
  const [importing, setImporting] = useState(false)
  const [inputMode, setInputMode] = useState<"file" | "text">("text")
  const [proxyType, setProxyType] = useState<"dynamic" | "static">("static")
  const [remark, setRemark] = useState("")
  const [save, setSave] = useState(false)
  const [tag, setTag] = useState("")
  const [turbo, setTurbo] = useState(false)
  const [type, setType] = useState<"0" | "1" | "2">("2")
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const activeDelimiter = delimiterPreset === "custom" ? customDelimiter : delimiterPreset
  const delimiterValid = delimiterPreset !== "custom" || customDelimiter.length > 0

  const parsed = useMemo(
    () =>
      delimiterValid
        ? parseImportProxies(
            {
              autoSeq,
              content,
              delimiter: activeDelimiter,
              expiredTime: expiredTime.trim().length === 0 ? null : expiredTime.trim(),
              proxyType,
              remark,
              safe: false,
              save,
              tag: tag.trim(),
              tun: false,
              turbo,
              type,
            },
            nextId,
            now,
          )
        : { items: [], invalidLines: [] },
    [
      activeDelimiter,
      autoSeq,
      content,
      delimiterValid,
      expiredTime,
      nextId,
      now,
      proxyType,
      remark,
      save,
      tag,
      turbo,
      type,
    ],
  )

  const hasContent = content.trim().length > 0
  const canSubmit =
    hasContent && delimiterValid && parsed.items.length > 0 && parsed.invalidLines.length === 0
  const sep = sampleDelimiterText(delimiterPreset, customDelimiter)
  const placeholder =
    type === "0"
      ? "每行一条 vmess:// 或 vless:// 链接"
      : `每行一个代理，字段顺序：IP${sep}端口${sep}用户名${sep}密码（可选追加${sep}备注${sep}分组）`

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
      title="导入代理"
      width={720}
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
        <Form.Item label="类型">
          <Radio.Group
            onChange={(event) => setType(event.target.value)}
            optionType="button"
            options={PROXY_TYPE_OPTIONS.map((option) => ({
              label: option.label,
              value: option.value,
            }))}
            value={type}
          />
        </Form.Item>
        {type !== "0" ? (
          <Form.Item label="代理模式">
            <Radio.Group onChange={(event) => setProxyType(event.target.value)} value={proxyType}>
              <Radio value="dynamic">动态代理</Radio>
              <Radio value="static">静态代理</Radio>
            </Radio.Group>
          </Form.Item>
        ) : null}
        <Form.Item label="字段分隔符">
          <Space wrap>
            <Select
              aria-label="字段分隔符"
              onChange={(value: ProxyImportDelimiterPreset) => setDelimiterPreset(value)}
              options={[...PROXY_IMPORT_DELIMITER_OPTIONS]}
              style={{ width: 220 }}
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
        <Form.Item label="节流">
          <Switch checked={save} disabled={type === "0"} onChange={setSave} />
        </Form.Item>
        {type === "2" || type === "1" ? (
          <Form.Item label="加速节点">
            <Switch checked={turbo} onChange={setTurbo} />
          </Form.Item>
        ) : null}
        <Form.Item label="分组">
          <Input
            aria-label="导入分组"
            onChange={(event) => setTag(event.target.value)}
            placeholder="行内未指定分组时使用此默认分组"
            value={tag}
          />
        </Form.Item>
        <Form.Item label="自动生成序号">
          <Switch checked={autoSeq} onChange={setAutoSeq} />
        </Form.Item>
        <Form.Item label="有效期">
          <Input
            aria-label="导入有效期"
            onChange={(event) => setExpiredTime(event.target.value)}
            placeholder="YYYY-MM-DD HH:mm:ss"
            value={expiredTime}
          />
        </Form.Item>
        <Form.Item label="备注">
          <Input
            aria-label="导入备注"
            onChange={(event) => setRemark(event.target.value)}
            placeholder="行内未指定备注时使用此默认备注"
            value={remark}
          />
        </Form.Item>
        {inputMode === "file" ? (
          <Form.Item label="导入文件" required>
            <Space orientation="vertical" size="small" style={{ width: "100%" }}>
              <Space wrap>
                <input
                  accept=".txt,.csv,text/plain,text/csv"
                  aria-label="选择代理文件"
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
                    支持 .txt / .csv 文本文件，每行一个代理，不超过 2 MB
                  </span>
                )}
              </Space>
              {fileError.length > 0 ? <Alert showIcon title={fileError} type="error" /> : null}
              {hasContent ? (
                <Input.TextArea
                  aria-label="代理内容"
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={placeholder}
                  rows={6}
                  value={content}
                />
              ) : null}
            </Space>
          </Form.Item>
        ) : (
          <Form.Item label="代理内容" required>
            <Input.TextArea
              aria-label="代理内容"
              onChange={(event) => setContent(event.target.value)}
              placeholder={placeholder}
              rows={8}
              value={content}
            />
            <div className="muted material-import-hint">{placeholder}</div>
          </Form.Item>
        )}
        {!delimiterValid ? (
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
        ) : hasContent && parsed.items.length > 0 ? (
          <Alert showIcon title={`已解析 ${parsed.items.length} 条代理，可以导入`} type="success" />
        ) : null}
      </Form>
    </Modal>
  )
}
