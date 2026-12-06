import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { MessageCircle, Link2 } from 'lucide-react'
import { useAuth } from '../contexts/auth'
import { useDialog } from '../contexts/dialog'
import { supabase } from '../services/auth/supabaseClient'

export function LineAccountPanel() {
  const { user } = useAuth()
  const dialog = useDialog()
  const [state, setState] = useState<{ owner: string; linked: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    if (user) void (async () => {
      try {
        const { data } = await supabase!.auth.getSession()
        if (data.session?.user.id !== user.id) throw new Error('請重新登入。')
        const response = await fetch('/api/bind-line', { headers: { Authorization: `Bearer ${data.session.access_token}` }, cache: 'no-store' })
        const result = await response.json()
        if (!response.ok) throw new Error('暫時無法讀取 LINE 連接狀態。')
        if (active) setState({ owner: user.id, linked: result.linked === true })
      } catch { if (active) setError('暫時無法讀取 LINE 連接狀態。') }
    })()
    return () => { active = false }
  }, [user])
  async function unlink() {
    if (!user || !(await dialog.confirm({ title: '解除 LINE 連接', message: '確定解除此帳號的 LINE 連接？', confirmLabel: '解除連接' }))) return
    setBusy(true); setError('')
    try {
      const { data } = await supabase!.auth.getSession()
      if (data.session?.user.id !== user.id) throw new Error('請重新登入。')
      const response = await fetch('/api/bind-line', { method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unbind' }) })
      if (!response.ok) throw new Error('解除失敗，請稍後再試。')
      setState({ owner: user.id, linked: false })
    } catch (err) { setError(err instanceof Error ? err.message : '解除失敗。') }
    finally { setBusy(false) }
  }
  const current = user && state?.owner === user.id ? state : null
  return <section className="home-line-panel" aria-labelledby="home-line-title">
    <div className="home-line-panel-heading">
      <span className="home-line-panel-icon" aria-hidden="true"><MessageCircle size={21} /></span>
      <div><h2 id="home-line-title">LINE 行程小幫手</h2><p>在聊天室規劃旅程，隨時查看行程。</p></div>
      {user && current ? <span className={`home-line-status${current.linked ? ' is-linked' : ''}`}>{current.linked ? '已連接' : '尚未連接'}</span> : null}
    </div>
    {error ? <p role="alert">{error}</p> : null}
    {!user ? <div className="home-line-actions"><span>登入後即可連接 LINE 帳號。</span><Link className="home-line-button" to="/login" state={{ from: '/' }}>登入</Link></div> :
      current ? current.linked
        ? <div className="home-line-actions"><span>可使用同一帳號的點數與行程。</span><button className="home-line-button" type="button" disabled={busy} onClick={() => void unlink()}>{busy ? '解除中…' : '解除連接'}</button></div>
        : <div className="home-line-actions"><span className="home-line-help"><Link2 size={15} aria-hidden="true" />請先在 LINE 官方帳號傳送訊息。</span>
          <button className="home-line-button" type="button" onClick={() => void dialog.alert({
            title: '連接 LINE 帳號',
            message: '在 LINE 開啟 TripNeeder 官方帳號並傳送訊息，再點擊收到的專屬連結，登入後確認連接。',
          })}>如何連接</button></div>
      : !error ? <p className="home-line-help" role="status">正在確認連接狀態…</p> : null}
  </section>
}
