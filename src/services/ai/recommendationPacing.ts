export type RecommendedStopCountRange = { minimum: number; maximum: number }

export function getRecommendedStopCountRange(scheduleCapacityMinutes: number | null): RecommendedStopCountRange {
  if (scheduleCapacityMinutes === null || !Number.isFinite(scheduleCapacityMinutes) || scheduleCapacityMinutes <= 0) {
    return { minimum: 2, maximum: 3 }
  }

  // Use a range as a soft pacing target. The route, opening hours, meal windows,
  // and actual visit lengths remain the hard constraints.
  if (scheduleCapacityMinutes <= 80) return { minimum: 1, maximum: 1 }
  if (scheduleCapacityMinutes > 16 * 60) return { minimum: 6, maximum: 8 }
  if (scheduleCapacityMinutes > 12 * 60) return { minimum: 5, maximum: 7 }
  if (scheduleCapacityMinutes > 8 * 60) return { minimum: 4, maximum: 6 }
  if (scheduleCapacityMinutes > 4 * 60) return { minimum: 3, maximum: 5 }
  if (scheduleCapacityMinutes > 80) return { minimum: 2, maximum: 3 }

  return { minimum: 2, maximum: 3 }
}

export function getMinimumRecommendedStopCount(scheduleCapacityMinutes: number | null) {
  return getRecommendedStopCountRange(scheduleCapacityMinutes).minimum
}
