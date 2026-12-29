import type { Doc, Shape } from './doc'
import { arrow, clipPath, hatching, outline, paper, stroke, textLayout, type Look, type Pen } from './draw'
import { arrowEnds, bounds, penWidth, type Box } from './geometry'

const n = (v: number) => String(Math.round(v * 100) / 100)

/** Writes down what the canvas would draw. */
class Line implements Pen {
  d = ''
  moveTo(x: number, y: number) { this.d += `M${n(x)} ${n(y)}` }
  lineTo(x: number, y: number) { this.d += `L${n(x)} ${n(y)}` }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) { this.d += `Q${n(cx)} ${n(cy)} ${n(x)} ${n(y)}` }
  /** Only whole ones are needed. */
  ellipse(x: number, y: number, rx: number, ry: number) {
    const half = `A${n(rx)} ${n(ry)} 0 0 1 `
    this.d += `M${n(x - rx)} ${n(y)}${half}${n(x + rx)} ${n(y)}${half}${n(x - rx)} ${n(y)}`
  }
  closePath() { this.d += 'Z' }
}

/**
 * People write anything on a board, and an SVG is a document that can hold scripts.
 * So a text stays a text, and signs that XML does not allow are thrown away.
 */
export const safe = (text: string) => text
  .replace(/\t/g, ' ')
  .replace(/[\u0000-\u001f\u007f\ufffe\uffff]|\p{Cs}/gu, '')
  .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function words(ctx: CanvasRenderingContext2D, s: Shape, b: Box, color: string): string {
  const { size, lines, height } = textLayout(ctx, s, b)
  const left = s.kind === 'text'
  const top = left ? b.y : b.y + (b.h - height) / 2
  const x = n(left ? b.x : b.x + b.w / 2)
  const rows = lines.map((l, i) => (l.trim() ? `<tspan x="${x}" y="${n(top + (i + 0.5) * size * 1.12 + size * 0.3)}">${safe(l)}</tspan>` : ''))
  return `<text font-size="${size}" fill="${color}"${left ? '' : ' text-anchor="middle"'} xml:space="preserve">${rows.join('')}</text>`
}

/** The board as an SVG: it is sharp at any size and can be changed in a drawing program. */
export function svg(doc: Pick<Doc, 'get' | 'list'>, area: Box, look: Look, ctx: CanvasRenderingContext2D, fonts: string[] = []): string {
  let clips = 0
  const path = (line: Line, more: string) => `<path d="${line.d}" ${more}/>`
  const draw = (s: Shape): string => {
    const color = look.colors[s.color ?? 'ink']
    const pen = (width: number) => `stroke="${color}" stroke-width="${n(width)}"`
    const thin = pen(penWidth[s.size ?? 's'] * 0.8)
    if (s.kind === 'pen') return path(stroke(new Line(), s.points ?? []), `${pen(penWidth[s.size ?? 'm'])} transform="translate(${n(s.x ?? 0)} ${n(s.y ?? 0)})"`)
    if (s.kind === 'arrow') return path(arrow(new Line(), s, ...arrowEnds(s, doc)), thin)
    const b = bounds(s, doc)
    let out = ''
    if (s.kind === 'note') out = path(paper(new Line(), b), `fill="${look.notes[s.color ?? 'yellow']}" filter="url(#shadow)"`)
    else if (s.kind !== 'text') {
      if (s.filled) {
        const id = `c${++clips}`
        out = `<clipPath id="${id}">${path(clipPath(new Line(), s, b), '')}</clipPath>`
          + path(hatching(new Line(), s, b), `stroke="${color}" stroke-width="2.4" opacity=".45" clip-path="url(#${id})"`)
      }
      out += path(outline(new Line(), s, b), thin)
    }
    return s.text ? out + words(ctx, s, b, s.kind === 'note' ? look.noteInk : color) : out
  }
  const names = fonts.map((_, i) => `Doska${i}`)
  const faces = fonts.map((data, i) => `@font-face{font-family:${names[i]};src:url(${data})}`).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${[area.x, area.y, area.w, area.h].map(n).join(' ')}" width="${n(area.w)}" height="${n(area.h)}">`
    + `<defs><style>${faces}</style><filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="4" stdDeviation="5" flood-color="#0a191e" flood-opacity=".28"/></filter></defs>`
    + `<rect x="${n(area.x)}" y="${n(area.y)}" width="100%" height="100%" fill="${look.board}"/>`
    + `<g fill="none" stroke-linecap="round" stroke-linejoin="round" font-family="${[...names, 'Neucha', 'cursive'].join(', ')}">\n${doc.list().map(draw).join('\n')}\n</g></svg>\n`
}
