// Epoch seconds of chrono 0.4.45 DateTime::<Utc>::MIN_UTC and MAX_UTC.
export function isChronoCalendarSecond(second: bigint): boolean {
  return second >= -8_334_601_228_800n && second <= 8_210_266_876_799n;
}
