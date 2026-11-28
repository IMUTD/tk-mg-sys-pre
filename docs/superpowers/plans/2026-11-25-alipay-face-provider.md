# 支付宝人脸认证（备选）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 管理员用 `IDENTITY_FACE_PROVIDER=aliyun|alipay` 二选一决定人脸核身走哪家；选 `alipay` 时电脑端显示支付宝二维码并自动查结果，手机端直接跳转。

**Architecture:** 沿用现有 `IdentityProvider.startFace/describeFace` 抽象，新增支付宝实现并在 `createIdentityProvider` 里按配置覆盖阿里云的这两个方法（证件 OCR 的 `verify` 仍是阿里云）。支付宝签名、验签、网关调用抽成 `lib/alipay-client.ts`，商城和人脸共用。前端按 `/me` 返回的 `faceProvider` 分支，无数据库迁移。

**Tech Stack:** Bun + Hono + postgres.js（API），React 19 + Ant Design 6 + TanStack Query + Vitest（Web），`qrcode`（新依赖，用户已同意）。

**Spec:** `docs/superpowers/specs/2026-11-25-alipay-face-provider-design.md`

## Global Constraints

- 无数据库迁移；不改旧迁移。`pending_face`、限频（10 秒冷却、每日 10 次）、35 分钟有效期、审计、解绑逻辑不变。
- `IDENTITY_FACE_PROVIDER` 取值 `aliyun`（默认）或 `alipay`；阿里云分支行为必须与现在完全一致。
- 选 `alipay` 时不要求 `ALIYUN_FACE_SCENE_ID`，但仍要求 `IDENTITY_HMAC_KEY` 和阿里云 `ALIBABA_CLOUD_ACCESS_KEY_*`（证件 OCR 用），并要求 `ALIPAY_APP_ID / ALIPAY_PRIVATE_KEY / ALIPAY_PUBLIC_KEY`（`ALIPAY_GATEWAY` 可选，默认 `https://openapi.alipay.com/gateway.do`）。`ALIPAY_NOTIFY_URL` 不需要。
- 姓名、证件号只在内存里传给支付宝，任何日志、错误信息、审计都不能出现；支付宝密钥只来自环境变量，错误里不带密钥内容。
- 查询结果偏保守：只有 `passed === "T"` 才算通过，其余一律 `pending`，不因拿不准判 `rejected`。
- 支付宝接口名和字段来自社区资料，未对真实服务验证：`alipay.user.certify.open.initialize`（`biz_code: "FACE"`、`identity_param`、`merchant_config.return_url`）、`alipay.user.certify.open.certify`（网关 GET 地址）、`alipay.user.certify.open.query`。
- 电脑端二维码轮询间隔 3 秒，上限 35 分钟；手机端沿用整页跳转，要求 `https:`。
- 不提交、不推送，除非用户再次明确要求（AGENTS.md）。仓库风格：Biome，两空格、100 列、双引号，禁用 `any` 和非空断言，具名导出，文件名 kebab-case，类型导入用 `import type`。
- 不动 `mall/alipay.ts` 里 `payUrl`、`query`、`verifyNotify` 的行为。

## Review Focus

1. 切换 `IDENTITY_FACE_PROVIDER` 时已有的进行中会话：旧一家的 `certify_id` 被新一家查询，必须得到 `error` 或 `pending`，不能变成 `verified`（Task 3 测试）。
2. 支付宝响应里在已签名节点后面追加伪造的同名节点：必须只认已验签的那段（Task 1 测试）。
3. `passed` 为 `"F"`、小写 `"t"`、缺失、空字符串：都不得判通过（Task 3 测试）。
4. 发起或查询失败时，抛出的错误和返回值里不含姓名、证件号、密钥（Task 3 测试）。
5. 电脑端关闭二维码弹窗或离开页面后不再继续轮询（Task 5 测试）。
6. `IDENTITY_FACE_PROVIDER=alipay` 但缺密钥或密钥解析不了：启动时报出缺哪个变量，不泄露内容（Task 2 测试）。

---

### Task 1: 共用的支付宝客户端

**Files:**
- Create: `apps/api/src/lib/alipay-client.ts`
- Create: `apps/api/src/lib/alipay-client.test.ts`
- Modify: `apps/api/src/modules/mall/alipay.ts`（仅改为从新文件导入，行为不变）

**Interfaces:**
- Produces（`lib/alipay-client.ts`）：
  - `export type AlipayCredentials = { readonly appId: string; readonly gateway: string; readonly privateKey: string; readonly publicKey: string }`
  - `export const ALIPAY_REQUEST_TIMEOUT_MS = 10_000`
  - 从 `mall/alipay.ts` 原样搬出并导出：`privateKeyOf`、`publicKeyOf`、`shanghaiTimestamp`、`signedQuery`、`decodeBody`、`textOf`
  - `export const signedGatewayUrl = (credentials: AlipayCredentials, method: string, bizContent: Readonly<Record<string, unknown>>) => string`：用与 `payUrl` 相同的公共参数（`app_id/charset/format/sign_type=RSA2/timestamp/version=1.0`）签名，返回 `${gateway}?${query}`
  - `export const callAlipay = async (credentials, method, bizContent, fetchImpl: typeof fetch = fetch) => Promise<Readonly<Record<string, unknown>> | null>`：POST 到网关，从响应原始字节里取 `"<method 把点换成下划线>_response":{...},"sign":"..."`，验签通过才解析并返回**已验签节点**；网关故障、超时、取不到、验签失败一律返回 `null`
- `AlipayConfig` 改为 `AlipayCredentials & { notifyUrl: string; returnUrl: string }`。

- [ ] **Step 1: 写失败的测试** `lib/alipay-client.test.ts`（纯单元测试，用 `generateKeyPairSync("rsa")` 生成密钥对，假 `fetch` 返回按支付宝格式签好的响应体；参考 `mall/alipay.postgres.test.ts` 里 `alipay query reply` 的做法）：
  - `"callAlipay returns the signed node"`：响应 `{"alipay_user_certify_open_query_response":{"code":"10000","passed":"T"},"sign":"…"}`，断言返回的节点 `passed === "T"`。
  - `"callAlipay ignores a forged node appended after the signed one"`：签名覆盖的节点是 `passed:"F"`，在其后追加伪造节点，断言返回的仍是 `"F"`。
  - `"callAlipay returns null on bad signature, missing node, HTTP failure and timeout"`：四种各一次，都断言 `null`。
  - `"signedGatewayUrl signs with RSA2 and carries the biz_content"`：用公钥验签 URL 参数，断言 `method` 和 `biz_content` 原样在内。
- [ ] **Step 2: 运行确认失败**：`cd apps/api && bun test src/lib/alipay-client.test.ts`，应因模块不存在而失败。
- [ ] **Step 3: 实现** `lib/alipay-client.ts`（搬出上述函数，新增 `signedGatewayUrl` / `callAlipay`；`callAlipay` 的正则按 method 动态拼，沿用 `mall/alipay.ts` `query` 里「用 latin1 原始字节验签、只解析验过签那段」的做法），并让 `mall/alipay.ts` 改为导入这些函数。
- [ ] **Step 4: 运行确认通过**：`bun test src/lib/alipay-client.test.ts src/modules/mall/alipay.postgres.test.ts`，新测试和商城里不依赖数据库的 alipay 用例全部通过（需要库的用例会被跳过）。

---

### Task 2: 配置、`faceProvider`、摘要

**Files:**
- Modify: `apps/api/src/modules/identity-verification/config.ts`、`types.ts`、`repository.ts`（`summary`）
- Test: `apps/api/src/modules/identity-verification/config.test.ts`

**Interfaces:**
- Consumes: `AlipayCredentials`、`privateKeyOf`、`publicKeyOf`（Task 1）
- Produces:
  - `export type FaceProviderName = "aliyun" | "alipay"`（在 `config.ts`）
  - `IdentityConfig` 增加 `faceProvider: FaceProviderName`、`alipay: AlipayCredentials | undefined`
  - `identityProviderAvailable(config)`：`mode !== "off"` 且有阿里云密钥和 `hmacKey`，并且 `faceProvider === "aliyun"` 时 `faceSceneId !== undefined`，`"alipay"` 时 `alipay !== undefined`
  - `IdentitySummary.faceProvider: FaceProviderName`，`summary()` 从 `config.faceProvider` 填

- [ ] **Step 1: 写失败的测试**（加到 `config.test.ts`，沿用现有写法）：
  - `"defaults face provider to aliyun"`：`parseIdentityConfig({})` 的 `faceProvider` 为 `"aliyun"`。
  - `"alipay provider does not require ALIYUN_FACE_SCENE_ID"`：给全阿里云密钥、`IDENTITY_HMAC_KEY`、`IDENTITY_FACE_PROVIDER=alipay` 和用 `generateKeyPairSync` 生成的支付宝 `ALIPAY_*`，不抛错，`config.alipay?.appId` 正确，`identityProviderAvailable(config)` 为 `true`。
  - `"alipay provider requires app id and both keys"`：缺 `ALIPAY_APP_ID` 抛错且信息含 `ALIPAY_APP_ID`；密钥解析不了抛错且信息不含密钥内容。
  - `"aliyun provider still requires ALIYUN_FACE_SCENE_ID"`：现有用例保持通过。
  - `"rejects an unknown IDENTITY_FACE_PROVIDER"`。
- [ ] **Step 2: 运行确认失败**：`cd apps/api && bun test src/modules/identity-verification/config.test.ts`。
- [ ] **Step 3: 实现**：schema 增加 `IDENTITY_FACE_PROVIDER: z.enum(["aliyun","alipay"]).default("aliyun")` 和 `ALIPAY_APP_ID / ALIPAY_PRIVATE_KEY / ALIPAY_PUBLIC_KEY / ALIPAY_GATEWAY` 的可选字符串；校验顺序在现有校验之后，`ALIYUN_FACE_SCENE_ID` 只在 `aliyun` 时必填，`alipay` 时检查三项并用 `privateKeyOf/publicKeyOf` 试解析（失败抛 `IdentityConfigurationError`，信息只写变量名）。
- [ ] **Step 4: 运行确认通过**：同上命令；再 `bun test src/modules/identity-verification` 确认没有因 `IdentitySummary` 新字段在类型上破坏的单元测试（需要库的会跳过）。

---

### Task 3: 支付宝人脸 provider

**Files:**
- Create: `apps/api/src/modules/identity-verification/alipay-face.ts`
- Test: `apps/api/src/modules/identity-verification/alipay-face.test.ts`

**Interfaces:**
- Consumes: `AlipayCredentials`、`callAlipay`、`signedGatewayUrl`（Task 1）；`FaceInitInput`、`FaceSession`、`FaceOutcome`、`IdentityProvider`（`types.ts`）
- Produces: `export const createAlipayFaceProvider = (credentials: AlipayCredentials, fetchImpl?: typeof fetch) => Required<Pick<IdentityProvider, "startFace" | "describeFace">>`
  - `startFace(input)`：`callAlipay(…"alipay.user.certify.open.initialize"…)`，`biz_content = { outer_order_no: input.outerOrderNo, biz_code: "FACE", identity_param: { identity_type: "CERT_INFO", cert_type: "IDENTITY_CARD", cert_name: input.name, cert_no: input.number }, merchant_config: { return_url: input.returnUrl } }`；结果为 `null`、`code !== "10000"` 或没有 `certify_id` 时抛 `new Error("identity_provider_unavailable")`；否则返回 `{ certifyId, certifyUrl: signedGatewayUrl(credentials, "alipay.user.certify.open.certify", { certify_id }) }`
  - `describeFace(certifyId)`：`callAlipay(…"alipay.user.certify.open.query", { certify_id })`；`null` 或 `code !== "10000"` → `{ status: "error", errorCode: "identity_provider_unavailable", requestId: null }`；`passed === "T"` → `{ status: "passed", requestId: null }`；其余 → `{ status: "pending", requestId: null }`

- [ ] **Step 1: 写失败的测试**（假 `fetch` + 真实 RSA 密钥对，写法同 Task 1）：
  - `"startFace sends initialize with the identity and returns a signed certify url"`：断言请求体里 `method=alipay.user.certify.open.initialize`，`biz_content` 含 `biz_code:"FACE"`、姓名、证件号、`return_url`；返回的 `certifyUrl` 以 `https://` 开头，`method=alipay.user.certify.open.certify`，`biz_content` 为 `{"certify_id":"…"}`，且公钥验签通过。
  - `"startFace throws a generic error without leaking identity or keys"`：网关返回 `code:"40004"`、网关超时、验签失败三种，断言抛出的 `message === "identity_provider_unavailable"`，且 `String(error)` 不含姓名、证件号、私钥片段。
  - `"describeFace passes only on passed=T"`：`"T"` → passed；`"F"`、`"t"`、缺失、`""` → pending（Review Focus 3）。
  - `"describeFace reports gateway failure as error"`：网关故障、`code != 10000`、验签失败 → `status:"error"`，且不是 `passed`/`rejected`（Review Focus 1 里“别家的 certify_id”走的就是这条或 pending）。
- [ ] **Step 2: 运行确认失败**：`cd apps/api && bun test src/modules/identity-verification/alipay-face.test.ts`。
- [ ] **Step 3: 实现** `createAlipayFaceProvider`，只做上面的映射，不写日志。
- [ ] **Step 4: 运行确认通过**：同上命令。

---

### Task 4: provider 工厂、`metaInfo` 可选、接线

**Files:**
- Modify: `apps/api/src/modules/identity-verification/provider.ts`、`types.ts`（`FaceInitInput.metaInfo`、服务 `startFace` 入参）、`face.ts`、`routes.ts`；`apps/api/src/composition.ts`
- Test: `provider.test.ts`（工厂，纯单元）、`service.postgres.test.ts`（`metaInfo` 规则，需要库）

**Interfaces:**
- Consumes: `createAlipayFaceProvider`（Task 3）、`IdentityConfig.faceProvider/alipay`（Task 2）
- Produces: `export const createIdentityProvider = (config: IdentityConfig, fetchImpl?: typeof fetch): IdentityProvider`（在 `provider.ts`）：`faceProvider === "aliyun"` 返回 `createAliyunIdentityProvider(config)`；`"alipay"` 返回 `{ ...createAliyunIdentityProvider(config), ...createAlipayFaceProvider(config.alipay, fetchImpl) }`（`alipay` 缺失时抛错）。`FaceInitInput.metaInfo` 与服务 `startFace` 入参的 `metaInfo` 改为 `readonly metaInfo?: string | undefined`。

- [ ] **Step 1: 写失败的测试**：
  - `provider.test.ts`：`"createIdentityProvider uses the aliyun face methods by default"`；`"createIdentityProvider with alipay keeps aliyun verify and routes face calls to alipay"`（假 `fetch` 收到的 `method` 是 `alipay.user.certify.open.initialize`，且 `provider.verify` 仍是函数）。
  - `service.postgres.test.ts`：`"alipay face start works without metaInfo"`（配置 `faceProvider:"alipay"`，假 provider 记录入参，断言 `metaInfo` 为 `undefined` 且会话成功）；`"aliyun face start without metaInfo is rejected with 400 invalid_request"`；`"a provided metaInfo that is not a JSON object is still rejected for both providers"`。
  - `routes.postgres.test.ts`：`POST /api/identity-verification/face` 请求体 `{}` 在 `alipay` 配置下 200，在 `aliyun` 配置下 400；`GET /me` 返回的 `faceProvider` 等于配置值（`"aliyun"` / `"alipay"`）。
- [ ] **Step 2: 运行确认失败**：工厂用 `bun test src/modules/identity-verification/provider.test.ts`；需要库的用例在 Task 6 的临时库里跑，这里先确认类型检查报出新用例引用的缺失符号。
- [ ] **Step 3: 实现**：`face.ts` 里 `startFaceVerification` 改为「传了 `metaInfo` 就必须通过现有 JSON 对象校验；没传时仅当 `config.faceProvider === "aliyun"` 抛 `IdentityError("invalid_request", 400)`」；`routes.ts` 的 zod `metaInfo` 改 `.optional()`，转发时只在有值时带上；阿里云 `startFace` 入参 `metaInfo` 直接用 `input.metaInfo`；`composition.ts` 改用 `config.identityProvider ?? createIdentityProvider(identityConfig)`（`main.ts` 已用 `parseIdentityConfig(environment)`，无需改）。
- [ ] **Step 4: 运行确认通过**：`bun test src/modules/identity-verification/provider.test.ts`；`cd apps/api && pnpm exec tsc --noEmit 2>&1 | grep -E "identity-verification|composition|alipay-client"` 无输出。

---

### Task 5: 前端：二维码与轮询

**Files:**
- Modify: `apps/web/package.json`（`qrcode`、`@types/qrcode`），`apps/web/src/features/identity-verification/api.ts`、`page.tsx`
- Create: `apps/web/src/features/identity-verification/qr-code.tsx`
- Test: `apps/web/src/features/identity-verification/page.test.tsx`

**Interfaces:**
- Produces:
  - `IdentitySummarySchema` 增加 `faceProvider: z.enum(["aliyun","alipay"]).optional()`（缺省按阿里云）
  - `identityApi.startFace(metaInfo: string | undefined, clientType?: "WEB" | "H5")`：请求体只带有值的字段
  - `export const QrCode = ({ value, size }: { readonly value: string; readonly size?: number }) => ReactNode`（`qr-code.tsx`）：用 `QRCode.toString(value, { type: "svg", margin: 1, width: size })` 生成，渲染为 `<img alt="支付宝扫码二维码">`（`data:image/svg+xml` URI）
  - `IdentityVerificationPage` 新增可选 prop `facePollMs?: number`（默认 `3_000`）

- [ ] **Step 1: 安装依赖**：`pnpm --filter @tk-mg/web add qrcode && pnpm --filter @tk-mg/web add -D @types/qrcode`，只应改 `package.json` 和 `pnpm-lock.yaml`。
- [ ] **Step 2: 写失败的测试**（`page.test.tsx`，沿用 `renderPage`/`vi.fn` 写法；`initial` 夹具不用改，因 `faceProvider` 可选），数据为 `status:"pending_face", faceProvider:"alipay"`：
  - `"alipay on desktop shows a QR modal and does not load the Aliyun SDK"`：点“开始人脸识别”后 `startFace` 被以 `(undefined, "WEB")` 调用，`navigateToFace` 未调用，出现 `alt="支付宝扫码二维码"` 的图，文档里没有 `src` 含 `alicdn` 的 script。
  - `"alipay on mobile navigates to the https certify url"`：把 `navigator.userAgent` 设为 iPhone UA，`startFace` 以 `(undefined, "H5")` 调用，`navigateToFace` 以返回的 https 地址调用，不出现弹窗。
  - `"alipay polls the result and closes the modal once verified"`：`facePollMs={20}`，`completeFace` 先返回仍是 `pending_face` 的摘要、再返回 `status:"verified"`，断言弹窗消失且 `onVerified` 被调用。
  - `"closing the QR modal stops polling"`：关闭后等待数个间隔，`completeFace` 调用次数不再增加；卸载组件后同样不再调用（Review Focus 5）。
  - 阿里云分支的现有用例保持通过。
- [ ] **Step 3: 运行确认失败**：`cd apps/web && pnpm exec vitest run src/features/identity-verification/page.test.tsx`。
- [ ] **Step 4: 实现**：`faceProvider === "alipay"` 时 `beginFace` 不调用 `loadFaceMeta`；电脑端（`detectFaceClientType() === "WEB"`）保存 `certifyUrl`（校验 `https:`）并打开 Ant Design `Modal`（标题“用支付宝扫码完成人脸识别”，含 `QrCode`、说明文字、“关闭”按钮）；弹窗打开期间每 `facePollMs` 调一次 `api.completeFace()` 再 `state.refetch()`，状态变 `verified`、弹窗被关、组件卸载或超过 35 分钟都清除定时器；阿里云说明文字保持，支付宝时说明改为“人脸核身由支付宝完成。本系统不保存人脸照片，只记录核验是否通过。”
- [ ] **Step 5: 运行确认通过**：`pnpm exec vitest run src/features/identity-verification src/features/profile`；`pnpm exec tsc --noEmit 2>&1 | grep identity-verification` 无输出。

---

### Task 6: 环境变量、文档、整体验证

**Files:**
- Modify: `infra/.env.example`、`infra/docker-compose.yml`、`infra/compose.prod.yml`、`docs/后端完善与联调说明.md`、`docs/superpowers/specs/2026-11-25-alipay-face-provider-design.md`

- [ ] **Step 1: 配置**：三个 infra 文件加 `IDENTITY_FACE_PROVIDER`（`.env.example` 写 `IDENTITY_FACE_PROVIDER=aliyun`，compose 里 `${IDENTITY_FACE_PROVIDER:-aliyun}`，写法与同文件的 `ALIYUN_FACE_SCENE_ID` 一致）。
- [ ] **Step 2: 文档**：联调说明里加配置项说明和“支付宝人脸”小节：前置条件（应用需先签约“身份认证”，未确认能否开通和费用）、选 `alipay` 时的必填变量和不再需要的 `ALIYUN_FACE_SCENE_ID`、切换时进行中的会话需重新开始、**接口参数未对真实支付宝验证，开通后需联调**。
- [ ] **Step 3: 修正设计文档**：把“`/me` 和登录会话里的 identity 都带上”改为“只在 `/me` 返回（页面读的是 `/me`）”。
- [ ] **Step 4: 建一次性测试库并跑需要数据库的用例**：
  - `docker exec tk-mg-full-local-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "create database tk_mg_test_alipay_face"'`
  - `export TEST_DATABASE_URL=$(bun --env-file=$HOME/.local/state/tk-mg-sys/full-local/.env -e 'const u=new URL(Bun.env.DATABASE_URL); u.pathname="/tk_mg_test_alipay_face"; console.log(u.toString())')`（不要打印该值）
  - `cd apps/api && bun test --timeout 120000 --max-concurrency 1 src/modules/identity-verification src/identity-gate.integration.test.ts src/modules/mall/alipay.postgres.test.ts`，期望全部通过且无跳过的 Task 4 用例。
  - 跑完 `docker exec … -c "drop database tk_mg_test_alipay_face"`。
- [ ] **Step 5: 全量检查**：
  - `pnpm exec biome check <本次改动的文件>` 无错误。
  - `cd apps/api && bun test src/lib src/modules/identity-verification src/modules/auth src/modules/members`；`cd apps/web && pnpm exec vitest run src/features/identity-verification src/features/profile src/features/auth`，全部通过（`proxies/detection.test.ts` 的 2 个失败是原有问题，不在范围内）。
  - `pnpm typecheck` 的报错只出现在原有文件（`behaviors/*`、`tasks/*`、`storage/page.tsx`、`proxies/detection.test.ts`、`box-link.ts`、`dispatch/*`、`task-chains.ts`、`box-integration.postgres.test.ts`），本次改动的文件零新增。
- [ ] **Step 6: 不提交**。把变更文件清单和上述验证结果汇报给用户，询问是否提交。
