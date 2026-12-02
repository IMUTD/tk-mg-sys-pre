export const CRAWL_OUTCOMES = [
  "complete",
  "partial",
  "private",
  "banned",
  "not_found",
  "blocked",
  "error",
  "skipped",
] as const
export type CrawlOutcome = (typeof CRAWL_OUTCOMES)[number]

const LABELS: Record<CrawlOutcome, { readonly text: string; readonly color: string }> = {
  complete: { text: "完整", color: "success" },
  partial: { text: "部分", color: "warning" },
  private: { text: "私密", color: "default" },
  banned: { text: "封号", color: "error" },
  not_found: { text: "不存在", color: "error" },
  blocked: { text: "被拦截", color: "error" },
  error: { text: "失败", color: "error" },
  skipped: { text: "跳过", color: "default" },
}
export const crawlOutcomeLabel = (outcome: CrawlOutcome): string => LABELS[outcome].text
export const crawlOutcomeColor = (outcome: CrawlOutcome): string => LABELS[outcome].color

/** The wording for one account in the statistics table, where it stands without a heading. */
export const crawlStatisticsLabel = (outcome: CrawlOutcome): string =>
  ({
    complete: "采集完整",
    partial: "部分采集",
    private: "账号私密",
    banned: "封号",
    not_found: "账号不存在",
    blocked: "被拦截",
    error: "采集失败",
    skipped: "已跳过",
  })[outcome]
