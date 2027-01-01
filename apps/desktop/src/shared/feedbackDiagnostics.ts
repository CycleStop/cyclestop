import { sessionSource } from './buildIdentity'
export const FEEDBACK_SOURCE = sessionSource + '_desktop'

export const FEEDBACK_CATEGORIES = [
  'hardware_control',
  'ble_connection',
  'performance_ui',
  'sync_account',
  'other'
] as const

export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number]

export const FEEDBACK_CATEGORY_LABELS: Readonly<Record<FeedbackCategory, string>> = {
  hardware_control: '骑行台控阻 / ERG / 坡度',
  ble_connection: '蓝牙设备 / 心率带断链',
  performance_ui: '3D 画面 / 卡顿 / 界面',
  sync_account: '账号 / 同步 / 课程计划',
  other: '其他问题或建议'
}

export const FEEDBACK_SUMMARY_MIN_LENGTH = 1
export const FEEDBACK_SUMMARY_MAX_LENGTH = 120
export const FEEDBACK_DESCRIPTION_MAX_LENGTH = 2000
export const FEEDBACK_RUNTIME_LOG_MAX_CHARS = 200_000
export const FEEDBACK_DESKTOP_LOG_MAX_CHARS = 100_000
export const FEEDBACK_STATE_SNAPSHOT_MAX_BYTES = 24_000
export const FEEDBACK_MAX_UPLOAD_BYTES = 480_000
export const FEEDBACK_SERVER_MAX_BYTES = 512 * 1024

export const FEEDBACK_CLIENT_CONTEXT_LIMITS = {
  appVersion: 64,
  platform: 32,
  arch: 32,
  osRelease: 64,
  deviceSummary: 256
} as const

export type FeedbackClientContext = {
  appVersion?: string
  buildNumber?: string
  platform?: string
  arch?: string
  osRelease?: string
  deviceSummary?: string
}

export type FeedbackDiagnosticsPayload = {
  runtimeLogTail?: string
  desktopLogTail?: string
  stateSnapshot?: Record<string, unknown>
}

export type FeedbackSubmitPayload = {
  source: typeof FEEDBACK_SOURCE
  category: FeedbackCategory
  summary: string
  description?: string
  clientContext?: FeedbackClientContext
  diagnostics?: FeedbackDiagnosticsPayload
}

export type FeedbackSubmitRequest = {
  category: FeedbackCategory
  summary: string
  description?: string
  includeDiagnostics: boolean
}

export type FeedbackErrorCode =
  | 'INVALID_REQUEST'
  | 'UNAUTHENTICATED'
  | 'ACCESS_DENIED'
  | 'RATE_LIMITED'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNAVAILABLE'

export type FeedbackSubmitResult =
  | {
      ok: true
      feedbackId: string
      reportCode: string
      createdAt: string
      hasDiagnostics: boolean
    }
  | {
      ok: false
      code: FeedbackErrorCode
      message: string
      retryAfterSec?: number
    }

export type DiagnosticsExportRequest = {
  category?: FeedbackCategory
  summary?: string
  description?: string
}

export type DiagnosticsExportResult =
  | {
      ok: true
      filePath: string
      fileName: string
      sizeBytes: number
    }
  | {
      ok: false
      canceled: true
    }
  | {
      ok: false
      canceled?: false
      code: 'EXPORT_WRITE_FAILED' | 'EXPORT_UNAVAILABLE'
      message: string
    }

export type DiagnosticsRevealRequest =
  | { target: 'logs_dir' }
  | { target: 'exported_file'; filePath: string }

export type DiagnosticsRevealResult =
  | { ok: true; target: 'logs_dir' | 'exported_file' }
  | { ok: false; code: 'PATH_NOT_ALLOWED' | 'REVEAL_FAILED'; message: string }

export type DiagnosticsExportBundle = {
  schemaVersion: 1
  exportedAt: string
  clientContext: FeedbackClientContext
  userNote: {
    category?: FeedbackCategory
    summary?: string
    description?: string
  }
  diagnostics: FeedbackDiagnosticsPayload
}

const FEEDBACK_CATEGORY_SET = new Set<string>(FEEDBACK_CATEGORIES)

export function isFeedbackCategory(value: unknown): value is FeedbackCategory {
  return typeof value === 'string' && FEEDBACK_CATEGORY_SET.has(value)
}

export function formatFeedbackErrorMessage(code: FeedbackErrorCode, retryAfterSec?: number): string {
  switch (code) {
    case 'RATE_LIMITED':
      return retryAfterSec && retryAfterSec > 0
        ? `提交过于频繁，请约 ${retryAfterSec} 秒后再试（也可先导出本地诊断包）。`
        : '提交过于频繁，请稍后再试（也可先导出本地诊断包）。'
    case 'UNAUTHENTICATED':
      return '当前未登录或登录状态已过期，请登录后重试，或先导出本地诊断包。'
    case 'ACCESS_DENIED':
      return '当前账号暂无提交权限，可先导出本地诊断包保存。'
    case 'INVALID_REQUEST':
      return '反馈内容格式有误，请检查标题和描述后重试。'
    case 'PAYLOAD_TOO_LARGE':
      return '诊断日志体积超出上限，请改用导出本地诊断包或取消附带日志后重试。'
    case 'UNAVAILABLE':
    default:
      return '上传失败，已保留你的描述，可重试或改用导出本地诊断包。'
  }
}
