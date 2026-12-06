/** User-facing messages for known planning failures; provider diagnostics stay out of the page. */
export function getGenerationFailureMessage(error: string): string {
  if (/^(?:部分)?必去地點/.test(error)) return error
  if (error.startsWith('目前這個時間窗附近')) {
    return '目前時段附近沒有足夠可確認營業時間的景點，請調整時段或地點後再試。'
  }
  if (error.startsWith('目前起點 2 公里內')) {
    return '目前起點附近沒有可安排的第一站，請調整起點或時段後再試。'
  }
  if (error.startsWith('目前無法安排符合條件的行程')) return error
  if (error.startsWith('點數不足。') || error.startsWith('無法解析起點位置')) return error
  if (/^OpenAI API (?:key 無法通過驗證|金鑰驗證失敗)/.test(error)) return error
  if (/^扣點與生成狀態/.test(error)) return error
  return '這次無法完成行程安排，請稍後再試。'
}
