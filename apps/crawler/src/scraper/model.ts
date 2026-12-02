import { z } from "zod"

export const Username = z
  .string()
  .regex(/^[A-Za-z0-9._]{1,24}$/)
  .brand("Username")
export type Username = z.infer<typeof Username>
const Count = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative().refine(Number.isSafeInteger))
const Stats = z.object({ followingCount: Count, followerCount: Count, videoCount: Count })
const User = z.object({
  uniqueId: Username,
  secUid: z.string().min(1),
  privateAccount: z.boolean().optional(),
})
const UserInfo = z.object({
  user: User,
  stats: z.unknown().optional(),
  statsV2: z.unknown().optional(),
  itemList: z.array(z.unknown()).optional(),
})
const ObjectValue = z.record(z.string(), z.unknown())
export const Profile = z
  .object({
    username: Username,
    secUid: z.string(),
    following: Count,
    followers: Count,
    videoCount: Count,
    private: z.boolean(),
  })
  .readonly()
export type Profile = z.infer<typeof Profile>
export const Video = z
  .object({
    username: Username,
    id: z.string().regex(/^\d+$/).brand("VideoId"),
    views: Count,
    title: z.string(),
    publishedAt: z.string().nullable(),
    collectedAt: z.string(),
  })
  .readonly()
export type Video = z.infer<typeof Video>
export const Result = z
  .object({
    username: Username,
    profile: Profile.nullable(),
    videos: z.array(Video).readonly(),
    status: z.enum(["complete", "partial", "private", "not_found", "banned", "blocked", "error"]),
    note: z.string(),
    collectedAt: z.string(),
  })
  .readonly()
export type Result = z.infer<typeof Result>
const RawVideo = z.object({
  id: z.string().regex(/^\d+$/),
  desc: z.string().optional(),
  createTime: Count.optional(),
  author: z.union([z.string(), z.object({ uniqueId: z.string() })]),
  stats: z.unknown().optional(),
  statsV2: z.unknown().optional(),
})
const Plays = z.object({ playCount: Count })
const More = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .transform((v) => v === true || v === 1)
export const PostPage = z
  .object({ itemList: z.array(z.unknown()), hasMore: More, statusCode: z.number().optional() })
  .readonly()

// A visitor cannot tell a ban from a deleted or renamed account: TikTok shows the same page.
const BANNED =
  "TikTok 显示找不到该账号（状态码 10221，TikTok 内部定义为封禁）；账号注销或改了用户名也会这样显示。"

export class DataError extends Error {
  override readonly name = "DataError"
  constructor(
    message: string,
    readonly status: Result["status"] = "error",
  ) {
    super(message)
  }
}

export function parseProfile(input: unknown, username: Username): Profile {
  const info = UserInfo.safeParse(input)
  if (!info.success) throw new DataError("页面未返回可用的账号资料。", "blocked")
  if (info.data.user.uniqueId.toLowerCase() !== username.toLowerCase())
    throw new DataError("返回账号与请求账号不一致。")
  const statsV2 = Stats.safeParse(info.data.statsV2)
  const stats = statsV2.success ? statsV2 : Stats.safeParse(info.data.stats)
  if (!stats.success) throw new DataError("关注、粉丝或视频数量缺失，不将缺失值当作零。", "partial")
  return Profile.parse({
    username,
    secUid: info.data.user.secUid,
    following: stats.data.followingCount,
    followers: stats.data.followerCount,
    videoCount: stats.data.videoCount,
    private: info.data.user.privateAccount === true,
  })
}

export function parseVideo(
  input: unknown,
  username: Username,
  collectedAt: string,
): Video | undefined {
  const item = RawVideo.safeParse(input)
  if (!item.success) return undefined
  const author = typeof item.data.author === "string" ? item.data.author : item.data.author.uniqueId
  if (author.toLowerCase() !== username.toLowerCase()) return undefined
  const statsV2 = Plays.safeParse(item.data.statsV2)
  const stats = statsV2.success ? statsV2 : Plays.safeParse(item.data.stats)
  if (!stats.success) return undefined
  const timestamp =
    item.data.createTime === undefined ? null : new Date(item.data.createTime * 1000)
  if (timestamp !== null && Number.isNaN(timestamp.getTime())) return undefined
  return Video.parse({
    username,
    id: item.data.id,
    views: stats.data.playCount,
    title: item.data.desc ?? "",
    publishedAt: timestamp?.toISOString() ?? null,
    collectedAt,
  })
}

export function readHydration(
  text: string,
  username: Username,
): { readonly profile: Profile; readonly items: readonly unknown[] } {
  const root = ObjectValue.parse(JSON.parse(text))
  const scope = ObjectValue.safeParse(root["__DEFAULT_SCOPE__"])
  if (scope.success) {
    const detail = ObjectValue.safeParse(scope.data["webapp.user-detail"])
    if (!detail.success) throw new DataError("缺少用户详情数据。", "blocked")
    if (detail.data["statusCode"] === 10202)
      throw new DataError("平台返回账号不存在。", "not_found")
    if (detail.data["statusCode"] === 10221) throw new DataError(BANNED, "banned")
    if (detail.data["statusCode"] === 10222)
      throw new DataError("账号为私密或访问受限。", "private")
    const profile = parseProfile(detail.data["userInfo"], username)
    const info = UserInfo.parse(detail.data["userInfo"])
    const directItems = z.array(z.unknown()).safeParse(detail.data["itemList"])
    return {
      profile,
      items: [...(info.itemList ?? []), ...(directItems.success ? directItems.data : [])],
    }
  }
  const users = ObjectValue.parse(ObjectValue.parse(root["UserModule"])["users"])
  const stats = ObjectValue.parse(ObjectValue.parse(root["UserModule"])["stats"])
  const candidate = Object.values(users).find((value) => {
    const user = User.safeParse(value)
    return user.success && user.data.uniqueId.toLowerCase() === username.toLowerCase()
  })
  const user = User.parse(candidate)
  const profile = parseProfile({ user, stats: stats[user.uniqueId] ?? stats[username] }, username)
  const items = ObjectValue.safeParse(root["ItemModule"])
  return { profile, items: items.success ? Object.values(items.data) : [] }
}

export function completion(
  profile: Profile,
  videos: readonly Video[],
  ended: boolean,
  invalid: number,
): boolean {
  if (profile.private || invalid > 0) return false
  return ended || videos.length === profile.videoCount
}
