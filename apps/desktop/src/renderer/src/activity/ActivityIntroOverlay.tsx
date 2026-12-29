import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CatalogSegment } from '../../../shared/segmentContracts'
import type { ActivityViewMode } from './ActivityViewport'
import { hasOutdoorIntroProfile } from './worldSceneRegistry'
import { getCachedIntroAssets, getIntroVideo, loadIntroAssets } from './introAssetCache'

const FRAME_MS = 850
const TIMEOUT_MS = 8500
const FADE_MS = 450
const VIDEO_START_MS = 900
type IntroSegment = Pick<CatalogSegment, 'id'> & { geoAnchor: Pick<CatalogSegment['geoAnchor'], 'hasRealGeoPath'> }

export function introPresentation(segment: IntroSegment | null) {
  if (!segment) return { mode: 'indoor', badge: 'INDOOR WORKOUT · 结构化课程' } as const
  return hasOutdoorIntroProfile(segment.id) || segment.geoAnchor.hasRealGeoPath
    ? { mode: 'outdoor', badge: 'OUTDOOR SEGMENT · 虚拟赛道' } as const
    : { mode: 'indoor', badge: 'INDOOR CLIMB · 虚拟爬坡' } as const
}

export function introPlayback(videoUrl: string | null, videoFailed: boolean): 'video' | 'frames' {
  return videoUrl && !videoFailed ? 'video' : 'frames'
}

export function shouldRevealIntro(sequenceDone: boolean, skipped: boolean, activityMounted: boolean, sceneReady: boolean, timedOut: boolean): boolean {
  return timedOut || ((sequenceDone || skipped) && activityMounted && sceneReady)
}

export function startIntroVideo(host: HTMLDivElement, video: HTMLVideoElement, callbacks: {
  ready(): void
  failed(): void
  ended(): void
  progress(value: number): void
  canRetry(): boolean
}): () => void {
  let active = true
  let settled = false
  const ready = () => {
    if (!settled && video.readyState >= 2) callbacks.ready()
  }
  const failed = () => {
    if (!active || settled) return
    settled = true
    clearTimeout(watchdog)
    callbacks.failed()
  }
  const ended = () => {
    if (settled) return
    settled = true
    clearTimeout(watchdog)
    callbacks.ended()
  }
  const updateProgress = () => {
    if (settled) return
    if (video.currentTime > 0 && video.readyState >= 2) {
      clearTimeout(watchdog)
      ready()
    }
    if (Number.isFinite(video.duration) && video.duration > 0) callbacks.progress(video.currentTime / video.duration)
  }
  // A primed video may have a decoded frame and still never advance. The overall
  // curtain timeout is for scene loading, not for detecting unusable video.
  const watchdog = setTimeout(() => {
    if (video.readyState < 2 || video.currentTime <= 0) failed()
  }, VIDEO_START_MS)
  video.addEventListener('loadeddata', ready)
  video.addEventListener('playing', ready)
  video.addEventListener('error', failed)
  video.addEventListener('ended', ended)
  video.addEventListener('timeupdate', updateProgress)
  host.append(video)
  const play = async (retry: boolean): Promise<void> => {
    try {
      await video.play()
    } catch (error) {
      if (!active || settled) return
      // A preload interruption can reject one play request without a media error.
      if (retry && error instanceof Error && error.name === 'AbortError' && !video.error && callbacks.canRetry()) {
        void play(false)
      } else {
        failed()
      }
    }
  }
  if (video.error) failed()
  else {
    ready()
    void play(true)
  }
  return () => {
    active = false
    clearTimeout(watchdog)
    video.removeEventListener('loadeddata', ready)
    video.removeEventListener('playing', ready)
    video.removeEventListener('error', failed)
    video.removeEventListener('ended', ended)
    video.removeEventListener('timeupdate', updateProgress)
    video.pause()
    if (video.currentTime !== 0) video.currentTime = 0
    video.remove()
  }
}

export type IntroPresentation = {
  segment: IntroSegment | null
  title: string
  subtitle: string
}

export type IntroLaunch = {
  presentation: IntroPresentation
  activityMounted: boolean
  sceneReady: boolean
}

export function mountIntroView(launch: IntroLaunch | null, view: ActivityViewMode): IntroLaunch | null {
  return launch && view === '3d' ? { ...launch, activityMounted: true, sceneReady: false } : null
}

export type BeginIntro = (presentation: IntroPresentation) => () => void

// The abort runs before the drawer handles the error (including asynchronous catalog refresh).
export async function startWithIntro(start: () => Promise<void>, begin?: () => () => void) {
  const abort = begin?.()
  try {
    await start()
  } catch (error) {
    abort?.()
    throw error
  }
}

type Props = IntroPresentation & {
  activityMounted: boolean
  sceneReady: boolean
  escapeBlocked: boolean
  onDismiss(): void
}

export function ActivityIntroOverlay({ segment, title, subtitle, activityMounted, sceneReady, escapeBlocked, onDismiss }: Props) {
  const [assets, setAssets] = useState(getCachedIntroAssets)
  const [videoReady, setVideoReady] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const [sequenceDone, setSequenceDone] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const [timedOut, setTimedOut] = useState(false)
  const [beat, setBeat] = useState(0)
  const [videoProgress, setVideoProgress] = useState(0)
  const videoHost = useRef<HTMLDivElement>(null)
  const waitingRef = useRef(false)
  const { mode, badge } = introPresentation(segment)
  const media = assets?.[mode]
  const playback = media && introPlayback(media.videoUrl, videoFailed)
  const videoUrl = playback === 'video' ? media?.videoUrl : null
  const revealing = shouldRevealIntro(sequenceDone, skipped, activityMounted, sceneReady, timedOut)
  const waiting = skipped || sequenceDone || revealing

  useLayoutEffect(() => { waitingRef.current = waiting }, [waiting])

  useEffect(() => {
    let active = true
    void loadIntroAssets().then(introAssets => {
      if (active) setAssets(introAssets)
    }).catch(() => {
      if (active) setSequenceDone(true)
    })
    const timeout = setTimeout(() => setTimedOut(true), TIMEOUT_MS)
    return () => { active = false; clearTimeout(timeout) }
  }, [])

  useEffect(() => {
    if (playback !== 'frames' || waiting || !media) return
    const frameCount: number = media.frames.length
    if (frameCount === 0) {
      setSequenceDone(true)
      return
    }
    const timer = setTimeout(() => {
      if (beat + 1 >= frameCount) setSequenceDone(true)
      else setBeat(beat + 1)
    }, FRAME_MS)
    return () => clearTimeout(timer)
  }, [beat, media, playback, waiting])

  useLayoutEffect(() => {
    const host = videoHost.current
    if (!host || !videoUrl) return
    return startIntroVideo(host, getIntroVideo(videoUrl), {
      ready: () => setVideoReady(true),
      failed: () => setVideoFailed(true),
      ended: () => { setVideoProgress(1); setSequenceDone(true) },
      progress: setVideoProgress,
      canRetry: () => !waitingRef.current
    })
  }, [videoUrl])

  useEffect(() => {
    if (waiting) videoHost.current?.querySelector('video')?.pause()
  }, [waiting, videoUrl])

  useEffect(() => {
    if (!revealing) return
    const timer = setTimeout(onDismiss, FADE_MS)
    return () => clearTimeout(timer)
  }, [onDismiss, revealing])

  useEffect(() => {
    if (escapeBlocked || skipped || revealing) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat ||
        document.querySelector('dialog[open], [aria-modal="true"], #ride-settings')) return
      event.preventDefault()
      setSkipped(true)
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [escapeBlocked, revealing, skipped])

  return <div className="activity-intro" data-revealing={revealing} data-mode={mode} data-activity-mounted={activityMounted} data-scene-ready={sceneReady}>
    {media?.frames.map((url, index) => <img key={url} src={url} alt=""
      data-poster={index === 0 && playback === 'video' ? true : undefined}
      data-current={playback === 'frames' && beat === index} data-past={playback === 'frames' && beat > index}
      style={{ animationDuration: `${FRAME_MS}ms`, animationPlayState: skipped ? 'paused' : 'running' }} />)}
    {playback === 'video' && <div className="activity-intro__video" ref={videoHost} data-ready={videoReady} />}
    <div className="activity-intro__plate">
      <span>{badge}</span>
      <strong>{title}</strong>
      <small>{subtitle}</small>
      <div className="activity-intro__progress" aria-hidden="true">
        <i style={{ width: `${100 * (playback === 'video' ? videoProgress : playback === 'frames' && media
          ? ((media.frames.length as number) > 0 ? (beat + 1) / media.frames.length : 1) : 0)}%` }} />
      </div>
    </div>
    {!revealing && <button className="activity-intro__skip" type="button" disabled={skipped}
      onClick={() => setSkipped(true)}>{skipped ? '场景加载中…' : '跳过'}</button>}
  </div>
}
