/** The memories table's vector width, as the tests write it. */
export const DIMS = 1536

/** A unit vector at `angle` radians in the first two dimensions: cosine distance 1 - cos(Δangle). */
export function vectorAt(angle: number): number[] {
  const v = new Array(DIMS).fill(0)
  v[0] = Math.cos(angle)
  v[1] = Math.sin(angle)
  return v
}
