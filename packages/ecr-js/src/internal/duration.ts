/** `Math.Round(seconds)`: a half goes to the even neighbour, so 2.5 is 2 and 3.5 is 4. */
function roundHalfEven(seconds: number): number {
  const floor = Math.floor(seconds);
  const fraction = seconds - floor;
  if (fraction !== 0.5) return Math.round(seconds);
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * `45s`, `2m`, `1m 30s`.
 *
 * @internal Exposed as {@link EcrTerminal.formatDuration}.
 */
export function formatDuration(seconds: number): string {
  const total = roundHalfEven(seconds);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}
