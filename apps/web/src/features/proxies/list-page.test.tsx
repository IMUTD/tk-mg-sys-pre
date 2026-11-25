import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AntdApp } from "../../app/antd-app"
import { mockLabelCatalog } from "../labels/catalog.test-fixtures"
import type { ProxiesApi } from "./api"
import { ProxiesListPage } from "./list-page"
import type { MytProxy, ProxyCheckResult } from "./myt-proxy"
import { createTestProxies } from "./myt-proxy.test-fixtures"

const groupId = "11111111-1111-4111-8111-111111111111"
const proxyApi = (): ProxiesApi => {
  let rows = createTestProxies().map((row) => ({
    ...row,
    groupId,
    uuid: `aaaaaaaa-aaaa-4aaa-8aaa-${String(row.id).padStart(12, "0")}`,
  }))
  const persist = (record: MytProxy): MytProxy => {
    const id = record.id === 0 ? Math.max(...rows.map((row) => row.id)) + 1 : record.id
    const saved = {
      ...record,
      id,
      groupId,
      uuid: record.uuid ?? `aaaaaaaa-aaaa-4aaa-8aaa-${String(id).padStart(12, "0")}`,
    }
    rows = [...rows.filter((row) => row.id !== id), saved]
    return saved
  }
  return {
    list: async () => rows,
    credentials: async (row) => row,
    save: async (row) => persist(row),
    delete: async (records) => {
      rows = rows.filter((row) => !records.some((record) => record.id === row.id))
    },
    detect: async (record) => {
      const result: ProxyCheckResult = {
        detection_type: "ip_lookup",
        connectivity_checked: false,
        target_ip: record.ip,
        channel: "cn",
        check_time: Date.now(),
        failures: 0,
        successes: 1,
        include_response: true,
        message: "ip_information_found",
        mode: "detailed",
        ok: true,
        status: 200,
        results: [],
        use_turbo: false,
      }
      persist({ ...record, result: JSON.stringify(result) })
      return result
    },
  }
}

beforeEach(mockLabelCatalog)
afterEach(() => vi.restoreAllMocks())

const renderPage = (canWrite = true, canDelete = false): void => {
  render(
    <AntdApp>
      <ProxiesListPage
        canDelete={canDelete}
        canWrite={canWrite}
        groupIds={[groupId]}
        api={proxyApi()}
      />
    </AntdApp>,
  )
}

describe("ProxiesListPage", () => {
  it("renders 云大师代理管理 filters, columns and seed proxies", async () => {
    renderPage()

    expect(await screen.findByText("华东代理")).toBeVisible()
    expect(screen.getByLabelText("搜索")).toBeVisible()
    expect(screen.getByLabelText("分组")).toBeVisible()
    expect(screen.getByLabelText("类型")).toBeVisible()
    expect(screen.getByLabelText("节流")).toBeVisible()
    expect(screen.getByLabelText("加速节点")).toBeVisible()
    expect(screen.queryByRole("columnheader", { name: "模式" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "搜索" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "新增" })).toBeVisible()
    expect(screen.getByRole("button", { name: "导入" })).toBeVisible()
    expect(screen.getByRole("button", { name: "购买代理" })).toBeVisible()
    expect(screen.getByRole("button", { name: "常见问题" })).toBeVisible()
    expect(screen.getByRole("columnheader", { name: "IP端口" })).toBeVisible()
    expect(screen.getByRole("columnheader", { name: "检测结果" })).toBeVisible()
    expect(screen.getByRole("columnheader", { name: "地区" })).toBeVisible()
    expect(screen.getByLabelText("地区")).toBeVisible()
    expect(screen.getByRole("button", { name: "一键检测" })).toBeVisible()
    expect(screen.getByRole("columnheader", { name: "绑定数量" })).toBeVisible()
    expect(screen.getByText("10.0.0.5:8080")).toBeVisible()
    expect(screen.getByText("备用线路")).toBeVisible()
    expect(screen.getByText("剩余动态流量：0 GB")).toBeVisible()
    expect(screen.queryByText("proxy-east-secret")).not.toBeInTheDocument()
    expect(screen.queryByText("proxy-backup-secret")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "新建代理" })).not.toBeInTheDocument()
  })

  it("keeps FAQ and purchase for read-only operators", async () => {
    renderPage(false)
    await screen.findByText("华东代理")

    expect(screen.getByRole("button", { name: "常见问题" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "购买代理" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "新增" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "修改" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "导入" })).not.toBeInTheDocument()
  })

  it("imports SOCKS lines via pasted text and custom delimiter without rendering passwords", async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText("华东代理")

    await user.click(screen.getByRole("button", { name: "导入" }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText("代理内容"), "10.0.0.9|9090|imp-user|imp-pass")
    expect(await within(dialog).findByText("已解析 1 条代理，可以导入")).toBeVisible()
    await user.click(within(dialog).getByRole("button", { name: "确认导入" }))

    expect(await screen.findByText("导入成功！共导入 1 条代理")).toBeVisible()
    expect(screen.getByText("10.0.0.9:9090")).toBeVisible()
    expect(screen.queryByText("imp-pass")).not.toBeInTheDocument()
  })

  it("imports proxies from an uploaded text file using a custom delimiter", async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText("华东代理")

    await user.click(screen.getByRole("button", { name: "导入" }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByText("文件导入", { exact: true }))
    await user.click(within(dialog).getByLabelText("字段分隔符"))
    await user.click(await screen.findByText("自定义", { exact: true }))
    const customInput = within(dialog).getByLabelText("自定义分隔符")
    await user.clear(customInput)
    await user.type(customInput, ";")
    const file = new File(
      ["198.51.100.8;8081;file-user;file-pass\n198.51.100.9;8082;file-user2;file-pass2"],
      "proxies.txt",
      { type: "text/plain" },
    )
    await user.upload(within(dialog).getByLabelText("选择代理文件"), file)
    expect(await within(dialog).findByText("proxies.txt")).toBeVisible()
    expect(await within(dialog).findByText("已解析 2 条代理，可以导入")).toBeVisible()
    await user.click(within(dialog).getByRole("button", { name: "确认导入" }))

    expect(await screen.findByText("导入成功！共导入 2 条代理")).toBeVisible()
    expect(screen.getByText("198.51.100.8:8081")).toBeVisible()
    expect(screen.getByText("198.51.100.9:8082")).toBeVisible()
    expect(screen.queryByText("file-pass")).not.toBeInTheDocument()
  })

  it("edits the selected proxy remark", async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText("备用线路")

    await user.click(screen.getByLabelText("选择 备用线路"))
    await user.click(screen.getByRole("button", { name: "修改" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("修改代理")).toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText("备注"))
    await user.type(within(dialog).getByLabelText("备注"), "备用线路-改")
    await user.click(within(dialog).getByRole("button", { name: "确认" }))

    expect(await screen.findByText("修改成功")).toBeVisible()
    expect(await screen.findByText("备用线路-改")).toBeVisible()
  })

  it("creates, searches, and deletes a proxy", async () => {
    const user = userEvent.setup()
    renderPage(true, true)
    await screen.findByText("华东代理")

    await user.click(screen.getByRole("button", { name: "新增" }))
    const createDialog = await screen.findByRole("dialog")
    await user.type(within(createDialog).getByLabelText("IP"), "203.0.113.55")
    await user.type(within(createDialog).getByLabelText("端口"), "1088")
    await user.type(within(createDialog).getByLabelText("账号"), "crud-user")
    await user.type(within(createDialog).getByLabelText("密码"), "crud-secret")
    await user.click(within(createDialog).getByRole("button", { name: "确认" }))

    expect(await screen.findByText("新增成功")).toBeVisible()
    expect(await screen.findByText("203.0.113.55:1088")).toBeVisible()
    expect(screen.queryByText("crud-secret")).not.toBeInTheDocument()

    await user.type(screen.getByLabelText("搜索"), "203.0.113.55")
    expect(screen.getByText("203.0.113.55:1088")).toBeVisible()
    expect(screen.queryByText("华东代理")).not.toBeInTheDocument()

    await user.click(screen.getByLabelText("选择 203.0.113.55:1088"))
    const toolbar = document.querySelector(".resource-crud-toolbar")
    if (!(toolbar instanceof HTMLElement)) throw new Error("missing toolbar")
    await user.click(within(toolbar).getByRole("button", { name: "删除" }))
    const deleteDialog = await screen.findByRole("dialog")
    await user.click(within(deleteDialog).getByRole("button", { name: "确定" }))

    expect(await screen.findByText("删除成功")).toBeVisible()
    expect(screen.queryByText("203.0.113.55:1088")).not.toBeInTheDocument()
  })

  it("opens FAQ and locally detects a seed proxy", async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText("华东代理")

    await user.click(screen.getByRole("button", { name: "常见问题" }))
    expect(await screen.findByText("如何导入代理？")).toBeInTheDocument()
    const faq = await screen.findByRole("dialog")
    const closeButtons = within(faq).getAllByRole("button", { name: "关闭" })
    const closeButton = closeButtons.at(-1)
    if (closeButton === undefined) throw new Error("missing FAQ close button")
    await user.click(closeButton)

    const rows = screen.getAllByRole("row")
    const backupRow = rows.find((row) => row.textContent?.includes("备用线路"))
    if (backupRow === undefined) throw new Error("missing backup row")
    await user.click(within(backupRow).getByRole("button", { name: "检测" }))
    expect(screen.queryByText("检测选项")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "查看" })).not.toBeInTheDocument()
  })
}, 30_000)
