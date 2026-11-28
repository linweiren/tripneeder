type OpenAiErrorPayload = {
  error?: {
    message?: string
    type?: string
    code?: string | null
  }
}

export async function buildOpenAiErrorMessage(response: Response) {
  let error: OpenAiErrorPayload['error'] = undefined
  try {
    error = ((await response.json()) as OpenAiErrorPayload).error
  } catch {
    // Keep the status-based fallback when OpenAI returns a non-JSON response.
  }

  const errorCode = typeof error?.code === 'string' ? error.code.slice(0, 80) : ''
  const errorType = typeof error?.type === 'string' ? error.type.slice(0, 80) : ''

  if (response.status === 401) {
    console.warn('[openai-auth-rejected]', {
      requestId: response.headers.get('x-request-id') || undefined,
      errorCode: errorCode || undefined,
      errorType: errorType || undefined,
    })

    if (errorCode === 'ip_not_authorized' || errorType === 'ip_not_authorized') {
      return 'OpenAI 拒絕目前部署環境的來源 IP（ip_not_authorized）。請檢查 OpenAI API 的 IP allowlist 設定。'
    }

    return `OpenAI API 金鑰驗證失敗${errorCode ? `（${errorCode}）` : ''}。請確認 Vercel 的 OPENAI_API_KEY 對目前部署環境有效。`
  }

  if (response.status === 429) {
    return error?.message
      ? `OpenAI 額度或請求量暫時受限：${error.message}`
      : 'OpenAI 額度或請求量暫時受限，請確認帳戶額度或稍後再試。'
  }

  return error?.message
    ? `OpenAI API 呼叫失敗：${error.message}`
    : 'OpenAI API 呼叫失敗，請稍後再試。'
}
