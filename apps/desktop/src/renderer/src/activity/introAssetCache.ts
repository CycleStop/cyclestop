type IntroAssetModule = typeof import('./introAssets')

let cached: IntroAssetModule | undefined
let loading: Promise<IntroAssetModule['introAssets']> | undefined

export function getCachedIntroAssets() {
  return cached?.introAssets
}

/**
 * Loads and pre-decodes static still poster frames for the loading cover.
 * Intentionally avoids creating or preloading `<video>` elements on the 3D launch hot path
 * to prevent decoder/GPU queue contention with WebGPU pipeline compilation.
 */
export function loadIntroAssets() {
  return loading ??= import('./introAssets').then(module => {
    cached = module
    return module.predecodeIntroPosters().then(() => module.introAssets)
  }).catch(error => {
    loading = undefined
    throw error
  })
}
