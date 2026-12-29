import { WORKOUT_FOCUSES, type CatalogQuery } from '../../../shared/contracts'
import { workoutFocusLabels, workoutKindLabels } from '../../../shared/workoutLabels'

export const defaultWorkoutQuery: CatalogQuery = {
  search: '', workoutFocus: '', durationBucket: '', kind: '', sort: 'DEFAULT'
}

export function hasWorkoutFilters(query: CatalogQuery) {
  return Boolean(query.search.trim() || query.workoutFocus || query.durationBucket || query.kind
    || query.intensityBucket || query.loadBucket || query.controlMode || query.sort !== 'DEFAULT')
}

type FilterKey = 'durationBucket' | 'intensityBucket' | 'loadBucket' | 'kind' | 'controlMode' | 'sort'
type FilterLabels<K extends FilterKey> = Record<NonNullable<CatalogQuery[K]>, string>

const durations: FilterLabels<'durationBucket'> = {
  '': '不限', LE_30: '≤30 分', M31_45: '30–45 分', M46_60: '45–60 分', M61_90: '60–90 分', GT_90: '>90 分'
}
const intensities: FilterLabels<'intensityBucket'> = {
  '': '不限', EASY: '轻松 <0.65', MODERATE: '适中 0.65–0.79', HARD: '较高 0.80–0.89', VERY_HARD: '极限 ≥0.90'
}
const loads: FilterLabels<'loadBucket'> = {
  '': '不限', LIGHT: '轻 <35', MEDIUM: '中 35–60', HEAVY: '重 61–90', EPIC: '高 >90'
}
const kinds: FilterLabels<'kind'> = { '': '全部', ...workoutKindLabels }
const modes: FilterLabels<'controlMode'> = { '': '全部', ERG: 'ERG 控阻', FREE_RIDE: 'FreeRide' }
const sorts: FilterLabels<'sort'> = {
  DEFAULT: '默认', DURATION_ASC: '时长短→长', DURATION_DESC: '时长长→短',
  INTENSITY_DESC: '强度高→低', INTENSITY_ASC: '强度低→高', LOAD_DESC: '负荷高→低',
  LOAD_ASC: '负荷低→高', NAME_ASC: '名称 A→Z', NAME_DESC: '名称 Z→A'
}

export function WorkoutFilters({ query, onChange }: {
  query: CatalogQuery
  onChange(query: CatalogQuery): void
}) {
  const select = <K extends FilterKey>(key: K, label: string, options: FilterLabels<K>) => (
    <label>
      <span>{label}</span>
      <select value={query[key] ?? ''} onChange={event => onChange({ ...query, [key]: event.target.value })}>
        {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text as string}</option>)}
      </select>
    </label>
  )

  return <>
    <div className="workout-search">
      <span aria-hidden="true" />
      <input type="search" aria-label="搜索训练课程" maxLength={200} value={query.search}
        onChange={event => onChange({ ...query, search: event.target.value })} placeholder="搜索训练课程" />
      {query.search && <button type="button" aria-label="清空搜索" onClick={() => onChange({ ...query, search: '' })}>×</button>}
    </div>
    <div className="workout-focus-pills" role="group" aria-label="训练重点">
      {(['', ...WORKOUT_FOCUSES] as const).map(focus =>
        <button key={focus} type="button" data-focus={focus} aria-pressed={query.workoutFocus === focus}
          onClick={() => onChange({ ...query, workoutFocus: focus })}>
          {focus ? workoutFocusLabels[focus] : '全部'}
        </button>
      )}
    </div>
    <div className="workout-filters workout-filters--catalog" role="group" aria-label="训练课程筛选与排序">
      {select('durationBucket', '时长', durations)}
      {select('intensityBucket', '强度 IF', intensities)}
      {select('loadBucket', '负荷', loads)}
      {select('kind', '类型', kinds)}
      {select('controlMode', '模式', modes)}
      {select('sort', '排序', sorts)}
    </div>
  </>
}

export function WorkoutResults({ filtered, count, total, onReset }: {
  filtered: boolean
  count: number
  total: number
  onReset(): void
}) {
  return <div className="workout-results">
    <span role="status">{filtered ? `显示 ${count} / ${total} 节课程` : `共 ${total} 节课程`}</span>
    {filtered && <button type="button" className="workout-reset" onClick={onReset}>清空筛选</button>}
  </div>
}
