# 支付宝人脸认证（备选）设计

状态：用户已确认（方案 B）。未提交。规模：小改动（约 10 个文件，无数据库迁移），写短版设计。

## 目的

实名认证的人脸核身现在只有阿里云（金融级实人认证 ID_PRO）。再接入支付宝身份认证，作为管理员可切换的备选：

- 阿里云出问题或没开通时，可以改配置换成支付宝。
- 支付宝的人脸在支付宝 App 里完成，电脑用户展示二维码、手机扫码即可，不用再做"电脑发起、手机刷脸"的接力页。

## 已定（用户确认）

- **用法：管理员用环境变量二选一**（方案 B）。用户不能自选，不做自动降级。
- 阿里云仍是默认；证件核验（上传身份证、OCR 二要素）这一步不变，仍走阿里云。

## 目标 / 非目标

目标：
- `IDENTITY_FACE_PROVIDER=aliyun|alipay`（默认 `aliyun`）决定人脸这一步走哪家。
- 选 `alipay` 时：后端用现有 provider 抽象发起并查询支付宝认证；个人资料页在电脑端显示二维码并自动查询结果，在手机端直接跳转。
- 没有数据库迁移，`pending_face` 状态、限频、35 分钟有效期、审计、解绑都沿用。

非目标：
- 用户自选两家、阿里云失败自动改走支付宝。
- 替换证件 OCR 步骤，或让支付宝接管证件核验。
- 对真实支付宝服务做验证（见"风险"）。

反目标：把模拟或假网关的通过当成真实认证结果；在日志、审计里写姓名或证件号。

## 方案（已选 B）

- A 用户自选：两个入口都显示，需新增"本次用的是哪家"字段。灵活，但要迁移和更多界面。
- **B 环境变量二选一（选定）**：改动最小，无迁移；代价是切换要改配置并重启，用户不能自选。
- C 自动降级：用户无感，但要区分两家的失败原因，逻辑最复杂。

## 设计

后端（`apps/api`）：
- 新增 `modules/identity-verification/alipay-face.ts`：`createAlipayFaceProvider(config, fetchImpl)`，实现 `startFace` / `describeFace`。
  - `startFace`：POST `alipay.user.certify.open.initialize`（`biz_code=FACE`，`identity_param` 带姓名和证件号，`merchant_config.return_url` 沿用 `<origin>/profile?face=1`）得到 `certify_id`；再本地签名生成 `alipay.user.certify.open.certify` 的网关 GET 地址作为 `certifyUrl`。返回 `{ certifyId, certifyUrl }`。
  - `describeFace`：POST `alipay.user.certify.open.query`，验响应签名后：`passed=T` → `passed`；其余已知"未完成"→ `pending`；网关故障、超时、验签失败 → `error / identity_provider_unavailable`（状态不变）。**不会因拿不准而直接判 `rejected`。**
- 复用 `modules/mall/alipay.ts` 的签名、时间戳、验签思路：把 `signedQuery`、`shanghaiTimestamp` 等抽成可共用的内部函数。支付配置读取要求 `ALIPAY_NOTIFY_URL`，人脸不需要它，所以为人脸单独读 `ALIPAY_APP_ID / PRIVATE_KEY / PUBLIC_KEY / GATEWAY`（不改支付行为）。
- `composition.ts`：provider = 阿里云 provider（保留 `verify`），当 `IDENTITY_FACE_PROVIDER=alipay` 时用支付宝的 `startFace/describeFace` 覆盖。
- `config.ts`：新增 `IDENTITY_FACE_PROVIDER`；选 `alipay` 时不再要求 `ALIYUN_FACE_SCENE_ID`，但要求支付宝密钥；`identityProviderAvailable` 按所选 provider 判断。
- `POST /api/identity-verification/face`：`metaInfo` 改为可选；阿里云 provider 缺 `metaInfo` 时返回 400，支付宝忽略 `clientType` 和 `metaInfo`。
- `IdentitySummary` 增加 `faceProvider: "aliyun" | "alipay"`，只在 `/api/identity-verification/me` 返回（个人资料页读的就是它，登录会话不需要）。

前端（`apps/web`）：
- `faceProvider === "alipay"`：不加载阿里云 JS 组件；电脑端弹窗显示 `certifyUrl` 的二维码，提示用支付宝扫码，每 3 秒调用 `face/result`，通过后自动关闭并刷新；手机端沿用现在的整页跳转。
- `faceProvider === "aliyun"`：行为完全不变。
- 新增二维码依赖（候选 `qrcode`），需要你同意安装。

配置与文档：`.env.example`、`docker-compose.yml`、`compose.prod.yml` 加 `IDENTITY_FACE_PROVIDER`；`docs/后端完善与联调说明.md` 写明支付宝人脸的前置条件（应用需先签约"身份认证"）、切换影响和未对真实支付宝验证。

测试：假网关 + 真实 RSA 密钥对（同 `mall/alipay.postgres.test.ts` 的做法）覆盖初始化成功/失败、查询 T/未完成/验签失败/网关超时；配置校验；路由 `metaInfo` 可选；前端二维码弹窗与轮询、阿里云分支不回退。

## 约束

- 仅追加，不改旧迁移；不提交、不推送，除非你再要求。
- 姓名、证件号只在内存里解密后传给支付宝，不入日志和审计。
- 支付宝密钥只放部署环境，不进仓库。

## 风险与未知

- 读不到支付宝官方文档，接口名和参数（`biz_code=FACE`、`identity_param`、`passed` 取值）来自社区资料，**真实联调时可能要调整**。
- 你们现有的支付宝应用能否签约"身份认证"、是否限企业、费用，都未确认。
- 手机浏览器打开 `certify` 地址是否会自动唤起支付宝 App，未验证。
- 切换 provider 时，正在进行的人脸会话（`face_certify_id` 属于旧的一家）会查询失败，用户需重新开始人脸；有效期只有 35 分钟，不额外处理。

## 留给实现者

- 共用签名函数的抽取方式、文件拆分、前端二维码弹窗的具体样式和轮询上限。
- 联调时依据真实返回修正 `passed` 的语义和 `rejected` 的判定。
