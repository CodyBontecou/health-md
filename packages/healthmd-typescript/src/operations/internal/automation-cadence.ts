/** A schedule begins at its anchor even when the current period is earlier. */
export function anchoredCadenceIndex(elapsedPeriods: number, stride: number): number {
  return Math.max(0, Math.floor(elapsedPeriods / stride));
}
