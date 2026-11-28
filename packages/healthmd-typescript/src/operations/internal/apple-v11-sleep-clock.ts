export function isSleepClockKey(key: string): boolean {
  return key === 'sleep_bedtime' || key === 'sleep_wake';
}

export function validSleepClockMinutes(minutes: number): boolean {
  return Number.isInteger(minutes) && minutes >= 0 && minutes < 1440 && !Object.is(minutes, -0);
}
