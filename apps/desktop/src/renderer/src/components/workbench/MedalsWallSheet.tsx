import { useEffect, useState } from 'react'
import type { SceneBadgeId } from '../../assets/design-v2/sceneVisualRegistry'
import { SceneBadge } from './SceneBadge'
import { getSceneBadgeInfo, SCENE_METADATA, SCENE_ORDER } from './workbenchTypes'
import { IconX } from './WorkbenchIcons'

export type MedalsWallFilter = 'all' | 'earned' | 'locked'

export type MedalsWallSheetProps = {
  open: boolean
  earnedScenes: ReadonlySet<string>
  onClose(): void
  onSelectScene(sceneId: SceneBadgeId): void
}

export function MedalsWallSheet({
  open,
  earnedScenes,
  onClose,
  onSelectScene
}: MedalsWallSheetProps) {
  const [filter, setFilter] = useState<MedalsWallFilter>('all')

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const earnedCount = SCENE_ORDER.filter(id => earnedScenes.has(id)).length
  const lockedCount = SCENE_ORDER.length - earnedCount

  const visibleScenes = SCENE_ORDER.filter(sceneId => {
    const isEarned = earnedScenes.has(sceneId)
    if (filter === 'earned') return isEarned
    if (filter === 'locked') return !isEarned
    return true
  })

  return (
    <div
      className="cs-sheet-backdrop cs-medals-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="赛段完赛勋章墙"
      data-testid="medals-wall-sheet"
      onClick={onClose}
    >
      <div className="cs-medals-sheet" onClick={e => e.stopPropagation()}>
        <header className="cs-medals-sheet__head">
          <div className="cs-medals-sheet__title-group">
            <strong>赛段勋章总览</strong>
            <span data-testid="medals-wall-summary">
              已点亮 {earnedCount} / {SCENE_ORDER.length} 枚完赛勋章
            </span>
          </div>

          <div className="cs-medals-sheet__controls">
            <div className="wb-view-toggle" role="tablist" aria-label="勋章筛选">
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'all'}
                className={filter === 'all' ? 'wb-view-btn wb-view-btn--on' : 'wb-view-btn'}
                onClick={() => setFilter('all')}
                data-testid="medals-filter-all"
              >
                全部 ({SCENE_ORDER.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'earned'}
                className={filter === 'earned' ? 'wb-view-btn wb-view-btn--on' : 'wb-view-btn'}
                onClick={() => setFilter('earned')}
                data-testid="medals-filter-earned"
              >
                已点亮 ({earnedCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'locked'}
                className={filter === 'locked' ? 'wb-view-btn wb-view-btn--on' : 'wb-view-btn'}
                onClick={() => setFilter('locked')}
                data-testid="medals-filter-locked"
              >
                待解锁 ({lockedCount})
              </button>
            </div>

            <button
              type="button"
              className="wb-icon-btn"
              onClick={onClose}
              aria-label="关闭勋章墙"
              data-testid="medals-wall-close"
            >
              <IconX size={15} />
            </button>
          </div>
        </header>

        <div className="cs-medals-sheet__body">
          {visibleScenes.length > 0 ? (
            <div className="cs-medals-grid" data-testid="medals-wall-grid">
              {visibleScenes.map(sceneId => {
                const meta = SCENE_METADATA[sceneId]
                const badge = getSceneBadgeInfo(sceneId)
                const earned = earnedScenes.has(sceneId)
                return (
                  <button
                    key={sceneId}
                    type="button"
                    className={earned ? 'cs-medal-card is-earned' : 'cs-medal-card'}
                    onClick={() => {
                      onClose()
                      onSelectScene(sceneId)
                    }}
                    data-testid={`medal-sheet-item-${sceneId}`}
                  >
                    <SceneBadge sceneId={sceneId} size={116} variant="medal" locked={!earned} />
                    <div className="cs-medal-card__name">{meta.fullName}</div>
                    <div className="cs-medal-card__meta">{badge.topInscription}</div>
                    <span className={earned ? 'cs-medal-card__status is-earned' : 'cs-medal-card__status'}>
                      {earned ? '✦ 已点亮' : '待挑战解锁'}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="cs-medals-empty" data-testid="medals-wall-empty">
              {filter === 'earned'
                ? '尚未点亮任何赛段勋章，完成一座风景赛段即可解锁首枚勋章。'
                : '恭喜！全部 10 枚完赛勋章均已点亮。'}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
