import QRCode from "qrcode"
import { useEffect, useState } from "react"

/** 二维码在浏览器里本地生成为 SVG，链接不会发给任何第三方服务。 */
export const QrCode = ({
  value,
  size = 220,
}: {
  readonly value: string
  readonly size?: number
}) => {
  const [source, setSource] = useState("")
  useEffect(() => {
    let current = true
    setSource("")
    QRCode.toString(value, { margin: 1, type: "svg", width: size }).then(
      (svg) => {
        if (current) setSource(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
      },
      () => {
        if (current) setSource("")
      },
    )
    return () => {
      current = false
    }
  }, [value, size])
  if (source === "") return <div style={{ height: size, width: size }} />
  return <img alt="支付宝扫码二维码" height={size} src={source} width={size} />
}
