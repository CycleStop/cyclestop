import type { EmbeddedWebStatus, EmbeddedWebTab } from '../../../../shared/contracts'
import { isEmbeddedWorkbenchTab, type WorkbenchTab } from './workbenchTypes'

export type EmbeddedTarget = {
  tab: EmbeddedWebTab
  subPath?: string
}

export type TrainingUploadRefreshAction = 'reload_now' | 'mark_pending'

function isTrainingDataTab(tab: WorkbenchTab | EmbeddedWebTab | null | undefined): boolean {
  return tab === 'calendar' || tab === 'activities' || tab === 'performance' || tab === 'training'
}

/**
 * Decides whether a confirmed FIT upload should trigger an immediate reload of
 * the currently mounted embedded training/activities/performance WebContentsView,
 * or defer reload until the user next enters one of those tabs.
 */
export function decideTrainingRefreshOnUpload(params: {
  activeTab: WorkbenchTab
  online: boolean
  embeddedBlocked: boolean
  embeddedStatus: EmbeddedWebStatus
}): TrainingUploadRefreshAction {
  const mounted =
    isTrainingDataTab(params.activeTab) &&
    params.online &&
    !params.embeddedBlocked &&
    isTrainingDataTab(params.embeddedStatus.tab) &&
    (params.embeddedStatus.state === 'ready' || params.embeddedStatus.state === 'loading')

  return mounted ? 'reload_now' : 'mark_pending'
}

/**
 * Decides whether entering an embedded tab should consume a pending training
 * refresh flag and whether an explicit reload() is required after show().
 *
 * When show() itself will navigate to a fresh URL (different tab, different
 * subPath, or recovering from idle/offline/error), we consume the pending flag
 * without calling reload() to avoid double loads and loops.
 */
export function decideTrainingRefreshOnShow(params: {
  pendingRefresh: boolean
  activeTab: EmbeddedWebTab
  subPath?: string
  prevTarget: EmbeddedTarget | null
  prevStatus: EmbeddedWebStatus
}): { consumePending: boolean; shouldReload: boolean } {
  if (!params.pendingRefresh || !isTrainingDataTab(params.activeTab)) {
    return { consumePending: false, shouldReload: false }
  }

  const willNavigateFresh =
    params.prevStatus.state === 'idle' ||
    params.prevStatus.state === 'offline' ||
    params.prevStatus.state === 'error' ||
    params.prevStatus.tab !== params.activeTab ||
    !params.prevTarget ||
    params.prevTarget.tab !== params.activeTab ||
    params.prevTarget.subPath !== params.subPath

  return {
    consumePending: true,
    shouldReload: !willNavigateFresh
  }
}

export function shouldShowEmbeddedRefreshButton(params: {
  activeTab: WorkbenchTab
  isActivityActive: boolean
  showResult?: boolean
}): boolean {
  return isEmbeddedWorkbenchTab(params.activeTab) && !params.isActivityActive && !params.showResult
}

export function isEmbeddedRefreshShortcut(event: {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === 'r'
  )
}
