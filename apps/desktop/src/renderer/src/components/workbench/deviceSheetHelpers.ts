import type { RuntimeStatus } from '../../api'

const IPC_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const MAC_USER_PATH_RE = /(\/Users\/)([^/\s"'\\]+)/g
const WIN_ESCAPED_USER_PATH_RE = /([A-Za-z]:\\\\Users\\\\)([^\\/\s"']+)/g
const WIN_USER_PATH_RE = /([A-Za-z]:\\Users\\)([^\\/\s"']+)/g
const INTERNAL_BRAND_RE = new RegExp(`\\bCycleStop[\\s-]${'Pi' + 'lot'}\\b`, 'gi')
const INTERNAL_CODENAME_RE = new RegExp(`\\b${'Pi' + 'lot'}\\b`, 'gi')

export function sanitizeDeviceErrorText(raw: string, maxLen = 140): string {
  const cleaned = raw
    .replace(IPC_PREFIX_RE, '')
    .replace(BEARER_RE, '$1 [已隐藏]')
    .replace(EMAIL_RE, '[已隐藏邮箱]')
    .replace(MAC_USER_PATH_RE, '$1[已隐藏]')
    .replace(WIN_ESCAPED_USER_PATH_RE, '$1[已隐藏]')
    .replace(WIN_USER_PATH_RE, '$1[已隐藏]')
    .replace(INTERNAL_BRAND_RE, 'CycleStop')
    .replace(INTERNAL_CODENAME_RE, '训练引擎')
    .replace(/\s+/g, ' ')
    .trim()

  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function tryExtractNativeErrorParts(raw: string): { code: string | null; message: string } {
  const stripped = raw.replace(IPC_PREFIX_RE, '').trim()
  if (stripped.startsWith('{') && stripped.endsWith('}')) {
    try {
      const parsed = JSON.parse(stripped) as { code?: unknown; message?: unknown }
      if (parsed && typeof parsed === 'object') {
        const code = typeof parsed.code === 'string' && parsed.code.trim() ? parsed.code.trim() : null
        const message = typeof parsed.message === 'string' && parsed.message.trim() ? parsed.message.trim() : stripped
        return { code, message }
      }
    } catch {
      // Fall through to raw message handling.
    }
  }
  return { code: null, message: stripped }
}

export function formatRuntimeStatusReason(
  status: RuntimeStatus,
  fallbackError?: string | null
): string | null {
  const code = typeof status.code === 'string' && status.code.trim() ? status.code.trim() : null
  const detail =
    typeof status.detail === 'string' && status.detail.trim()
      ? status.detail.trim()
      : typeof fallbackError === 'string' && fallbackError.trim()
        ? fallbackError.trim()
        : ''
  const combined = `${code ?? ''} ${detail}`.toLowerCase()

  if (!code && !detail) return null

  if (
    code === 'ERR_DLOPEN_FAILED' ||
    combined.includes('err_dlopen_failed') ||
    combined.includes('specified module could not be found') ||
    combined.includes('vcruntime')
  ) {
    if (combined.includes('addon missing')) {
      return '原生组件文件缺失（ERR_DLOPEN_FAILED），可能已被安全软件拦截或隔离'
    }
    return '原生组件加载失败（ERR_DLOPEN_FAILED），可能缺少系统运行库或被安全软件拦截'
  }

  if (
    code === 'MODULE_NOT_FOUND' ||
    code === 'ENOENT' ||
    combined.includes('addon missing') ||
    combined.includes('cannot find module')
  ) {
    return '原生组件文件缺失，可能已被安全软件拦截或隔离'
  }

  if (code === 'runtime_schema_incompatible' || combined.includes('runtime_schema_incompatible')) {
    return '本地训练引擎版本不兼容，请重启应用或重新安装最新版本'
  }

  if (code === 'RUNTIME_START_TIMEOUT' || combined.includes('readiness timeout')) {
    return '训练引擎启动超时，可能被安全软件扫描阻塞或系统繁忙'
  }

  const sanitizedDetail = detail ? sanitizeDeviceErrorText(detail, 120) : ''
  if (code && sanitizedDetail) {
    return sanitizedDetail.toUpperCase().startsWith(code.toUpperCase())
      ? sanitizedDetail
      : `${code}：${sanitizedDetail}`
  }
  return sanitizedDetail || code
}

export function resolveScanButtonDisabledTitle(params: {
  ready: boolean
  statusState: RuntimeStatus['state']
  blocked: boolean
  busy: boolean
  scanning: boolean
}): string | undefined {
  if (!params.ready) {
    if (params.statusState === 'starting') {
      return '训练引擎正在启动，请稍候几秒后再扫描'
    }
    return '训练引擎启动失败，请查看上方提示或反馈导出诊断日志'
  }
  if (params.blocked) {
    return '骑行进行中，暂不支持重新扫描附近设备'
  }
  if (params.scanning) {
    return '正在扫描附近设备，请稍候'
  }
  if (params.busy) {
    return '正在处理设备请求，请稍候'
  }
  return undefined
}

export function formatScanErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '')
  const { code, message } = tryExtractNativeErrorParts(raw)
  const combined = `${code ?? ''} ${message}`.toLowerCase()

  if (
    code === 'BLUETOOTH_ADAPTER_UNAVAILABLE' ||
    combined.includes('bluetooth_adapter_unavailable') ||
    combined.includes('poweredoff') ||
    combined.includes('powered off') ||
    combined.includes('bluetooth is off') ||
    combined.includes('no bluetooth adapter') ||
    combined.includes('adapter unavailable')
  ) {
    return '未检测到可用蓝牙适配器或系统蓝牙未开启，请打开电脑蓝牙后重试'
  }

  if (
    code === 'BLUETOOTH_PERMISSION_DENIED' ||
    combined.includes('unauthorized') ||
    combined.includes('permission denied') ||
    combined.includes('bluetooth permission')
  ) {
    return '缺少蓝牙访问权限，请在系统设置中允许 CycleStop 使用蓝牙后重试'
  }

  if (
    code === 'REQUEST_TIMEOUT' ||
    combined.includes('timeout') ||
    combined.includes('timed out')
  ) {
    return '扫描附近设备超时，请确认系统蓝牙已开启并重试'
  }

  if (code === 'SCAN_ALREADY_IN_PROGRESS' || combined.includes('scan_already_in_progress')) {
    return '蓝牙扫描正在进行中，请稍候'
  }

  if (combined.includes('runtime is not ready')) {
    return '训练引擎尚未就绪，请稍候几秒或反馈导出诊断日志'
  }

  const sanitized = sanitizeDeviceErrorText(message, 120)
  if (!sanitized) {
    return '扫描附近设备失败，请确认系统蓝牙已开启后重试'
  }
  return sanitized.startsWith('扫描失败') ? sanitized : `扫描失败：${sanitized}`
}
