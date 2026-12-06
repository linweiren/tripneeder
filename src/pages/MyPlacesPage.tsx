import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/auth'
import { PersonalPlacesSection } from '../components/personalization/PersonalPlacesSection'

export function MyPlacesPage() {
  const { user, isAuthLoading } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    if (!isAuthLoading && !user) {
      navigate('/login', { replace: true, state: { from: `${location.pathname}${location.search}` } })
    }
  }, [isAuthLoading, location.pathname, location.search, navigate, user])

  if (isAuthLoading || !user) {
    return <section className="page personal-places-page"><p role="status">正在確認登入狀態…</p></section>
  }

  return (
    <section className="page personal-places-page">
      <PersonalPlacesSection key={user.id} />
    </section>
  )
}
