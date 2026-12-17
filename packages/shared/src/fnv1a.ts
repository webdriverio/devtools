/** 32-bit FNV-1a: its starting value, and one step folding a byte or code unit into the hash. */
export const FNV1A_OFFSET = 0x811c9dc5

export function fnv1aStep(hash: number, unit: number): number {
  return Math.imul(hash ^ unit, 0x01000193) >>> 0
}
