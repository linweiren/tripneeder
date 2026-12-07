export const INITIAL_POINTS = 40
export const TRIP_GENERATION_COST = 20

export function getRemainingTripGenerations(balance: number): number {
  return Math.floor(balance / TRIP_GENERATION_COST)
}
