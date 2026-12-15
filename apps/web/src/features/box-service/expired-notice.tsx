/** 盒子时长只给平台方管理且已移除在线续费，提示客户方和盒子管理员联系平台方处理。 */
export const SERVICE_EXPIRED_TEXT = "盒子已到期，请联系平台方处理"

// Shown when a task is refused because the box has no paid time left.
export const ServiceExpiredNotice = () => <span>{SERVICE_EXPIRED_TEXT}</span>
