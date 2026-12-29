const productionWeb = 'https://cyclestop.cloud'
const productionApi = 'https://api.cyclestop.cloud'
const developmentWeb = 'https://dev.cyclestop.cloud'
const developmentApi = 'https://api-dev.cyclestop.cloud'
const clientId = 'cyclestop-community-desktop'

// Selected by Vite --mode community-dev at build time only.
const development = import.meta.env.MODE === 'community-dev'
const apiOrigin = development ? developmentApi : productionApi
export const communityOAuth = {
  clientId,
  platformOrigin: development ? developmentWeb : productionWeb,
  apiOrigin,
  issuer: apiOrigin + '/oauth',
  resource: apiOrigin + '/community',
  disableDcr: true,
  community: true
} as const

export function communityScopes(upload: boolean) {
  return ['read:profile', 'read:workouts', ...(upload ? ['write:activities'] : [])]
}
