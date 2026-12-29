type IntroAssetModule = typeof import('./introAssets')

const videos = new Map<string, HTMLVideoElement>()

// Reuse the primed element itself so decoder startup cannot race the first 3D frame.
export function getIntroVideo(url: string): HTMLVideoElement {
  const cachedVideo = videos.get(url)
  if (cachedVideo && !cachedVideo.error) return cachedVideo
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.setAttribute('aria-hidden', 'true')
  video.src = url
  videos.set(url, video)
  return video
}

let cached: IntroAssetModule | undefined
let loading: Promise<IntroAssetModule['introAssets']> | undefined

export function getCachedIntroAssets() {
  return cached?.introAssets
}

export function loadIntroAssets() {
  return loading ??= import('./introAssets').then(module => {
    cached = module
    if (typeof document !== 'undefined') {
      for (const { videoUrl } of Object.values(module.introAssets)) {
        if (videoUrl) getIntroVideo(videoUrl)
      }
    }
    return module.predecodeIntroPosters().then(() => module.introAssets)
  }).catch(error => {
    loading = undefined
    throw error
  })
}
