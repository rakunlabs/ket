import { expect, it } from 'vitest'

import { Recent } from '../src/lib/recent'

it('keeps the entries used last and frees the ones it drops', () => {
  const dropped: string[] = []
  const cache = new Recent<string>(2, (v) => dropped.push(v))
  cache.set('a', 'A')
  cache.set('b', 'B')
  expect(cache.get('a')).toBe('A')
  cache.set('c', 'C')
  expect(dropped).toEqual(['B'])
  expect(cache.has('b')).toBe(false)
  expect(cache.get('a')).toBe('A')
  // Replacing a key is not an eviction.
  cache.set('a', 'A2')
  expect(dropped).toEqual(['B'])
  expect(cache.size).toBe(2)
})
