import { InfoTip } from './components/InfoTip'
import { startWithIntro, type BeginIntro } from './activity/ActivityIntroOverlay'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { climbCategoryLabels, segmentDistanceLabels, segmentSortLabels, type CatalogSegment, type SegmentCatalogQuery } from '../../shared/segmentContracts'
import {
  getSceneChoiceSpec,
  resolveSceneChoiceWireParams,
  type SceneChoiceId
} from '../../shared/sceneWeather'
import { resolveEffectiveFtp } from '../../shared/effectiveFtp'
import type { ProductRuntime } from './App'
import type { ActivitySession } from './ActivityPage'
import type { useAccountFacts } from './components/accountFacts'
import { findPairedSegment } from './sessionLifecycle'
import { SegmentElevationDock } from './activity/SegmentElevationDock'

export const segmentCatalogClient = {
  query: (query: SegmentCatalogQuery) => window.cycleStopDesktop.segmentsQuery(query),
  get: (id: string) => window.cycleStopDesktop.segmentsGet(id)
}

export const DEFAULT_WORKOUT_SCENE_NAME = '默认环线 · 湖山公路'

function RouteCard({ name, badge, region, preview, metrics, selected, onSelect }: {
  name: string
  badge: string
  region: string
  preview: ReactNode
  metrics: string
  selected: boolean
  onSelect(): void
}) {
  return <button type="button" className="workout-card" aria-pressed={selected} onClick={onSelect}>
    <span className="segment-card__heading"><strong>{name}</strong><span className="segment-card__badge">{badge}</span></span>
    <span className="segment-card__region">{region}</span>
    {preview}
    <span className="workout-card__metrics">{metrics}</span>
  </button>
}

export function SegmentCard({ segment, selected, onSelect }: {
  segment: CatalogSegment; selected: boolean; onSelect(): void
}) {
  const { distanceMeters, totalAscentMeters, avgGradePercent, maxGradePercent, climbCategory } = segment.metrics
  return <RouteCard name={segment.name} selected={selected} onSelect={onSelect}
    badge={climbCategoryLabels[climbCategory] + (segment.geoAnchor.hasRealGeoPath ? ' · 真实复刻' : '')}
    region={segment.geoAnchor.hasRealGeoPath ? segment.region : '练习路线'}
    preview={<SegmentElevationDock segment={segment} preview />}
    metrics={`${(Math.round(distanceMeters / 10) / 100).toFixed(2)} km · +${totalAscentMeters} m · ${avgGradePercent.toFixed(1)}%–${maxGradePercent.toFixed(1)}%`} />
}

function DefaultScenePreview() {
  return <svg className="default-scene-preview" viewBox="0 0 420 74" preserveAspectRatio="none" aria-hidden="true">
    <rect width="420" height="74" fill="#10372f" />
    <path d="M0 48 51 19 81 32 135 10 193 44 243 24 277 40 333 14 372 34 420 20V74H0Z" fill="#285247" />
    <path d="M0 56Q64 41 137 53T277 53T420 46V74H0Z" fill="#286c60" />
    <path d="M0 68Q79 48 167 65T313 61T420 62V74H0Z" fill="#173e35" />
    <path d="M145 44C123 31 163 20 209 24S283 47 254 55 175 63 171 54 152 49 145 44Z"
      fill="none" stroke="#f1ca83" strokeWidth="2.5" />
    <circle cx="209" cy="24" r="3" fill="#f1ca83" />
  </svg>
}

function useSegmentQuery() {
  const [query, setQuery] = useState<SegmentCatalogQuery>({})
  const [segments, setSegments] = useState<CatalogSegment[]>([])
  const [status, setStatus] = useState('正在读取精选赛段…')

  useEffect(() => {
    let active = true
    void segmentCatalogClient.query(query).then(items => {
      if (active) {
        setSegments(items)
        setStatus(items.length ? '' : '没有符合当前条件的赛段。')
      }
    }).catch(() => {
      if (active) { setSegments([]); setStatus('精选赛段暂不可读取。') }
    })
    return () => { active = false }
  }, [query])

  return { query, setQuery, segments, status }
}

export function SegmentBrowsePanel({ query, setQuery, segments, status, selectedId, onSelect, scenePicker = false }: {
  query: SegmentCatalogQuery
  setQuery(query: SegmentCatalogQuery): void
  segments: CatalogSegment[]
  status: string
  selectedId?: string
  onSelect(segment: CatalogSegment | null): void
  scenePicker?: boolean
}) {
  const showDefault = scenePicker && (
    (!query.search && !query.climbCategory && !query.distanceBucket) || /默认|湖山|环线/.test(query.search ?? '')
  )
  return <section className={`workout-browser segment-browser${scenePicker ? ' scene-picker-browser' : ''}`}
    aria-label={scenePicker ? '场景选择' : '赛段挑战浏览'}>
      <h1>{scenePicker ? '场景选择' : '赛段挑战'}</h1>
      <label className="workout-search"><span aria-hidden="true" /><span className="sr-only">搜索赛段</span>
        <input type="search" maxLength={256} placeholder="搜索赛段或地区" value={query.search ?? ''} onChange={e => setQuery({ ...query, search: e.target.value })} />
      </label>
      <div className="workout-filters" aria-label="赛段筛选与排序">
        <select aria-label="爬坡类别" value={query.climbCategory ?? ''} onChange={e => setQuery({ ...query, climbCategory: (e.target.value || undefined) as SegmentCatalogQuery['climbCategory'] })}>
          <option value="">坡级 · 全部</option>{Object.entries(climbCategoryLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <select aria-label="赛段距离" value={query.distanceBucket ?? ''} onChange={e => setQuery({ ...query, distanceBucket: (e.target.value || undefined) as SegmentCatalogQuery['distanceBucket'] })}>
          <option value="">距离 · 全部</option>{Object.entries(segmentDistanceLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <select aria-label="赛段排序" value={query.sort ?? 'DEFAULT'} onChange={e => setQuery({ ...query, sort: e.target.value as SegmentCatalogQuery['sort'] })}>
          {Object.entries(segmentSortLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      <div className="workout-grid" aria-live="polite">
        {showDefault && <RouteCard name={DEFAULT_WORKOUT_SCENE_NAME} badge="内置场景" region="湖畔山间"
          preview={<DefaultScenePreview />} metrics="公路环线 · 随课程持续骑行"
          selected={selectedId === 'default'} onSelect={() => onSelect(null)} />}
        {status && (!showDefault || !status.startsWith('没有符合')) && <p className="empty-workouts">{status}</p>}
        {segments.map(segment => <SegmentCard key={segment.id} segment={segment}
          selected={selectedId === segment.id} onSelect={() => onSelect(segment)} />)}
      </div>
    </section>
}

export function WorkoutScenePicker({ selectedId, onSelect }: {
  selectedId: string
  onSelect(segment: CatalogSegment | null): void
}) {
  return <SegmentBrowsePanel {...useSegmentQuery()} scenePicker selectedId={selectedId} onSelect={onSelect} />
}

export function SegmentBrowser({ runtime, account, onStartActivity, onLaunchIntro, onSceneDebug }: {
  runtime: ProductRuntime
  account: ReturnType<typeof useAccountFacts>
  onStartActivity(session: ActivitySession): void
  onLaunchIntro: BeginIntro
  onSceneDebug(segment: CatalogSegment): void
}) {
  const browse = useSegmentQuery()
  const [selected, setSelected] = useState<CatalogSegment | null>(null)
  return <div className={`workout-page${selected ? ' workout-page--drawer-open' : ''}`}>
    <SegmentBrowsePanel {...browse} selectedId={selected?.id} onSelect={setSelected} />
    {selected && <SegmentSetupDrawer key={selected.id} segment={selected} catalog={browse.segments} account={account} runtime={runtime}
      onClose={() => setSelected(null)} onStartActivity={onStartActivity} onLaunchIntro={onLaunchIntro} onSceneDebug={onSceneDebug} />}
  </div>
}

export function SegmentSetupDrawer({ segment, catalog = [], account, runtime, onClose, onStartActivity, onLaunchIntro, onSceneDebug }: {
  segment: CatalogSegment
  catalog?: CatalogSegment[]
  runtime: ProductRuntime
  account: ReturnType<typeof useAccountFacts>
  onClose(): void
  onStartActivity(session: ActivitySession): void
  onLaunchIntro: BeginIntro
  onSceneDebug(segment: CatalogSegment): void
}) {
  const [warmupOverride, setWarmup] = useState<boolean>()
  const [difficultyOverride, setDifficulty] = useState<number>()
  const weatherWorldInput = segment.worldBinding?.worldId ?? segment.id
  const weatherSpec = getSceneChoiceSpec(weatherWorldInput)
  const [selectedWeather, setSelectedWeather] = useState<SceneChoiceId | null>(() => weatherSpec?.defaultId ?? null)
  useEffect(() => {
    setSelectedWeather(weatherSpec?.defaultId ?? null)
  }, [segment.id, weatherSpec?.wireKey, weatherSpec?.worldId])
  const effectiveWeather: SceneChoiceId | null = weatherSpec
    ? (selectedWeather && weatherSpec.options.some(opt => opt.id === selectedWeather)
        ? selectedWeather
        : weatherSpec.defaultId)
    : null
  const weatherWire = resolveSceneChoiceWireParams(weatherWorldInput, effectiveWeather)
  const warmup = warmupOverride ?? account.preferences.segmentWarmupEnabled ?? false
  const difficulty = difficultyOverride ?? account.preferences.trainerDifficultyPercent ?? 100
  const [notice, setNotice] = useState('')
  const [starting, setStarting] = useState(false)
  const connected = runtime.snapshot?.devices.trainer_connection === 'connected'
  const hrReady = runtime.snapshot?.devices.hr_connection === 'connected'
  const sim = runtime.snapshot?.devices.capabilities?.supports_simulation === true
  const active = Boolean(runtime.snapshot?.activity && runtime.snapshot.activity.state !== 'ended')
  const realStartBlocked = active && !runtime.desktopEnd
  const canStart = runtime.ready && !runtime.busy && !starting && connected && sim && !realStartBlocked
  const ftp = resolveEffectiveFtp({ ...account, workout: {} })
  const save = (patch: Parameters<typeof account.updatePreferences>[0]) => {
    void account.updatePreferences(patch).catch(() => setNotice('设置未能保存，下次打开可能恢复原值。'))
  }

  async function start() {
    if (!canStart) return
    setStarting(true)
    setNotice('')
    try {
      const pairedSegment = segment.worldBinding
        ? findPairedSegment(segment, catalog) ?? findPairedSegment(segment, await segmentCatalogClient.query({}))
        : null
      await startWithIntro(() => runtime.startSegment({ accountScopeEpoch: account.identity.epoch, segmentId: segment.id, contentHash: segment.contentHash,
        baselineFtpWatts: ftp.watts, trainerDifficultyPercent: difficulty, warmupEnabled: warmup, mode: 'sim' }), () => onLaunchIntro({
        segment, title: segment.name,
        subtitle: `${(segment.metrics.distanceMeters / 1000).toFixed(1)} km · 爬升 ${Math.round(segment.metrics.totalAscentMeters)} m · 均坡 ${segment.metrics.avgGradePercent.toFixed(1)}%`
      }))
      onStartActivity({
        kind: 'segment_sim',
        segment,
        pairedSegment,
        ftp: ftp.watts,
        ftpSource: ftp.source,
        ...weatherWire
      })
    } catch (error) {
      setNotice(error instanceof Error && error.message.includes('ACCOUNT_SCOPE_CHANGED')
        ? '账号已变化，请重新选择赛段。' : '未能启动赛段，请检查骑行台连接后重试。')
    } finally {
      setStarting(false)
    }
  }

  return <aside className="workout-drawer segment-setup" aria-label="赛段设置">
    <header className="drawer-header">
      <div><h2>{segment.name}</h2><span>{segment.region} · {climbCategoryLabels[segment.metrics.climbCategory]}</span></div>
      <button type="button" aria-label="关闭赛段设置" onClick={onClose}>×</button>
    </header>
    <div className="drawer-summary segment-summary" aria-label="赛段摘要">
      <span>{(Math.round(segment.metrics.distanceMeters / 10) / 100).toFixed(2)} km</span>
      <span>+{segment.metrics.totalAscentMeters} m</span>
      <span>平均 {segment.metrics.avgGradePercent.toFixed(1)}% · 最大 {segment.metrics.maxGradePercent.toFixed(1)}%</span>
    </div>
    <SegmentElevationDock segment={segment} preview stacked />
    <ol className="segment-setup__sectors" aria-label="赛段分区">
      {segment.sectors.map(sector => <li key={sector.id}><span>{sector.name}</span><span>{sector.distanceMeters} m</span><span>{sector.avgGradePercent.toFixed(1)}%</span></li>)}
    </ol>
    <section className="training-setup">
      <h3>训练设置</h3>
      <div className="setup-row">
        <div className="setup-row__label"><strong>出发热身</strong><InfoTip label="出发热身说明">开启后先进行 0% 平路自由热身，就绪后点击进入 200 m 引道发车；关闭则直接从 200 m 引道出发。</InfoTip></div>
        <div className="mode-switch" role="group" aria-label="出发热身">
          <button type="button" aria-pressed={warmup} onClick={() => { setWarmup(true); save({ segmentWarmupEnabled: true }) }}>ON</button>
          <button type="button" aria-pressed={!warmup} onClick={() => { setWarmup(false); save({ segmentWarmupEnabled: false }) }}>OFF</button>
        </div>
      </div>
      <div className="setup-row">
        <div className="setup-row__label"><label htmlFor="segment-difficulty"><strong>坡度难度</strong></label><InfoTip label="坡度难度说明">仅缩放骑行台物理坡度阻力，不影响基于真实功率与海拔计算的爬坡速度与成绩（类似虚拟变速齿比）。</InfoTip></div>
        <div className="segment-difficulty">
          <input id="segment-difficulty" type="range" min="30" max="100" step="5" value={difficulty}
            style={{ '--range-progress': `${(difficulty - 30) / 70 * 100}%` } as CSSProperties}
            onChange={e => { const value = Number(e.target.value); setDifficulty(value); save({ trainerDifficultyPercent: value }) }} />
          <output htmlFor="segment-difficulty">{difficulty}%</output>
        </div>
      </div>
      {weatherSpec && (
        <div className="setup-row" data-testid="segment-drawer-weather-row">
          <div className="setup-row__label"><strong>{weatherSpec.wireKey === 'sayramSeason' ? '场景季节' : '场景天气'}</strong></div>
          <div className="mode-switch" role="group" aria-label={weatherSpec.wireKey === 'sayramSeason' ? '场景季节' : '场景天气'}>
            {weatherSpec.options.map(opt => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={effectiveWeather === opt.id}
                onClick={() => setSelectedWeather(opt.id)}
                data-testid={`segment-drawer-weather-opt-${opt.id}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
    {notice && <p role="alert">{notice}</p>}
    {account.preferences.sceneDebugEnabled === true &&
      <button type="button" className="segment-setup__preview" data-testid="start-scene-debug" disabled={active} onClick={() => onSceneDebug(segment)}>
        3D 场景预览
      </button>}
    <section className="drawer-devices" aria-label="设备就绪状态">
      <div><span aria-hidden="true">♟</span><strong>骑行台</strong><em><i className={connected ? 'is-ready' : ''} />{connected ? '已连接' : '未连接'}</em></div>
      <div><span aria-hidden="true">♡</span><strong>心率</strong><em><i className={hrReady ? 'is-ready' : ''} />{hrReady ? '已连接' : '未连接'}</em></div>
    </section>
    <button type="button" className="start-workout" disabled={!canStart} onClick={() => void start()}>{starting ? '正在启动…' : !connected ? '连接骑行台后开始' : !sim ? '当前骑行台不支持 SIM' : '开始赛段挑战'}</button>
  </aside>
}
