import { Space, Tag, Typography } from "antd"

import { daysLeft, expiryState, formatTime } from "./service-time"

export const untilText = (value: string | null): string => {
  if (value === null) return "未开通"
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? "未开通" : formatTime(time)
}

/** 盒子使用时长的到期时间；盒子时长页和盒子管理页共用。 */
export const ExpiryCell = ({
  limited,
  serviceUntil,
}: {
  readonly limited: boolean
  readonly serviceUntil: string | null
}) => {
  const state = expiryState(serviceUntil)
  const text = untilText(serviceUntil)
  return (
    <Space size={4} wrap>
      {state === "none" ? <Tag>未开通</Tag> : null}
      {state === "expired" ? <Tag color="error">{text}（已到期）</Tag> : null}
      {state === "expiring" ? (
        <>
          <Tag color="warning">{text}</Tag>
          <Typography.Text type="warning">剩 {daysLeft(serviceUntil)} 天</Typography.Text>
        </>
      ) : null}
      {state === "active" ? (
        <>
          <Tag color="success">{text}</Tag>
          <Typography.Text type="secondary">剩 {daysLeft(serviceUntil)} 天</Typography.Text>
        </>
      ) : null}
      {limited ? null : <Tag>测试期不限制</Tag>}
    </Space>
  )
}
