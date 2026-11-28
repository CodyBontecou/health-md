export function decodeAutomationScheduleClock(input: unknown): [hour: number, minute: number] | undefined {
  if (!Array.isArray(input) || input.length !== 2) return undefined;
  const [hour, minute] = input;
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59) return undefined;
  return [hour, minute];
}
