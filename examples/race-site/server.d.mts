export interface RaceSite {
  url: string
  stop: () => Promise<void>
}

export const DEFAULT_RACE_PORT: number

export function startRaceSite(port?: number): Promise<RaceSite>
