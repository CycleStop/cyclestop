import { parseDesktopEndRequest, requireCurrentGeneration, type DesktopEndRequest } from './ipcValidation'

export function createEndFallbackHandler<T>(options: {
  currentGenerationId: () => string
  execute: (request: DesktopEndRequest) => Promise<T>
}): (value: unknown) => Promise<T> {
  return async (value: unknown): Promise<T> => {
    const request = parseDesktopEndRequest(value)
    requireCurrentGeneration(request.runtimeGenerationId, options.currentGenerationId())
    return options.execute(request)
  }
}
