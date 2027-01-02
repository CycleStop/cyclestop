import type { ReactNode } from 'react'
import { ThreeSceneLayer, type ThreeSceneLayerProps } from './ThreeSceneLayer'

export type ActivityViewMode = '2d' | '3d' | 'minimal'

export type ActivityViewportProps = {
  viewMode?: ActivityViewMode
  hudComposition?: string
  label: string
  safetyAlert: string | null
  alertAction?: ReactNode
  overlay?: ReactNode
  header: ReactNode
  hud: ReactNode
  render2d(): ReactNode
  renderMinimal?: () => ReactNode
  renderSceneSlot?: () => ReactNode
  threeScene?: ThreeSceneLayerProps
  assistant?: ReactNode
  timeline: ReactNode
  controls: ReactNode
}

/** Visual composition only. This layer never owns telemetry or sends commands. */
export function ActivityViewport({
  viewMode = '2d', hudComposition, label, safetyAlert, alertAction, overlay, header, hud, render2d, renderMinimal, renderSceneSlot, threeScene,
  assistant, timeline, controls
}: ActivityViewportProps) {
  if (viewMode === 'minimal' && renderMinimal) {
    return <main className="activity-page activity-page--minimal" aria-label={label} data-view-mode="minimal">
      {renderMinimal()}
    </main>
  }
  const scene = viewMode === '3d'
    ? renderSceneSlot?.() ?? (threeScene ? <ThreeSceneLayer {...threeScene} /> : null) : null
  return <main className="activity-page" aria-label={label} data-view-mode={scene ? '3d' : '2d'} data-hud-composition={hudComposition}>
    {safetyAlert && <div className="activity-alert-strip" role="alert"><span>{safetyAlert}</span>{alertAction}</div>}
    {header}
    <div className="activity-body">
      <div className="activity-view">
        {hud}
        {scene ?? render2d()}
      </div>
      <div className="activity-assistant-slot">{assistant}</div>
    </div>
    {overlay}
    {timeline}
    {controls}
  </main>
}
