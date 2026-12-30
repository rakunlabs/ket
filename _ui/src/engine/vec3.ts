// Small 3D vector and rounding helpers shared by the engine, free of
// kernel imports so pure modules (motion, bricks, gears) can use them.

export type V3 = [number, number, number]

export const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
export const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const len3 = (a: V3) => Math.hypot(a[0], a[1], a[2])
/** The unit vector along a; the zero vector stays zero. */
export const norm3 = (a: V3): V3 => mul3(a, 1 / (len3(a) || 1))

/** v rounded to d decimals (default 3), without a negative zero. */
export const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d || 0

/** The point of a line (through origin along the unit axis) nearest to p. */
export const onLine = (p: [number, number, number], origin: [number, number, number], axis: [number, number, number]): [number, number, number] => add3(origin, mul3(axis, dot3(sub3(p, origin), axis)))
