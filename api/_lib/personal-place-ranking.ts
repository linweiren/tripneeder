export type PlaceCoordinates = { latitude: number; longitude: number }

export function rankPlacesByDistance<T>(
  places: readonly T[],
  origin: PlaceCoordinates,
  getLocation: (place: T) => PlaceCoordinates | null | undefined,
) {
  const validOrigin = isValidCoordinate(origin)
  return places
    .map((place, index) => {
      const location = getLocation(place)
      const validLocation = location && isValidCoordinate(location) ? location : null
      return {
        place,
        index,
        distanceMeters: validOrigin && validLocation ? distanceBetweenCoordinates(origin, validLocation) : null,
      }
    })
    .sort((left, right) => {
      if (left.distanceMeters === null) return right.distanceMeters === null ? left.index - right.index : 1
      if (right.distanceMeters === null) return -1
      return left.distanceMeters - right.distanceMeters || left.index - right.index
    })
}

export function distanceBetweenCoordinates(origin: PlaceCoordinates, destination: PlaceCoordinates) {
  const radians = (degrees: number) => degrees * (Math.PI / 180)
  const latitudeDelta = radians(destination.latitude - origin.latitude)
  const longitudeDelta = radians(destination.longitude - origin.longitude)
  const originLatitude = radians(origin.latitude)
  const destinationLatitude = radians(destination.latitude)
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(originLatitude) * Math.cos(destinationLatitude) * Math.sin(longitudeDelta / 2) ** 2
  const boundedHaversine = Math.max(0, Math.min(1, haversine))
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(boundedHaversine), Math.sqrt(1 - boundedHaversine))
}

function isValidCoordinate(point: PlaceCoordinates) {
  return Number.isFinite(point.latitude) && point.latitude >= -90 && point.latitude <= 90 &&
    Number.isFinite(point.longitude) && point.longitude >= -180 && point.longitude <= 180
}
