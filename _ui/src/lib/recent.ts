// A small most-recently-used cache for display resources (textures, part
// models): module caches that only grow keep every look a long session
// ever showed.

export class Recent<V> {
  private map = new Map<string, V>()

  /** Keeps the max entries used last; drop frees what an evicted one holds. */
  constructor(
    private max: number,
    private drop?: (value: V) => void,
  ) {}

  get size() {
    return this.map.size
  }

  has(key: string): boolean {
    return this.map.has(key)
  }

  get(key: string): V | undefined {
    if (!this.map.has(key)) return undefined
    const value = this.map.get(key) as V
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }

  set(key: string, value: V) {
    this.map.delete(key)
    this.map.set(key, value)
    for (const [old, gone] of this.map) {
      if (this.map.size <= this.max) break
      this.map.delete(old)
      this.drop?.(gone)
    }
  }
}
