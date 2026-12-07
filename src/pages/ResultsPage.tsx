import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Car, Clock, MapPin, RotateCcw, Wallet } from 'lucide-react'
import { useAnalysisSession } from '../contexts/analysisSession'
import type { TransportMode, TripPlan } from '../types/trip'
import { loadGeneratedPlansSnapshot, loadLastTripInput } from '../utils/tripPlanStorage'
import { getPlanActualDuration } from '../utils/tripTiming'
import { compareTripPlanStyles } from '../services/ai/tripPlanIdentity'
import { getTripPlanDisplayLabel, getTripPlanDisplayTitle, getTripPlanDisplayWarning } from '../utils/tripPlanDisplay'
import mascotComplete from '../assets/mascot/mascot-complete.webp'
import mascotError from '../assets/mascot/mascot-error.webp'
import { ShareTripButton } from '../components/community/ShareTripButton'

const transportLabels: Record<TransportMode, string> = {
  scooter: '機車',
  car: '開車',
  public_transit: '大眾運輸',
}

export function ResultsPage() {
  const navigate = useNavigate()
  const { search, hash } = useLocation()
  const { session, resetAnalysisFlow, setFlowRoute, requestPlanDetails } =
    useAnalysisSession()
  const snapshot = loadGeneratedPlansSnapshot()
  if (snapshot === null && !search && !hash) {
    return <Navigate to="/" replace />
  }

  const plans = snapshot?.sort(compareTripPlanStyles) ?? []
  const warnings = session?.status === 'success' ? (session.warnings ?? []) : []

  if (plans.length === 0) {
    return (
      <section className="page results-page">
        <div className="empty-record-panel error-state-panel">
          <img
            className="empty-record-mascot error-mascot"
            src={mascotError}
            alt="分析失敗吉祥物"
            width="480"
            height="720"
            decoding="async"
            loading="eager"
          />
          <h2 style={{ whiteSpace: 'nowrap' }}>這次沒有找到可用方案</h2>
          <p style={{ whiteSpace: 'nowrap' }}>沒有符合營業時間與條件的行程</p>
          <button 
            className="secondary-button" 
            style={{ marginTop: '12px' }}
            type="button" 
            onClick={resetAnalysisFlow}
          >
            回到行程規劃
          </button>
        </div>
      </section>
    )
  }

  const tripInput = loadLastTripInput()
  return (
    <section className="page results-page">
      <img
        className="results-mascot-decoration"
        src={mascotComplete}
        alt=""
        aria-hidden="true"
        width="384"
        height="576"
        decoding="async"
        loading="eager"
      />
      <div className="results-hero">
        <button className="back-link" type="button" onClick={resetAnalysisFlow}>
          <RotateCcw aria-hidden="true" />
          重新選擇偏好
        </button>
        <h1 className="results-title">{plans.length} 個專屬方案已為你準備好</h1>
      </div>
      {warnings.length > 0 ? (
        <div className="plan-warning-panel" role="status">
          {warnings.map((warning: string) => (
            <p key={warning}>{getTripPlanDisplayWarning(warning, plans)}</p>
          ))}
        </div>
      ) : null}
      <div className="result-grid">
        {plans.map((plan, index) => (
          <PlanCard
            key={plan.id}
            plan={plan}
            input={tripInput}
            label={getTripPlanDisplayLabel(index)}
            onSelect={(route) => {
              setFlowRoute(route)
              requestPlanDetails(plan.id, { source: 'generated' })
              navigate(route)
            }}
          />
        ))}
      </div>
    </section>
  )
}

function PlanCard({
  plan,
  input,
  label,
  onSelect,
}: {
  plan: TripPlan
  input: ReturnType<typeof loadLastTripInput>
  label: string
  onSelect: (route: string) => void
}) {
  const stops = plan.stops ?? []
  const previewStops = stops.slice(0, 3)
  const actualDuration = getPlanActualDuration(plan)
  const metrics = [
    {
      icon: <Clock aria-hidden="true" />,
      label: '總時間',
      value: `${formatMinutes(actualDuration)}${plan.scheduleStartTime ? `（${plan.scheduleStartTime} 出發）` : ''}`,
    },
    {
      icon: <Wallet aria-hidden="true" />,
      label: '預算',
      value: `約 NT$ ${(plan.budget ?? 0).toLocaleString('zh-TW')}`,
    },
    {
      icon: <Car aria-hidden="true" />,
      label: '交通',
      value: transportLabels[plan.transportMode] ?? '未指定',
    },
    {
      icon: <MapPin aria-hidden="true" />,
      label: '停留點',
      value: `${stops.length} 個`,
    },
  ]

  return (
    <article 
      className="plan-card result-plan-card" 
      onClick={() => onSelect(`/plans/${plan.id}`)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(`/plans/${plan.id}`)
        }
      }}
    >
      <div className="plan-card-body">
        <div className="plan-main">
          <div className="plan-card-header">
            <p className="plan-type">{label}</p>
            <h2>{getTripPlanDisplayTitle(plan.title, label)}</h2>
          </div>

          <div className="stop-preview">
            <div className="stop-preview-heading">
              <strong>行程預覽</strong>
              <span aria-hidden="true" />
            </div>
            <ol>
              {previewStops.map((stop, index) => (
                <li key={`${plan.id}-${stop.id || stop.name}`}>
                  <span className="stop-preview-index">{index + 1}</span>
                  <span>{stop.name}（停留 {stop.duration} 分鐘）</span>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="plan-side">
          <dl className="plan-metrics">
            {metrics.map((metric) => (
              <div className="plan-metric-item" key={metric.label}>
                <span className="plan-metric-icon" aria-hidden="true">
                  {metric.icon}
                </span>
                <dt>{metric.label}</dt>
                <dd>{metric.value}</dd>
              </div>
            ))}
          </dl>
          {plan.budgetEstimateNote ? <small style={{ display: 'block' }}>{plan.budgetEstimateNote}</small> : null}
          <ShareTripButton plan={plan} input={input} className="community-result-share" />
        </div>
      </div>
    </article>
  )
}

function formatMinutes(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60

  if (hours === 0) {
    return `${restMinutes} 分鐘`
  }

  if (restMinutes === 0) {
    return `${hours} 小時`
  }

  return `${hours} 小時 ${restMinutes} 分鐘`
}
