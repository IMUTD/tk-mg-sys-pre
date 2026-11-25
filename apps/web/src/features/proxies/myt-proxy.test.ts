import { describe, expect, it } from "vitest"
import {
  applyCheckResult,
  batchUpdateByTags,
  detectedRegionCode,
  emptyProxy,
  emptyProxyQuery,
  expirePresetOptions,
  filterProxies,
  genCurlCmd,
  importProxies,
  parseImportProxies,
  proxiesToCsv,
  proxyDetectedRegion,
  proxyTypeLabel,
  UNDETECTED_REGION,
} from "./myt-proxy"
import { createTestProxies } from "./myt-proxy.test-fixtures"

describe("myt-proxy", () => {
  it("filters seed proxies by 云大师 query fields", () => {
    const proxies = createTestProxies()
    const byTag = filterProxies(proxies, { ...emptyProxyQuery(), tag: "亮2" })
    const favorite = filterProxies(proxies, { ...emptyProxyQuery(), favorite: true })
    const noTag = filterProxies(proxies, { ...emptyProxyQuery(), noTag: true })
    const socks = filterProxies(proxies, { ...emptyProxyQuery(), type: "2" })
    const china = filterProxies(proxies, { ...emptyProxyQuery(), region: "CN" })
    const undetected = filterProxies(proxies, {
      ...emptyProxyQuery(),
      region: UNDETECTED_REGION,
    })
    const search = filterProxies(proxies, { ...emptyProxyQuery(), search: "华东" })
    const cutoff = expirePresetOptions(new Date())[0]
    if (cutoff === undefined) throw new Error("missing expire preset")
    const expiring = filterProxies(proxies, { ...emptyProxyQuery(), expiredTime: cutoff.value })

    expect(byTag.map((item) => item.id).sort()).toEqual([101, 106])
    expect(favorite.map((item) => item.id)).toEqual([106])
    expect(noTag.map((item) => item.remark)).toEqual(["临时线路"])
    expect(socks.every((item) => item.type === "2")).toBe(true)
    expect(china.map((item) => item.id)).toEqual([101])
    const firstProxy = proxies[0]
    if (firstProxy === undefined) throw new Error("missing first seed proxy")
    expect(proxyDetectedRegion(firstProxy)).toBe("CN")
    expect(undetected.map((item) => item.id).sort()).toEqual([102, 103, 104, 105, 106])
    expect(search.map((item) => item.remark)).toEqual(["华东代理"])
    expect(expiring.map((item) => item.remark)).toEqual(["临时线路"])
  })

  it("requires every selected remark and keeps blank remarks on 未备注", () => {
    const now = "2026-10-15 12:00:00"
    const named = (id: number, remark: string) => ({ ...emptyProxy(id, now), remark })
    const proxies = [named(1, "华东"), named(2, `华东${"\u001e"}备用`), named(3, "")]
    expect(
      filterProxies(proxies, { ...emptyProxyQuery(), remarks: ["华东", "备用"] }).map(
        (item) => item.id,
      ),
    ).toEqual([2])
    expect(
      filterProxies(proxies, { ...emptyProxyQuery(), unremarked: true }).map((item) => item.id),
    ).toEqual([3])
  })

  it("imports SOCKS lines and V2 links without exposing secrets in CSV", () => {
    const socks = importProxies(
      {
        autoSeq: true,
        content: "10.0.0.9|9090|imp-user|imp-pass",
        expiredTime: null,
        proxyType: "static",
        remark: "导入",
        safe: false,
        save: false,
        tag: "导入组",
        tun: false,
        turbo: false,
        type: "2",
      },
      201,
      "2026-09-17 12:00:00",
    )
    const v2 = importProxies(
      {
        autoSeq: false,
        content: "vless://demo-uuid@203.0.113.30:443#demo",
        expiredTime: null,
        proxyType: "static",
        remark: "V2",
        safe: false,
        save: false,
        tag: "加速",
        tun: false,
        turbo: false,
        type: "0",
      },
      301,
      "2026-09-17 12:00:00",
    )
    const csv = proxiesToCsv(createTestProxies())

    expect(socks[0]).toMatchObject({
      id: 201,
      ip: "10.0.0.9",
      password: "imp-pass",
      port: "9090",
      tag: "导入组-1",
      username: "imp-user",
    })
    expect(v2[0]).toMatchObject({
      extra: "vless://demo-uuid@203.0.113.30:443#demo",
      id: 301,
      ip: "203.0.113.30",
      port: "443",
      type: "0",
    })
    expect(csv).toContain("已配置")
    expect(csv).toContain("华东代理")
    expect(csv).not.toContain("proxy-east-secret")
    expect(csv).not.toContain("imp-pass")
    expect(proxyTypeLabel("2")).toBe("SOCKS5")
    expect(
      detectedRegionCode({
        channel: "cn",
        check_time: 1,
        failures: 0,
        include_response: true,
        message: "proxy_online",
        mode: "detailed",
        ok: true,
        results: [
          {
            delay: 1,
            ok: true,
            response_body: { country: "jp", ip: "1.1.1.1" },
            status: 200,
            url: "ip",
          },
        ],
        status: 200,
        successes: 1,
        use_turbo: false,
      }),
    ).toBe("JP")
  })

  it("simulates local detect results and batch tag updates", () => {
    const now = "2026-09-17 12:00:00"
    const checked = applyCheckResult(
      createTestProxies(),
      [102, 105],
      { channel: "us", mode: "detailed", useTurbo: false },
      now,
    )
    const updated = batchUpdateByTags(
      checked.proxies,
      [102],
      { expiredTime: "2026-12-01 00:00:00", safe: "on", save: "keep", tun: "on" },
      now,
    )
    const proxy102 = updated.find((item) => item.id === 102)

    expect(checked.succeeded).toBe(2)
    expect(checked.failed).toBe(0)
    expect(proxy102?.tun).toBe(true)
    expect(proxy102?.safe).toBe(true)
    expect(proxy102?.save).toBe(false)
    expect(proxy102?.expiredTime).toBe("2026-12-01 00:00:00")
    expect(proxy102?.result).toContain("10.0.1.8")
    expect(
      genCurlCmd({ ip: "10.0.0.5", password: "x", port: "8080", type: "2", username: "u" }),
    ).toBe("curl -x socks5://u:x@10.0.0.5:8080 https://ipinfo.io")
  })

  it("parses multiple delimiters, custom delimiters, IPv6, and reports invalid lines", () => {
    const base = {
      autoSeq: false,
      expiredTime: null,
      proxyType: "static" as const,
      remark: "默认备注",
      safe: false,
      save: false,
      tag: "默认组",
      tun: false,
      turbo: false,
      type: "2" as const,
    }
    const autoParsed = parseImportProxies(
      {
        ...base,
        content: [
          "\uFEFF203.0.113.10,8080,u1,p1,行内备注,行内分组",
          "203.0.113.11\t9090\tu2\tp2",
          "203.0.113.12----1080----u3----p3",
          "[2001:db8::1]:1080:u4:p4",
          "not-a-valid-line",
        ].join("\n"),
        delimiter: "auto",
      },
      1,
      "2026-11-22 20:00:00",
    )
    expect(autoParsed.items).toHaveLength(4)
    expect(autoParsed.items[0]).toMatchObject({
      ip: "203.0.113.10",
      port: "8080",
      username: "u1",
      password: "p1",
      remark: "行内备注",
      tag: "行内分组",
    })
    expect(autoParsed.items[1]).toMatchObject({
      ip: "203.0.113.11",
      port: "9090",
      username: "u2",
      password: "p2",
      remark: "默认备注",
      tag: "默认组",
    })
    expect(autoParsed.items[2]).toMatchObject({
      ip: "203.0.113.12",
      port: "1080",
      username: "u3",
      password: "p3",
    })
    expect(autoParsed.items[3]).toMatchObject({
      ip: "2001:db8::1",
      port: "1080",
      username: "u4",
      password: "p4",
    })
    expect(autoParsed.invalidLines).toEqual([{ lineNumber: 5, raw: "not-a-valid-line" }])

    const customParsed = parseImportProxies(
      {
        ...base,
        content: "198.51.100.1;8888;alice;secret\n198.51.100.2;8889",
        delimiter: ";",
      },
      10,
      "2026-11-22 20:00:00",
    )
    expect(customParsed.invalidLines).toEqual([])
    expect(customParsed.items).toHaveLength(2)
    expect(customParsed.items[0]).toMatchObject({
      ip: "198.51.100.1",
      port: "8888",
      username: "alice",
      password: "secret",
    })
    expect(customParsed.items[1]).toMatchObject({
      ip: "198.51.100.2",
      port: "8889",
      username: "",
      password: "",
    })
  })
})
