import type { WorkoutFocus, WorkoutKind } from './contracts'

export const workoutFocusLabels: Record<WorkoutFocus, string> = {
  RECOVERY: '恢复', ENDURANCE: '耐力', TEMPO: '节奏', SWEET_SPOT: '甜区',
  THRESHOLD: '阈值', VO2_MAX: 'VO2 Max', ANAEROBIC: '无氧', SPRINT: '冲刺'
}

export const workoutKindLabels: Record<WorkoutKind, string> = {
  TRAINING: '训练课程', ASSESSMENT: '测试评估', TECHNIQUE: '技术练习'
}
