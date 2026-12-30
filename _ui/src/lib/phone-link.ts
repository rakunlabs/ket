// The AR page's address as a phone can open it, and its QR code.

import { encode } from 'uqr'

const LOCAL = /^(localhost|.*\.localhost|127\..*|\[::1\]|0\.0\.0\.0)$/

/**
 * Ket opened as localhost is out of reach for a phone: the public URL of the
 * settings (it is in mcp_url) is used then. Without one there is no address.
 */
export function phoneLink(arURL: string, mcpURL?: string): { url?: string; https: boolean } {
  let u = new URL(arURL)
  if (LOCAL.test(u.hostname) && mcpURL) u = new URL(mcpURL.replace(/\/mcp$/, '') + u.pathname.slice(u.pathname.indexOf('/share/')))
  return LOCAL.test(u.hostname) ? { https: false } : { url: u.href, https: u.protocol === 'https:' }
}

/** A QR code as an SVG path of 1 × 1 modules, with the quiet zone scanners need. */
export function qrPath(text: string): { size: number; d: string } {
  const { data, size } = encode(text, { ecc: 'M', border: 4 })
  return { size, d: data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('') }
}
