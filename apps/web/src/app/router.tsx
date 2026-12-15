import { type QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { Spin } from "antd"
import { type ComponentType, lazy, type ReactNode, Suspense } from "react"
import {
  BrowserRouter,
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useSearchParams,
} from "react-router-dom"

import { PageGuard, ProtectedRoute } from "../components/layout/protected-route"
import { QueryErrorBoundary } from "../components/layout/query-error-boundary"
import { AuthProvider, useAuth } from "../features/auth/auth-provider"
import { LoginPage } from "../features/auth/login-page"
import { createDevicesApi } from "../features/devices/api"
import { createMembersApi } from "../features/members/api"
import type { AuthApi, SessionUser } from "../lib/api/auth-api"
import { assertNever } from "../lib/assert-never"
import { canDeletePage, canViewPage, isPlatformUser, PageKey } from "../lib/pages"
import { AntdApp } from "./antd-app"
import { createQueryClient } from "./query-client"

export type { AuthApi } from "../lib/api/auth-api"

const lazyNamed = <Module extends Record<string, unknown>, Key extends keyof Module & string>(
  loader: () => Promise<Module>,
  exportName: Key,
) =>
  lazy(async () => ({
    default: (await loader())[exportName] as ComponentType<Record<string, never>>,
  })) as unknown as Module[Key]

const AccountPoolListPage = lazyNamed(
  () => import("../features/account-pool/list-page"),
  "AccountPoolListPage",
)
const AccountsListPage = lazyNamed(
  () => import("../features/accounts/list-page"),
  "AccountsListPage",
)
const AuditPage = lazyNamed(() => import("../features/audit/page"), "AuditPage")
const BehaviorsPage = lazyNamed(() => import("../features/behaviors/page"), "BehaviorsPage")
const BoxOrdersPage = lazyNamed(
  () => import("../features/box-service/orders-page"),
  "BoxOrdersPage",
)
const BoxServicePage = lazyNamed(() => import("../features/box-service/page"), "BoxServicePage")
const CustomerPage = lazyNamed(() => import("../features/customers/page"), "CustomerPage")
const DeviceControlPage = lazyNamed(
  () => import("../features/devices/control-page"),
  "DeviceControlPage",
)
const DeviceCreatePage = lazyNamed(
  () => import("../features/devices/create-page"),
  "DeviceCreatePage",
)
const DeviceListPage = lazyNamed(() => import("../features/devices/list-page"), "DeviceListPage")
const DevicePreviewPage = lazyNamed(
  () => import("../features/devices/preview-page"),
  "DevicePreviewPage",
)
const IdentityPlatformRoute = lazyNamed(
  () => import("../features/identity-verification/route"),
  "IdentityPlatformRoute",
)
const MallInvoicesPage = lazyNamed(
  () => import("../features/mall/invoices-page"),
  "MallInvoicesPage",
)
const MallOrdersPage = lazyNamed(() => import("../features/mall/orders-page"), "MallOrdersPage")
const MallRecordsPage = lazyNamed(() => import("../features/mall/records-page"), "MallRecordsPage")
const MallRedeemPage = lazyNamed(() => import("../features/mall/redeem-page"), "MallRedeemPage")
const MemberPage = lazyNamed(() => import("../features/members/page"), "MemberPage")
const AccountTransferPage = lazyNamed(
  () => import("../features/merchant/accounts-page"),
  "AccountTransferPage",
)
const MerchantInvoicesPage = lazyNamed(
  () => import("../features/merchant/invoices-page"),
  "MerchantInvoicesPage",
)
const MerchantOrdersPage = lazyNamed(
  () => import("../features/merchant/orders-page"),
  "MerchantOrdersPage",
)
const MerchantProductsPage = lazyNamed(
  () => import("../features/merchant/products-page"),
  "MerchantProductsPage",
)
const ProxyTransferPage = lazyNamed(
  () => import("../features/merchant/proxies-page"),
  "ProxyTransferPage",
)
const MerchantRechargePage = lazyNamed(
  () => import("../features/merchant/recharge-page"),
  "MerchantRechargePage",
)
const OverviewPage = lazyNamed(() => import("../features/overview/page"), "OverviewPage")
const ProfilePage = lazyNamed(() => import("../features/profile/page"), "ProfilePage")
const ProxiesListPage = lazyNamed(() => import("../features/proxies/list-page"), "ProxiesListPage")
const RegistrationResourceListPage = lazyNamed(
  () => import("../features/registration-resources/list-page"),
  "RegistrationResourceListPage",
)
const ResourcesListPage = lazyNamed(
  () => import("../features/resources/list-page"),
  "ResourcesListPage",
)
const RobotsPage = lazyNamed(() => import("../features/robots/page"), "RobotsPage")
const StoragePage = lazyNamed(() => import("../features/storage/page"), "StoragePage")
const StudioPage = lazyNamed(() => import("../features/studio/page"), "StudioPage")
const DispatchListPage = lazyNamed(
  () => import("../features/tasks/dispatch-page"),
  "DispatchListPage",
)
const VideoPoolPage = lazyNamed(() => import("../features/video-pool/page"), "VideoPoolPage")
const VideoResourcesPage = lazyNamed(
  () => import("../features/video-resources/page"),
  "VideoResourcesPage",
)

const RouteLoadingFallback = (): ReactNode => (
  <div style={{ display: "flex", justifyContent: "center", padding: "64px 0" }}>
    <Spin />
  </div>
)

const pageFlags = (user: SessionUser, path: string) => ({
  canDelete: canDeletePage(user.scope.role, path, user.scope.pages),
  canWrite: canViewPage(user.scope.role, path, user.scope.pages),
})

const SharedPoolRedirect = (): ReactNode => {
  const [params] = useSearchParams()
  const tab = params.get("tab")
  if (tab === "image") return <Navigate replace to="/studio/image-pool" />
  if (tab === "backup") return <Navigate replace to="/studio/backup-resources" />
  if (tab === "registration") return <Navigate replace to="/studio/registration" />
  return <Navigate replace to="/studio/share-video" />
}

const OperationsRegistrationRedirect = (): ReactNode => {
  const [params] = useSearchParams()
  const search = params.toString()
  return (
    <Navigate
      replace
      to={
        search.length === 0 ? PageKey.StudioRegistration : `${PageKey.StudioRegistration}?${search}`
      }
    />
  )
}

const RegistrationResourcesPage = (): ReactNode => {
  const { session } = useAuth()
  const { pathname } = useLocation()
  const [searchParams] = useSearchParams()
  const page =
    pathname === PageKey.OperationsRegistration
      ? PageKey.OperationsRegistration
      : PageKey.StudioRegistration
  switch (session.kind) {
    case "authenticated":
      return (
        <RegistrationResourceListPage
          canDelete={pageFlags(session.user, page).canDelete}
          canWrite={pageFlags(session.user, page).canWrite}
          groupId={deviceGroupId(session.user.scope.groupIds, searchParams.get("groupId"))}
        />
      )
    case "loading":
    case "unauthenticated":
    case "unavailable":
      return null
    default:
      return assertNever(session)
  }
}

const DevicesPage = (): ReactNode => {
  const { session } = useAuth()
  switch (session.kind) {
    case "authenticated":
      return (
        <DeviceListPage
          canDelete={pageFlags(session.user, PageKey.Devices).canDelete}
          canWrite={pageFlags(session.user, PageKey.Devices).canWrite}
          isAdministrator={session.user.scope.role === "administrator"}
        />
      )
    case "loading":
    case "unauthenticated":
    case "unavailable":
      return null
    default:
      return assertNever(session)
  }
}

const deviceGroupId = (groupIds: readonly string[], requestedGroupId: string | null): string =>
  requestedGroupId !== null && requestedGroupId.length > 0 ? requestedGroupId : (groupIds[0] ?? "")

const DeviceCreateRoute = (): ReactNode => {
  const { session } = useAuth()
  const [searchParams] = useSearchParams()
  switch (session.kind) {
    case "authenticated":
      return pageFlags(session.user, PageKey.Devices).canWrite ? (
        <DeviceCreatePage
          api={createDevicesApi()}
          groupId={deviceGroupId(session.user.scope.groupIds, searchParams.get("groupId"))}
        />
      ) : (
        <Navigate replace to="/operations/devices" />
      )
    case "loading":
    case "unauthenticated":
    case "unavailable":
      return null
    default:
      return assertNever(session)
  }
}

const StorageRoute = (): ReactNode => {
  const { session } = useAuth()
  return session.kind === "authenticated" ? (
    <StoragePage
      canDelete={pageFlags(session.user, PageKey.Storage).canDelete}
      canWrite={pageFlags(session.user, PageKey.Storage).canWrite}
    />
  ) : null
}

const RobotsRoute = (): ReactNode => {
  const { session } = useAuth()
  return session.kind === "authenticated" ? (
    <RobotsPage
      canDelete={pageFlags(session.user, PageKey.Robots).canDelete}
      canWrite={pageFlags(session.user, PageKey.Robots).canWrite}
    />
  ) : null
}

const BehaviorsRoute = (): ReactNode => {
  const { session } = useAuth()
  return session.kind === "authenticated" ? (
    <BehaviorsPage
      canDelete={pageFlags(session.user, PageKey.Behaviors).canDelete}
      canWrite={pageFlags(session.user, PageKey.Behaviors).canWrite}
    />
  ) : null
}

const ResourcesPage = (): ReactNode => {
  const { session } = useAuth()
  const [searchParams] = useSearchParams()
  return session.kind === "authenticated" ? (
    <ResourcesListPage
      canDelete={pageFlags(session.user, PageKey.StudioTextPool).canDelete}
      canWrite={pageFlags(session.user, PageKey.StudioTextPool).canWrite}
      groupId={deviceGroupId(session.user.scope.groupIds, searchParams.get("groupId"))}
    />
  ) : null
}

const useAccessibleGroups = (
  user: SessionUser | null,
): {
  readonly groupIds: readonly string[]
  readonly groupOptions: readonly { readonly label: string; readonly value: string }[]
} => {
  const isPlatform = user !== null && isPlatformUser(user.scope)
  const query = useQuery({
    enabled: isPlatform,
    queryFn: () => createMembersApi().listGroups?.() ?? Promise.resolve([]),
    queryKey: ["accessible-groups", user?.userId ?? ""],
    retry: false,
    staleTime: 60_000,
  })
  if (user === null) return { groupIds: [], groupOptions: [] }
  const fetched = query.data ?? []
  const byId = new Map<string, string>()
  for (const id of user.scope.groupIds) byId.set(id, id)
  for (const group of fetched) byId.set(group.id, group.name)
  const groupIds = [...byId.keys()]
  const groupOptions = [...byId.entries()].map(([value, label]) => ({ label, value }))
  return { groupIds, groupOptions }
}

const AccountsPage = (): ReactNode => {
  const { session } = useAuth()
  const [searchParams] = useSearchParams()
  const { groupIds, groupOptions } = useAccessibleGroups(
    session.kind === "authenticated" ? session.user : null,
  )
  return session.kind === "authenticated" ? (
    <AccountsListPage
      canDelete={pageFlags(session.user, PageKey.Accounts).canDelete}
      canWrite={pageFlags(session.user, PageKey.Accounts).canWrite}
      groupId={deviceGroupId(groupIds, searchParams.get("groupId"))}
      groupIds={groupIds}
      groupOptions={groupOptions}
    />
  ) : null
}

const AccountPoolPage = (): ReactNode => {
  const { session } = useAuth()
  const [searchParams] = useSearchParams()
  return session.kind === "authenticated" ? (
    <AccountPoolListPage
      canDelete={pageFlags(session.user, PageKey.AccountPool).canDelete}
      canWrite={pageFlags(session.user, PageKey.AccountPool).canWrite}
      groupId={deviceGroupId(session.user.scope.groupIds, searchParams.get("groupId"))}
    />
  ) : null
}

const TasksPage = (): ReactNode => {
  const { session } = useAuth()
  const [searchParams] = useSearchParams()
  return session.kind === "authenticated" ? (
    <DispatchListPage
      canDelete={pageFlags(session.user, PageKey.TaskRecords).canDelete}
      canWrite={pageFlags(session.user, PageKey.Tasks).canWrite}
      groupId={deviceGroupId(session.user.scope.groupIds, searchParams.get("groupId"))}
    />
  ) : null
}

const ProxiesPage = (): ReactNode => {
  const { session } = useAuth()
  const { groupIds, groupOptions } = useAccessibleGroups(
    session.kind === "authenticated" ? session.user : null,
  )
  return session.kind === "authenticated" ? (
    <ProxiesListPage
      groupIds={groupIds}
      groupOptions={groupOptions}
      canDelete={pageFlags(session.user, PageKey.Proxies).canDelete}
      canWrite={pageFlags(session.user, PageKey.Proxies).canWrite}
    />
  ) : null
}

const VideoPoolRoute = (): ReactNode => {
  const { session } = useAuth()
  return session.kind === "authenticated" ? (
    <VideoPoolPage canDelete={pageFlags(session.user, PageKey.StudioVideoPool).canDelete} />
  ) : null
}

const VideoResourcesRoute = ({
  page,
  view,
}: {
  readonly page: PageKey
  readonly view: "backup" | "image" | "video"
}): ReactNode => {
  const { session } = useAuth()
  return session.kind === "authenticated" ? (
    <VideoResourcesPage
      canDelete={pageFlags(session.user, page).canDelete}
      key={view}
      view={view}
    />
  ) : null
}

const ProtectedLayout = (): ReactNode => (
  <QueryErrorBoundary>
    <ProtectedRoute />
  </QueryErrorBoundary>
)

const guarded = (page: string, element: ReactNode): ReactNode => (
  <PageGuard page={page}>{element}</PageGuard>
)

const AuthenticatedRoutes = (): ReactNode => (
  <Suspense fallback={<RouteLoadingFallback />}>
    <Routes>
      <Route element={<ProtectedLayout />}>
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/identity-verification" element={<Navigate replace to="/profile" />} />
        <Route path="/identity-verifications" element={<IdentityPlatformRoute />} />
        <Route index element={<Navigate replace to="/overview" />} />
        <Route path="/overview" element={guarded(PageKey.Overview, <OverviewPage />)} />
        <Route path="/mall" element={<Navigate replace to="/mall/records" />} />
        <Route path="/mall/records" element={guarded(PageKey.MallRecords, <MallRecordsPage />)} />
        <Route path="/mall/orders" element={guarded(PageKey.MallOrders, <MallOrdersPage />)} />
        <Route
          path="/mall/invoices"
          element={guarded(PageKey.MallInvoices, <MallInvoicesPage />)}
        />
        <Route path="/mall/redeem" element={guarded(PageKey.MallRedeem, <MallRedeemPage />)} />
        <Route path="/merchant" element={<Navigate replace to="/merchant/recharges" />} />
        <Route
          path="/merchant/products"
          element={guarded("/merchant/products", <MerchantProductsPage />)}
        />
        <Route
          path="/merchant/recharges"
          element={guarded("/merchant/recharges", <MerchantRechargePage />)}
        />
        <Route
          path="/merchant/accounts"
          element={guarded("/merchant/accounts", <AccountTransferPage />)}
        />
        <Route
          path="/merchant/proxies"
          element={guarded("/merchant/proxies", <ProxyTransferPage />)}
        />
        <Route
          path="/merchant/orders"
          element={guarded("/merchant/orders", <MerchantOrdersPage />)}
        />
        <Route
          path="/merchant/invoices"
          element={guarded("/merchant/invoices", <MerchantInvoicesPage />)}
        />
        <Route path="/customer-center" element={<Navigate replace to="/customers" />} />
        <Route path="/customers" element={guarded("/customers", <CustomerPage />)} />
        <Route path="/studio" element={<Navigate replace to="/studio/video" />} />
        <Route
          path="/studio/video"
          element={guarded(PageKey.StudioVideo, <StudioPage kind="video" />)}
        />
        <Route
          path="/studio/image"
          element={guarded(PageKey.StudioImage, <StudioPage kind="image" />)}
        />
        <Route
          path="/studio/text"
          element={guarded(PageKey.StudioText, <StudioPage kind="text" />)}
        />
        <Route
          path="/studio/text-pool"
          element={guarded(PageKey.StudioTextPool, <ResourcesPage />)}
        />
        <Route
          path="/studio/video-pool"
          element={guarded(PageKey.StudioVideoPool, <VideoPoolRoute />)}
        />
        <Route path="/studio/video-resources" element={<SharedPoolRedirect />} />
        <Route
          path="/studio/share-video"
          element={guarded(
            PageKey.StudioShareVideo,
            <VideoResourcesRoute page={PageKey.StudioShareVideo} view="video" />,
          )}
        />
        <Route
          path="/studio/backup-resources"
          element={guarded(
            PageKey.StudioBackupResources,
            <VideoResourcesRoute page={PageKey.StudioBackupResources} view="backup" />,
          )}
        />
        <Route
          path="/studio/image-pool"
          element={guarded(
            PageKey.StudioImagePool,
            <VideoResourcesRoute page={PageKey.StudioImagePool} view="image" />,
          )}
        />
        <Route
          path="/studio/registration"
          element={guarded(PageKey.StudioRegistration, <RegistrationResourcesPage />)}
        />
        <Route
          path="/registration-resources"
          element={<Navigate replace to="/studio/registration" />}
        />
        <Route path="/operations/resources" element={<Navigate replace to="/studio/text-pool" />} />
        <Route path="/operations/devices" element={guarded(PageKey.Devices, <DevicesPage />)} />
        <Route
          path="/operations/previews"
          element={guarded(PageKey.CloudPreview, <DevicePreviewPage />)}
        />
        <Route
          path="/operations/box-service"
          element={guarded(PageKey.BoxService, <BoxServicePage />)}
        />
        <Route
          path="/operations/box-orders"
          element={guarded(PageKey.BoxOrders, <BoxOrdersPage />)}
        />
        <Route
          path="/operations/devices/:deviceId/control"
          element={guarded(PageKey.Devices, <DeviceControlPage />)}
        />
        <Route
          path="/operations/devices/new"
          element={guarded(PageKey.Devices, <DeviceCreateRoute />)}
        />
        <Route path="/engineering" element={<Navigate replace to="/engineering/storage" />} />
        <Route path="/engineering/storage" element={guarded(PageKey.Storage, <StorageRoute />)} />
        <Route path="/engineering/robots" element={guarded(PageKey.Robots, <RobotsRoute />)} />
        <Route
          path="/engineering/behaviors"
          element={guarded(PageKey.Behaviors, <BehaviorsRoute />)}
        />
        <Route
          path="/operations/storage"
          element={<Navigate replace to="/engineering/storage" />}
        />
        <Route path="/operations/accounts" element={guarded(PageKey.Accounts, <AccountsPage />)} />
        <Route
          path="/operations/account-pool"
          element={guarded(PageKey.AccountPool, <AccountPoolPage />)}
        />
        <Route path="/operations/registration" element={<OperationsRegistrationRedirect />} />
        <Route path="/operations/tasks" element={guarded(PageKey.Tasks, <TasksPage />)} />
        <Route
          path="/operations/task-records"
          element={<Navigate replace to="/operations/tasks" />}
        />
        <Route path="/operations/proxies" element={guarded(PageKey.Proxies, <ProxiesPage />)} />
        <Route
          path="/operations/configuration/audit"
          element={<Navigate replace to="/work-logs" />}
        />
        <Route path="/work-logs" element={guarded(PageKey.WorkLogs, <AuditPage />)} />
        <Route path="/members" element={guarded(PageKey.Members, <MemberPage />)} />
        <Route path="/operations/work-logs" element={<Navigate replace to="/work-logs" />} />
        <Route path="/operations/members" element={<Navigate replace to="/members" />} />
      </Route>
      <Route path="/login" element={<LoginPage />} />
      <Route path="*" element={<Navigate replace to="/overview" />} />
    </Routes>
  </Suspense>
)

type RouterContentProps = { readonly api: AuthApi }

const RouterContent = ({ api }: RouterContentProps): ReactNode => (
  <AuthProvider api={api}>
    <AuthenticatedRoutes />
  </AuthProvider>
)

type WebAppProps = {
  readonly api: AuthApi
  readonly initialPath?: string
  readonly queryClient?: QueryClient
}

export const WebApp = ({ api, initialPath, queryClient }: WebAppProps): ReactNode => {
  const query = queryClient ?? createQueryClient()
  const content = <RouterContent api={api} />

  return (
    <AntdApp>
      <QueryClientProvider client={query}>
        {initialPath === undefined ? (
          <BrowserRouter>{content}</BrowserRouter>
        ) : (
          <MemoryRouter initialEntries={[initialPath]}>{content}</MemoryRouter>
        )}
      </QueryClientProvider>
    </AntdApp>
  )
}
