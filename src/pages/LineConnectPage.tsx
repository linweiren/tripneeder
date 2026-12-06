import { useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CircleUserRound, LoaderCircle, LockKeyhole, MessageCircle, ShieldCheck, Sparkles } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/auth'
import { supabase } from '../services/auth/supabaseClient'
import { initializeUserProfile } from '../services/points/pointsService'

export function LineConnectPage() {
  const { user, isAuthLoading, signInWithGoogle } = useAuth()
  const location = useLocation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const params = new URLSearchParams(location.search)
  const link = { line_user_id: params.get('line_user_id'), ts: params.get('ts'), sig: params.get('sig') }
  const valid = Boolean(link.line_user_id && link.ts && link.sig)

  async function connect() {
    setBusy(true)
    setError('')
    try {
      if (!valid) throw new Error('連接連結資料不完整，請回到 LINE 官方帳號重新取得連結。')
      if (!user) {
        await signInWithGoogle(window.location.href)
        return
      }
      await initializeUserProfile()
      const { data } = await supabase!.auth.getSession()
      if (!data.session || data.session.user.id !== user.id) throw new Error('登入帳號已變更，請重新開啟連接頁面。')
      const response = await fetch('/api/bind-line', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
        body: JSON.stringify({ action: 'begin', ...link }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || '無法連接，請回到 LINE 重新取得連結。')
      const target = new URL(result.url)
      if (target.origin !== 'https://access.line.me' || target.pathname !== '/dialog/bot/accountLink') throw new Error('無效的 LINE 官方連接網址。')
      window.location.assign(target.href)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '連接失敗，請稍後再試。')
      setBusy(false)
    }
  }

  return (
    <main className="line-connect-page">
      <section className="line-connect-card" aria-labelledby="line-connect-title">
        <div className="line-connect-brand-row">
          <span className="line-connect-brand-mark" aria-hidden="true"><MessageCircle size={21} /></span>
          <span className="line-connect-brand-name">TripNeeder <i>×</i> LINE</span>
          <span className="line-connect-secure"><LockKeyhole size={13} />安全連接</span>
        </div>

        <div className="line-connect-hero-icon" aria-hidden="true">
          <MessageCircle size={34} strokeWidth={1.8} />
          <span><Check size={15} strokeWidth={3} /></span>
        </div>
        <p className="line-connect-eyebrow">YOUR TRIP, CONNECTED</p>
        <h1 id="line-connect-title">連接 LINE 帳號</h1>
        <p className="line-connect-intro">把 LINE 和 TripNeeder 帳號安全連在一起，之後就能在聊天室規劃行程並使用同一份點數與紀錄。</p>

        <div className="line-connect-account-card">
          <span className="line-connect-account-icon" aria-hidden="true"><CircleUserRound size={20} /></span>
          <div className="line-connect-account-copy">
            <span>{user ? '即將連接至此 TripNeeder 帳號' : '請先登入 TripNeeder'}</span>
            <strong>{user?.email || '使用原本的 Google 帳號繼續'}</strong>
          </div>
          {user ? <span className="line-connect-account-check" aria-label="已登入"><Check size={15} /></span> : null}
        </div>

        <div className="line-connect-benefits">
          <div><span className="line-connect-benefit-icon"><Sparkles size={16} /></span><p><strong>聊天規劃行程</strong><small>直接在 LINE 開始規劃旅程</small></p></div>
          <div><span className="line-connect-benefit-icon"><ShieldCheck size={16} /></span><p><strong>點數與紀錄同步</strong><small>行程會保存至目前登入的帳號</small></p></div>
        </div>

        <div className="line-connect-steps" aria-label="連接步驟">
          <span className="line-connect-step is-complete"><i><Check size={13} /></i>登入 TripNeeder</span>
          <span className="line-connect-step-line" />
          <span className={`line-connect-step${user ? ' is-current' : ''}`}><i>2</i>在 LINE 確認</span>
        </div>

        {!valid ? <p className="line-connect-alert" role="alert">連接連結不完整或已失效。請回到 LINE 官方帳號重新取得連接連結。</p> : null}
        {error ? <p className="line-connect-alert" role="alert">{error}</p> : null}

        <button className="line-connect-primary" type="button" disabled={!valid || busy || isAuthLoading} onClick={() => void connect()}>
          {busy ? <><LoaderCircle className="line-connect-spinner" size={18} />正在前往 LINE…</> : user ? <>前往 LINE 完成連接<ArrowRight size={18} /></> : <>使用 Google 登入<ArrowRight size={18} /></>}
        </button>
        <p className="line-connect-privacy"><LockKeyhole size={13} />僅在你確認後連接，可隨時從帳號選單解除。</p>
        <Link className="line-connect-back" to="/"><ArrowLeft size={15} />返回 TripNeeder</Link>
        <p className="line-connect-line-note">按下主按鈕後，將前往 LINE 官方確認連接</p>
      </section>
    </main>
  )
}
