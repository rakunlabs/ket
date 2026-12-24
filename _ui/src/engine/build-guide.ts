// The build guide as one printable HTML page: what to buy, what to make and
// the steps with a picture each.

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)

export interface GuideStep {
  title: string
  text?: string
  adds: string[]
  hardware: string[]
  image?: string
}

export function guideHtml(o: { title: string; intro?: string; buy: string[]; make: string[]; tools: string[]; steps: GuideStep[]; notes: string[] }): string {
  const list = (title: string, items: string[]) => (items.length ? `<section><h2>${title}</h2><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>` : '')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<style>
body{font:15px/1.5 "IBM Plex Sans",system-ui,sans-serif;color:#1b1c1a;background:#fff;max-width:900px;margin:0 auto;padding:24px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:17px;margin:20px 0 6px}ul{margin:0;padding-left:20px}
.lists{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:0 32px}
.step{display:grid;grid-template-columns:320px 1fr;gap:20px;border-top:1px solid #d5d6d0;padding:16px 0;break-inside:avoid}
.step img{width:320px;border:1px solid #d5d6d0}.step h3{margin:0 0 4px;font-size:16px}.step p{margin:0 0 8px;white-space:pre-line}
.adds{font-size:13px;color:#555}.note{font-size:13px;color:#555;border-top:1px solid #d5d6d0;padding-top:12px}
@media(max-width:640px){.step{grid-template-columns:1fr}.step img{width:100%}}
</style>
</head>
<body>
<h1>${esc(o.title)}</h1>
${o.intro ? `<p>${esc(o.intro)}</p>` : ''}
<div class="lists">${list('Buy', o.buy)}${list('Make', o.make)}${list('Tools', o.tools)}</div>
<h2>Steps</h2>
${o.steps.map((s, i) => `<div class="step">${s.image ? `<img src="${esc(s.image)}" alt="Step ${i + 1}">` : '<div></div>'}<div><h3>${i + 1}. ${esc(s.title)}</h3>${s.text ? `<p>${esc(s.text)}</p>` : ''}${s.adds.length ? `<div class="adds">Parts: ${esc(s.adds.join(', '))}</div>` : ''}${s.hardware.length ? `<div class="adds">Hardware: ${esc(s.hardware.join(', '))}</div>` : ''}</div></div>`).join('\n')}
${o.notes.length ? `<div class="note">${o.notes.map(esc).join('<br>')}</div>` : ''}
</body>
</html>
`
}
