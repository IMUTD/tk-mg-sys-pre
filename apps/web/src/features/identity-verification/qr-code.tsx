import { QRCode } from "antd"

/** 二维码在浏览器里本地生成为 SVG，链接不会发给任何第三方服务。 */
export const QrCode = ({
  value,
  size = 220,
}: {
  readonly value: string
  readonly size?: number
}) => {
  if (value === "") return <div style={{ height: size, width: size }} />
  return (
    <div aria-label="支付宝扫码二维码" role="img">
      <QRCode bordered={false} size={size} type="svg" value={value} />
    </div>
  )
}
