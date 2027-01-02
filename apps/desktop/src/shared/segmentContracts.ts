export type ClimbCategory = 'HC' | 'CAT_1' | 'CAT_2' | 'CAT_3' | 'CAT_4' | 'ROLLING'
export type BiomeTheme = 'alpine' | 'pine' | 'shore'

export type SegmentSectorDefinition = {
  id: string
  index: number
  name: string
  startMeters: number
  endMeters: number
  distanceMeters: number
  elevationGainMeters: number
  avgGradePercent: number
  maxGradePercent: number
}

export type WorldBinding = {
  worldId: string
  direction: 1 | -1
  leadInWorldMeters: number
  startWorldMeters: number
  endWorldMeters: number
}

export type CanonicalSegmentDefinition = {
  schemaVersion: 2
  id: string
  revision: number
  name: string
  nameSortKey: string
  region: string
  description: string
  biomeTheme: BiomeTheme
  provenance: {
    source: 'BUILT_IN' | 'CLOUD_OFFICIAL'
    sourceId: string
    author: string
  }
  geoAnchor: {
    originLatDeg: number
    originLonDeg: number
    originAltitudeMeters: number
    hasRealGeoPath: boolean
  }
  worldBinding?: WorldBinding
  trackBounds: {
    totalTrackMeters: number
    segmentStartMeters: number
    segmentEndMeters: number
  }
  metrics: {
    distanceMeters: number
    totalAscentMeters: number
    totalDescentMeters: number
    avgGradePercent: number
    maxGradePercent: number
    climbCategory: ClimbCategory
    catalogRank: number
  }
  profileGrid: {
    stepMeters: 5
    pointCount: number
    xMeters: number[]
    yAltitudeMeters: number[]
    zMeters: number[]
    gradePercent: number[]
    curvature: number[]
  }
  sectors: SegmentSectorDefinition[]
}

export type CatalogSegment = CanonicalSegmentDefinition & { contentHash: string }
export type SegmentDistanceBucket = 'LE_3_KM' | 'GT_3_LE_8_KM' | 'GT_8_KM'
export type SegmentSort = 'DEFAULT' | 'DISTANCE_ASC' | 'ASCENT_DESC' | 'GRADE_DESC' | 'NAME_ASC'
export type SegmentCatalogQuery = {
  search?: string
  climbCategory?: ClimbCategory
  distanceBucket?: SegmentDistanceBucket
  sort?: SegmentSort
}

export type SegmentControlMode = 'sim' | 'free_ride'
export type CreateSegmentActivityIntent = {
  accountScopeEpoch: number
  segmentId: string
  contentHash: string
  baselineFtpWatts: number
  trainerDifficultyPercent: number
  warmupEnabled: boolean
  mode: SegmentControlMode
}

export const isTrainerDifficulty = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 30 && value <= 100

export const climbCategoryLabels: Record<ClimbCategory, string> = {
  HC: 'HC', CAT_1: 'CAT 1', CAT_2: 'CAT 2', CAT_3: 'CAT 3', CAT_4: 'CAT 4', ROLLING: '起伏'
}
export const segmentDistanceLabels: Record<SegmentDistanceBucket, string> = {
  LE_3_KM: '≤ 3 km', GT_3_LE_8_KM: '3–8 km', GT_8_KM: '> 8 km'
}
export const segmentSortLabels: Record<SegmentSort, string> = {
  DEFAULT: '推荐', DISTANCE_ASC: '距离', ASCENT_DESC: '爬升', GRADE_DESC: '坡度', NAME_ASC: '名称'
}

export type SegmentPhase = 'warmup' | 'lead_in' | 'in_segment' | 'descent' | 'turnaround' | 'cooldown'
export type SegmentSectorSnapshot = {
  id: string
  index: number
  name: string
  start_meters: number
  end_meters: number
  distance_meters: number
  avg_grade_percent: number
  status: 'completed' | 'active' | 'upcoming'
  timer_seconds: number | null
  elapsed_seconds: number | null
  avg_power_watts: number | null
  avg_heart_rate_bpm: number | null
  avg_cadence_rpm?: number | null
  avg_speed_kmh: number | null
  vam_m_per_h: number | null
}
export type SegmentLockedFinish = {
  timer_seconds: number
  elapsed_seconds: number
  avg_power_watts: number | null
  max_power_watts: number | null
  avg_speed_kmh: number
  avg_cadence_rpm: number | null
  avg_heart_rate_bpm: number | null
  vam_m_per_h: number
  total_ascent_meters: number
  clean_effort: boolean
  trainer_difficulty_percent: number
  min_trainer_difficulty_percent: number
}
export type SegmentCompletedEffortSnapshot = {
  effort_index: number
  segment_id: string
  segment_name: string
  locked_finish: SegmentLockedFinish
  sectors: SegmentSectorSnapshot[]
}
export type SegmentSessionSnapshot = {
  loop_enabled: boolean
  next_segment_id: string | null
  next_segment_name: string | null
  turnaround_meters: number | null
  distance_to_turnaround_meters: number | null
  turnaround_progress: number | null
  turnaround_count: number
  active_effort_number: number
  completed_efforts: SegmentCompletedEffortSnapshot[]
  segment_id: string
  segment_name: string
  phase: SegmentPhase
  warmup_enabled: boolean
  trainer_difficulty_percent: number
  min_trainer_difficulty_percent: number
  route_s_meters: number
  segment_start_meters: number
  segment_end_meters: number
  total_track_meters: number
  distance_to_start_meters: number | null
  segment_distance_covered_meters: number
  segment_distance_remaining_meters: number
  segment_timer_seconds: number
  segment_elapsed_seconds: number
  segment_avg_power_watts: number | null
  segment_avg_heart_rate_bpm: number | null
  vam_rolling_10s_m_per_h: number
  clean_effort: boolean
  current_sector_index: number | null
  sectors: SegmentSectorSnapshot[]
  locked_finish: SegmentLockedFinish | null
}
export type SegmentSetupSnapshot = {
  segment_id: string
  baseline_ftp_watts: number
  rider_weight_kg: number
  global_control_mode: SegmentControlMode
  trainer_difficulty_percent: number
  warmup_enabled: boolean
}
export type SegmentCompletedEffort = {
  effortIndex: number
  segmentId: string
  segmentName: string
  lockedFinish: SegmentLockedFinish
  sectors: SegmentSectorSnapshot[]
}
export type SegmentSummary = {
  // Older saved activity results predate loop metadata.
  turnaroundCount?: number
  completedEfforts?: SegmentCompletedEffort[]
  segmentId: string
  segmentName: string
  phaseReached: SegmentPhase
  completed: boolean
  lockedFinish: SegmentLockedFinish | null
  sectors: SegmentSectorSnapshot[]
  trainerDifficultyPercent: number
  warmupEnabled: boolean
}
export type HistorySegment = Pick<CatalogSegment, 'id' | 'name' | 'revision' | 'contentHash'> &
  Pick<CatalogSegment['metrics'], 'distanceMeters' | 'totalAscentMeters' | 'avgGradePercent' | 'climbCategory'>
