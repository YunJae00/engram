const ALLOWED = {
  svg: ['xmlns', 'viewBox'],
  defs: [],
  linearGradient: ['id', 'x1', 'y1', 'x2', 'y2', 'gradientUnits'],
  radialGradient: ['id', 'cx', 'cy', 'r', 'gradientUnits'],
  stop: ['offset', 'stop-color', 'stop-opacity'],
  rect: ['id', 'x', 'y', 'width', 'height', 'rx', 'fill', 'fill-opacity', 'transform'],
  circle: ['cx', 'cy', 'r', 'fill', 'fill-opacity'],
  polygon: ['points', 'fill', 'fill-opacity'],
  path: ['d', 'fill', 'fill-opacity'],
}

const SEGMENTS = 24
const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, Z: 0 }

function pathPoints(d) {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? []
  const points = []
  let x = 0, y = 0, cx = 0, cy = 0, command = '', at = 0
  const take = (n) => {
    const values = tokens.slice(at, at + n).map(Number)
    if (values.length !== n || !values.every(Number.isFinite)) throw new Error('svg-raster: bad d on path')
    at += n
    return values
  }
  const curve = (x1, y1, x2, y2, ex, ey) => {
    for (let i = 1; i <= SEGMENTS; i++) {
      const t = i / SEGMENTS, u = 1 - t
      points.push(u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey)
    }
    cx = x2; cy = y2; x = ex; y = ey
  }
  while (at < tokens.length) {
    if (/[A-Za-z]/.test(tokens[at])) command = tokens[at++]
    if (!(command in ARGS)) throw new Error(`svg-raster: unsupported path command ${command}`)
    const [a, b, c, e, f, g] = take(ARGS[command])
    if (command === 'M' || command === 'L') { x = a; y = b; cx = x; cy = y; points.push(x, y); if (command === 'M') command = 'L' }
    else if (command === 'H') { x = a; cx = x; cy = y; points.push(x, y) }
    else if (command === 'V') { y = a; cx = x; cy = y; points.push(x, y) }
    else if (command === 'C') curve(a, b, c, e, f, g)
    else if (command === 'S') curve(2 * x - cx, 2 * y - cy, a, b, c, e)
    else if (command === 'Q') curve(x + (2 / 3) * (a - x), y + (2 / 3) * (b - y), c + (2 / 3) * (a - c), e + (2 / 3) * (b - e), c, e)
    else if (at < tokens.length && !/[A-Za-z]/.test(tokens[at])) throw new Error('svg-raster: bad d on path')
  }
  if (points.length < 6) throw new Error('svg-raster: bad d on path')
  return points
}

function rotation(value, element) {
  if (value === undefined) return undefined
  const found = /^rotate\((-?[\d.]+) (-?[\d.]+) (-?[\d.]+)\)$/.exec(value)
  if (!found) throw new Error(`svg-raster: unsupported transform on ${element}`)
  const [angle, x, y] = found.slice(1).map(Number)
  return { cos: Math.cos((angle * Math.PI) / 180), sin: Math.sin((angle * Math.PI) / 180), x, y }
}

function num(attrs, name, element, fallback) {
  if (attrs[name] === undefined && fallback !== undefined) return fallback
  const value = Number(attrs[name])
  if (attrs[name] === undefined || attrs[name].trim() === '' || !Number.isFinite(value)) throw new Error(`svg-raster: bad ${name} on ${element}`)
  return value
}

function hex(value, element) {
  if (!/^#[0-9a-fA-F]{6}$/.test(value ?? '')) throw new Error(`svg-raster: bad color on ${element}`)
  return [1, 3, 5].map((at) => Number.parseInt(value.slice(at, at + 2), 16))
}

function parse(svgText) {
  const gradients = new Map()
  const shapes = []
  let size = 0
  let gradient = null
  const rest = svgText.replace(/<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g, (_, close, name, raw) => {
    if (!(name in ALLOWED)) throw new Error(`svg-raster: unsupported <${name}>`)
    if (close) {
      if (name.endsWith('Gradient')) gradient = null
      return ''
    }
    const attrs = {}
    for (const [, key, value] of raw.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      if (!ALLOWED[name].includes(key)) throw new Error(`svg-raster: unsupported attribute ${key} on ${name}`)
      attrs[key] = value
    }
    if (name === 'svg') {
      const box = (attrs.viewBox ?? '').trim().split(/\s+/).map(Number)
      if (box.length !== 4 || box[0] !== 0 || box[1] !== 0 || !(box[2] > 0) || box[2] !== box[3]) throw new Error('svg-raster: viewBox must be "0 0 N N"')
      size = box[2]
    } else if (name.endsWith('Gradient')) {
      if (attrs.gradientUnits !== 'userSpaceOnUse' || !attrs.id) throw new Error(`svg-raster: ${name} needs an id and gradientUnits="userSpaceOnUse"`)
      gradient = name === 'radialGradient'
        ? { radial: true, cx: num(attrs, 'cx', name), cy: num(attrs, 'cy', name), r: num(attrs, 'r', name), stops: [] }
        : { radial: false, x1: num(attrs, 'x1', name), y1: num(attrs, 'y1', name), x2: num(attrs, 'x2', name), y2: num(attrs, 'y2', name), stops: [] }
      gradients.set(attrs.id, gradient)
    } else if (name === 'stop') {
      if (!gradient) throw new Error('svg-raster: stop outside a gradient')
      gradient.stops.push([num(attrs, 'offset', name), ...hex(attrs['stop-color'], name), num(attrs, 'stop-opacity', name, 1)])
    } else if (name === 'rect' || name === 'circle' || name === 'polygon' || name === 'path') {
      const url = /^url\(#([\w-]+)\)$/.exec(attrs.fill ?? '')
      const paint = url ? url[1] : hex(attrs.fill, name)
      const points = name === 'path' ? pathPoints(attrs.d ?? '') : (attrs.points ?? '').trim().split(/[\s,]+/).map(Number)
      if (name === 'polygon' && (points.length < 6 || points.length % 2 || !points.every(Number.isFinite))) throw new Error('svg-raster: bad points on polygon')
      const shape = name === 'circle'
        ? { cx: num(attrs, 'cx', name), cy: num(attrs, 'cy', name), r: num(attrs, 'r', name) }
        : name === 'polygon' || name === 'path'
        ? { points, box: [0, 1].flatMap((axis) => { const along = points.filter((_, at) => at % 2 === axis); return [Math.min(...along), Math.max(...along)] }) }
        : { x: num(attrs, 'x', name, 0), y: num(attrs, 'y', name, 0), w: num(attrs, 'width', name), h: num(attrs, 'height', name), rx: num(attrs, 'rx', name, 0), turn: rotation(attrs.transform, name) }
      shapes.push({ ...shape, id: attrs.id, paint, opacity: num(attrs, 'fill-opacity', name, 1) })
    }
    return ''
  })
  if (rest.trim() !== '') throw new Error('svg-raster: unsupported content')
  if (!size) throw new Error('svg-raster: missing <svg viewBox>')
  for (const shape of shapes) {
    if (typeof shape.paint !== 'string') continue
    const found = gradients.get(shape.paint)
    if (!found || found.stops.length < 2) throw new Error(`svg-raster: unknown gradient ${shape.paint}`)
    shape.paint = found
  }
  const body = shapes.find((shape) => shape.id === 'body' && shape.w !== undefined && !shape.turn)
  if (!body || shapes[0] !== body) throw new Error('svg-raster: the first shape must be <rect id="body">')
  return { size, shapes }
}

function inside(shape, x, y) {
  if (shape.points) {
    const p = shape.points, [x0, x1, y0, y1] = shape.box
    if (x < x0 || x > x1 || y < y0 || y > y1) return false
    let odd = false
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      if ((p[i + 1] > y) !== (p[j + 1] > y) && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) odd = !odd
    }
    return odd
  }
  if (shape.r !== undefined) return (x - shape.cx) ** 2 + (y - shape.cy) ** 2 <= shape.r * shape.r
  if (shape.turn) {
    const { cos, sin, x: ox, y: oy } = shape.turn, dx = x - ox, dy = y - oy
    x = ox + dx * cos + dy * sin
    y = oy - dx * sin + dy * cos
  }
  const hw = shape.w / 2, hh = shape.h / 2
  const dx = Math.abs(x - shape.x - hw), dy = Math.abs(y - shape.y - hh)
  if (dx > hw || dy > hh) return false
  const ix = hw - shape.rx, iy = hh - shape.rx
  return dx <= ix || dy <= iy || (dx - ix) ** 2 + (dy - iy) ** 2 <= shape.rx * shape.rx
}

const rgba = [0, 0, 0, 0]
function paintAt(paint, x, y) {
  if (Array.isArray(paint)) { rgba[0] = paint[0]; rgba[1] = paint[1]; rgba[2] = paint[2]; rgba[3] = 1; return }
  let t
  if (paint.radial) t = Math.sqrt((x - paint.cx) ** 2 + (y - paint.cy) ** 2) / paint.r
  else {
    const dx = paint.x2 - paint.x1, dy = paint.y2 - paint.y1
    t = ((x - paint.x1) * dx + (y - paint.y1) * dy) / (dx * dx + dy * dy)
  }
  const stops = paint.stops
  let k = 1
  while (k < stops.length - 1 && t > stops[k][0]) k++
  const a = stops[k - 1], b = stops[k]
  const f = b[0] === a[0] ? 1 : Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])))
  for (let c = 0; c < 4; c++) rgba[c] = a[c + 1] + (b[c + 1] - a[c + 1]) * f
}

export function rasterize(svgText, px = 1024, ss = 2) {
  const { size, shapes } = parse(svgText)
  const body = shapes[0]
  const data = Buffer.alloc(px * px * 4)
  const step = size / (px * ss)
  for (let oy = 0; oy < px; oy++) {
    for (let ox = 0; ox < px; ox++) {
      let r = 0, g = 0, b = 0, n = 0
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (ox * ss + sx + 0.5) * step, y = (oy * ss + sy + 0.5) * step
          if (!inside(body, x, y)) continue
          let cr = 0, cg = 0, cb = 0
          for (const shape of shapes) {
            if (!inside(shape, x, y)) continue
            paintAt(shape.paint, x, y)
            const a = rgba[3] * shape.opacity
            cr += (rgba[0] - cr) * a; cg += (rgba[1] - cg) * a; cb += (rgba[2] - cb) * a
          }
          r += cr; g += cg; b += cb; n++
        }
      }
      if (n === 0) continue
      const o = (oy * px + ox) * 4
      data[o] = Math.round(r / n); data[o + 1] = Math.round(g / n); data[o + 2] = Math.round(b / n)
      data[o + 3] = Math.round((n * 255) / (ss * ss))
    }
  }
  return { width: px, height: px, data }
}
