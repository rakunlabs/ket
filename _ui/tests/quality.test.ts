// The realistic view's automatic quality: slow machines get a lower tier, the slowest at once.
import { expect, it } from 'vitest'

import { AutoQuality, type QualityTier } from '../src/lib/studio'

/** Tiers over time with frames of ms each. */
function play(a: AutoQuality, tier: QualityTier, ms: number, frames: number, from = 0) {
  const seen: QualityTier[] = []
  for (let i = 1; i <= frames; i++) {
    const t = a.next(tier, ms, from + i * ms)
    if (t) seen.push((tier = t))
  }
  return seen
}

it('steps down on slow frames, one tier at a time', () => {
  expect(play(new AutoQuality(), 'high', 40, 400)).toEqual(['medium', 'low'])
  expect(play(new AutoQuality(), 'high', 16, 400)).toEqual([])
  expect(play(new AutoQuality(), 'low', 8, 2000)).toEqual(['medium', 'high'])
})

it('goes to the lowest tier within a few frames when a frame takes most of a second', () => {
  expect(play(new AutoQuality(), 'high', 700, 5)).toEqual(['low'])
})

it('does not take one long gap or time in the background for slow frames', () => {
  const a = new AutoQuality()
  expect(a.next('high', 60_000, 60_000)).toBeUndefined()
  expect(play(a, 'high', 16, 300, 60_000)).toEqual([])
  a.next('high', 900, 70_000)
  a.reset()
  expect(play(a, 'high', 16, 300, 70_000)).toEqual([])
})
