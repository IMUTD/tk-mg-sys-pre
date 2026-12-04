export const PageKey = {
  Overview: "/overview",
  MallRecords: "/mall/records",
  MallOrders: "/mall/orders",
  MallInvoices: "/mall/invoices",
  MallRedeem: "/mall/redeem",
  Devices: "/operations/devices",
  CloudPreview: "/operations/previews",
  BoxService: "/operations/box-service",
  BoxOrders: "/operations/box-orders",
  Accounts: "/operations/accounts",
  AccountPool: "/operations/account-pool",
  OperationsRegistration: "/operations/registration",
  Tasks: "/operations/tasks",
  TaskRecords: "/operations/task-records",
  Proxies: "/operations/proxies",
  Storage: "/engineering/storage",
  Robots: "/engineering/robots",
  Behaviors: "/engineering/behaviors",
  StudioVideo: "/studio/video",
  StudioImage: "/studio/image",
  StudioText: "/studio/text",
  StudioTextPool: "/studio/text-pool",
  StudioVideoPool: "/studio/video-pool",
  StudioVideoResources: "/studio/video-resources",
  StudioShareVideo: "/studio/share-video",
  StudioBackupResources: "/studio/backup-resources",
  StudioImagePool: "/studio/image-pool",
  StudioRegistration: "/studio/registration",
  WorkLogs: "/work-logs",
  Members: "/members",
} as const

export type PageKey = (typeof PageKey)[keyof typeof PageKey]

export type PageGroup =
  | "概览"
  | "积分商场"
  | "运营中心"
  | "工程中心"
  | "制作中心"
  | "资源中心"
  | "系统"

export type PageDefinition = {
  readonly group: PageGroup
  readonly key: PageKey
  readonly label: string
}

export type PageAccess = {
  readonly canDelete: boolean
  readonly canView: boolean
  readonly key: string
}

export const PAGE_CATALOG: readonly PageDefinition[] = [
  { group: "概览", key: PageKey.Overview, label: "运营概览" },
  { group: "积分商场", key: PageKey.MallRecords, label: "积分记录" },
  { group: "积分商场", key: PageKey.MallOrders, label: "我的订单" },
  { group: "积分商场", key: PageKey.MallInvoices, label: "发票申请" },
  { group: "积分商场", key: PageKey.MallRedeem, label: "兑换中心" },
  { group: "运营中心", key: PageKey.Devices, label: "盒子管理" },
  { group: "运营中心", key: PageKey.CloudPreview, label: "云机预览" },
  { group: "运营中心", key: PageKey.BoxService, label: "盒子时长" },
  { group: "运营中心", key: PageKey.BoxOrders, label: "时长订单" },
  { group: "运营中心", key: PageKey.Accounts, label: "账号管理" },
  { group: "运营中心", key: PageKey.AccountPool, label: "账号池" },
  { group: "运营中心", key: PageKey.OperationsRegistration, label: "注册池" },
  { group: "运营中心", key: PageKey.Tasks, label: "任务列表" },
  { group: "运营中心", key: PageKey.TaskRecords, label: "任务记录" },
  { group: "运营中心", key: PageKey.Proxies, label: "代理管理" },
  { group: "运营中心", key: PageKey.StudioVideoPool, label: "视频数据" },
  { group: "工程中心", key: PageKey.Storage, label: "私有云储存" },
  { group: "工程中心", key: PageKey.Robots, label: "运营机器人" },
  { group: "工程中心", key: PageKey.Behaviors, label: "行为中心" },
  { group: "制作中心", key: PageKey.StudioVideo, label: "视频制作" },
  { group: "制作中心", key: PageKey.StudioImage, label: "图片制作" },
  { group: "制作中心", key: PageKey.StudioText, label: "文本制作" },
  { group: "资源中心", key: PageKey.StudioTextPool, label: "文本池" },
  { group: "资源中心", key: PageKey.StudioShareVideo, label: "视频池" },
  { group: "资源中心", key: PageKey.StudioImagePool, label: "图片池" },
  { group: "资源中心", key: PageKey.StudioBackupResources, label: "备份池" },
  { group: "资源中心", key: PageKey.StudioRegistration, label: "注册池" },
  { group: "系统", key: PageKey.WorkLogs, label: "工作日志" },
  { group: "系统", key: PageKey.Members, label: "成员与权限" },
]

export const ROLE_LABELS: Record<string, string> = {
  administrator: "管理员",
  operations_director: "运营部长",
  operator: "运营员",
  sales_director: "销售部长",
  salesperson: "销售员",
  engineering_director: "工程部长",
  engineer: "工程师",
}

export const MEMBER_ROLE_OPTIONS = [
  { label: "运营员", value: "operator" },
  { label: "运营部长", value: "operations_director" },
  { label: "销售员", value: "salesperson" },
  { label: "销售部长", value: "sales_director" },
  { label: "工程师", value: "engineer" },
  { label: "工程部长", value: "engineering_director" },
  { label: "管理员", value: "administrator" },
] as const

export const CONFIGURABLE_ROLE_OPTIONS = MEMBER_ROLE_OPTIONS.filter(
  (option) => option.value !== "administrator",
)

const SALES_PAGES: readonly PageKey[] = [
  PageKey.MallRecords,
  PageKey.MallOrders,
  PageKey.MallInvoices,
  PageKey.MallRedeem,
]

const OPERATIONS_CORE_PAGES: readonly PageKey[] = [
  PageKey.Devices,
  PageKey.CloudPreview,
  PageKey.BoxService,
  PageKey.BoxOrders,
  PageKey.Accounts,
  PageKey.AccountPool,
  PageKey.OperationsRegistration,
  PageKey.Tasks,
  PageKey.TaskRecords,
  PageKey.Proxies,
]

const OPERATIONS_PAGES: readonly PageKey[] = OPERATIONS_CORE_PAGES

const ENGINEERING_CORE_PAGES: readonly PageKey[] = [
  PageKey.Storage,
  PageKey.Robots,
  PageKey.Behaviors,
]

const RESOURCE_PAGES: readonly PageKey[] = [
  PageKey.StudioVideo,
  PageKey.StudioImage,
  PageKey.StudioText,
  PageKey.StudioTextPool,
  PageKey.StudioVideoPool,
  PageKey.StudioShareVideo,
  PageKey.StudioBackupResources,
  PageKey.StudioImagePool,
  PageKey.StudioRegistration,
]

/** 积分商场只给平台方和一级用户（管理员）；二级用户不能进入，也不能被勾选开通。 */
export const ADMIN_ONLY_PAGE_KEYS: readonly PageKey[] = [
  PageKey.MallRecords,
  PageKey.MallOrders,
  PageKey.MallInvoices,
  PageKey.MallRedeem,
  PageKey.WorkLogs,
]
export const NO_DELETE_PAGE_KEYS: readonly PageKey[] = [PageKey.Overview, PageKey.WorkLogs]

export const isAdminOnlyPath = (path: string): boolean =>
  ADMIN_ONLY_PAGE_KEYS.some((key) => path === key || path.startsWith(`${key}/`))

export const isDeleteLockedPath = (path: string): boolean =>
  NO_DELETE_PAGE_KEYS.some((key) => path === key || path.startsWith(`${key}/`))

export const allowPageDelete = (canDelete?: boolean): boolean => canDelete === true

const viewPagesByRole: Record<string, readonly PageKey[]> = {
  engineer: [PageKey.Overview, ...ENGINEERING_CORE_PAGES, ...RESOURCE_PAGES],
  engineering_director: [PageKey.Overview, ...ENGINEERING_CORE_PAGES, ...RESOURCE_PAGES],
  operator: [PageKey.Overview, ...OPERATIONS_CORE_PAGES, ...RESOURCE_PAGES],
  operations_director: [PageKey.Overview, ...OPERATIONS_PAGES, ...RESOURCE_PAGES],
  sales_director: [PageKey.Overview, ...SALES_PAGES, ...RESOURCE_PAGES],
  salesperson: [PageKey.Overview, ...SALES_PAGES, ...RESOURCE_PAGES],
}

const deletePagesByRole: Record<string, readonly PageKey[]> = {
  engineer: [],
  engineering_director: [...ENGINEERING_CORE_PAGES, ...RESOURCE_PAGES],
  operator: [],
  operations_director: [...OPERATIONS_PAGES, ...RESOURCE_PAGES],
  sales_director: [...SALES_PAGES, ...RESOURCE_PAGES],
  salesperson: [],
}

export const defaultPagesForRole = (role: string): readonly PageAccess[] => {
  if (role === "administrator") {
    return PAGE_CATALOG.map((page) => ({
      canDelete: !NO_DELETE_PAGE_KEYS.includes(page.key),
      canView: true,
      key: page.key,
    }))
  }
  const viewPages = viewPagesByRole[role] ?? []
  const deletePages = deletePagesByRole[role] ?? []
  return PAGE_CATALOG.map((page) => {
    if (ADMIN_ONLY_PAGE_KEYS.includes(page.key)) {
      return { canDelete: false, canView: false, key: page.key }
    }
    const canView = viewPages.includes(page.key)
    return {
      canDelete:
        canView && !NO_DELETE_PAGE_KEYS.includes(page.key) && deletePages.includes(page.key),
      canView,
      key: page.key,
    }
  })
}

const pagesForUser = (
  role: string,
  pages: readonly PageAccess[] | undefined,
): readonly PageAccess[] =>
  pages !== undefined && pages.length > 0 ? pages : defaultPagesForRole(role)

export const matchPageAccess = (
  pages: readonly PageAccess[],
  path: string,
): PageAccess | undefined =>
  pages
    .filter((page) => path === page.key || path.startsWith(`${page.key}/`))
    .reduce<PageAccess | undefined>(
      (longest, candidate) =>
        longest === undefined || candidate.key.length > longest.key.length ? candidate : longest,
      undefined,
    )

/** 平台方是部署时创建的系统管理员；受分组限制的管理员是租户，不能进入商家中心。 */
export const isPlatformUser = (scope: {
  readonly restrictGroups?: boolean | undefined
  readonly role: string
}): boolean => scope.role === "administrator" && scope.restrictGroups !== true

/** 盒子时长和时长订单只给平台方：客户方、盒子管理员和二级用户都不能进入，也不能被勾选开通。 */
export const PLATFORM_ONLY_PAGE_KEYS: readonly PageKey[] = [PageKey.BoxService, PageKey.BoxOrders]

const underPath = (path: string, key: string): boolean => path === key || path.startsWith(`${key}/`)

export const isPlatformOnlyPath = (path: string): boolean =>
  ["/merchant", "/customers", ...PLATFORM_ONLY_PAGE_KEYS].some((key) => underPath(path, key))

export const canViewScopedPage = (
  scope: {
    readonly pages?: readonly PageAccess[]
    readonly restrictGroups?: boolean | undefined
    readonly role: string
  },
  path: string,
): boolean =>
  isPlatformOnlyPath(path) ? isPlatformUser(scope) : canViewPage(scope.role, path, scope.pages)

export const canViewPage = (role: string, path: string, pages?: readonly PageAccess[]): boolean => {
  if (isAdminOnlyPath(path)) return role === "administrator"
  if (role === "administrator") return true
  return matchPageAccess(pagesForUser(role, pages), path)?.canView === true
}

export const canDeletePage = (
  role: string,
  path: string,
  pages?: readonly PageAccess[],
): boolean => {
  if (isDeleteLockedPath(path)) return false
  if (role === "administrator") return true
  return matchPageAccess(pagesForUser(role, pages), path)?.canDelete === true
}

export const firstAccessiblePath = (role: string, pages?: readonly PageAccess[]): string => {
  if (role === "administrator") return PageKey.Overview
  const accessible = pagesForUser(role, pages).find(
    (page) => page.canView && !isPlatformOnlyPath(page.key),
  )
  return accessible?.key ?? PageKey.Overview
}
