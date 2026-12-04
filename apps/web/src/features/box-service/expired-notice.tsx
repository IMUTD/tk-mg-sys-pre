/** 只有平台方能续费（盒子时长页只给平台方），所以提示客户方和盒子管理员找平台方。 */
export const SERVICE_EXPIRED_TEXT = "盒子已到期，需由平台方在「客户中心 › 盒子时长」续费"

// Shown when a task is refused because the box has no paid time left.
export const ServiceExpiredNotice = () => <span>{SERVICE_EXPIRED_TEXT}</span>
