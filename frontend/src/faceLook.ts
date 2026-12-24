import * as THREE from 'three'

/*
 * The facecap model ships one grey 1024² colour atlas shared by the head,
 * eyes and teeth. This module paints a new 2048² colour atlas in UV space (so
 * every painted feature deforms with the morph targets), keeps the small
 * crevice shading of the original atlas through a high-pass, gives skin, eyes
 * and teeth their own materials, and adds short hair in the skin shader from
 * the rest-pose position. Geometry and animation are left alone.
 */

const SIZE = 2048
const mx = (x: number) => 2047.5 - x // the face is mirrored about this column

type Pt = [number, number]
type RGB = [number, number, number]

// Atlas regions, found per texel from the mesh UVs.
const SKIN = 1
const MOUTH = 2
const TEETH = 3
const EYE = 4

// Eye opening in the head mesh (left side of the atlas, 2048 px, v down).
const EYE_HOLE: Pt[] = [
  [843, 1338], [830, 1333], [815, 1330], [802, 1329], [786, 1330], [775, 1333], [766, 1338],
  [761, 1342], [757, 1348], [756, 1353], [756, 1357], [756, 1359], [759, 1364], [763, 1369],
  [768, 1374], [777, 1379], [788, 1384], [803, 1384], [818, 1383], [832, 1377], [843, 1371],
  [851, 1364], [854, 1355], [851, 1347],
]

// Islands of the eyeball meshes (left eye; the right eye sits at +EYE_DX).
// The cap's rim (r 122) joins the ring's inner edge (r0 48).
const EYE_DX = 1638.5
const CAP = { x: 205, y: 1904.5, r: 122 } // iris and the sclera around it
const RING = { x: 205, y: 1239, r0: 48, r1: 164 } // sclera out to the eye corners
const BACK = { x: 205, y: 1587, r: 164 } // back of the eyeball, never visible
const IRIS = 84
const PUPIL = 29
const SCLERA: RGB = [222, 207, 192]

const TEETH_RECTS = [
  [8, 145, 290, 1060],
  [1716, 88, 2030, 1020],
]

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rgba = (r: number, g: number, b: number, a = 1) => `rgba(${r},${g},${b},${a})`
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}

// Catmull-Rom through the points, sampled n times.
function spline(pts: Pt[], n: number): Pt[] {
  const out: Pt[] = []
  const at = (i: number) => pts[Math.max(0, Math.min(pts.length - 1, i))]
  for (let k = 0; k <= n; k++) {
    const f = (k / n) * (pts.length - 1)
    const i = Math.min(Math.floor(f), pts.length - 2)
    const t = f - i
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    const c = (a: number, b: number, c2: number, d: number) =>
      0.5 * (2 * b + (-a + c2) * t + (2 * a - 5 * b + 4 * c2 - d) * t * t + (-a + 3 * b - 3 * c2 + d) * t * t * t)
    out.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])])
  }
  return out
}

function tracePath(g: CanvasRenderingContext2D, pts: Pt[], close = true) {
  g.beginPath()
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)))
  if (close) g.closePath()
}

// Draws a blurred copy of whatever `draw` fills or strokes, through the shadow
// of an off-canvas shape (works in every browser, unlike ctx.filter).
function soft(g: CanvasRenderingContext2D, blur: number, color: string, draw: () => void) {
  const OFF = 8192
  g.save()
  g.shadowColor = color
  g.shadowBlur = blur
  g.shadowOffsetX = OFF
  g.translate(-OFF, 0)
  g.fillStyle = '#000'
  g.strokeStyle = '#000'
  g.lineCap = 'round'
  g.lineJoin = 'round'
  draw()
  g.restore()
}

function blob(g: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, color: RGB, alpha: number) {
  g.save()
  g.translate(x, y)
  g.scale(1, ry / rx)
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, rx)
  gr.addColorStop(0, rgba(...color, alpha))
  gr.addColorStop(0.55, rgba(...color, alpha * 0.55))
  gr.addColorStop(1, rgba(...color, 0))
  g.fillStyle = gr
  g.fillRect(-rx, -rx, rx * 2, rx * 2)
  g.restore()
}

// Upper and lower lid arcs of an eye opening, each from the inner corner out.
function lidArcs(hole: Pt[], innerIsMaxX: boolean) {
  let iMin = 0
  let iMax = 0
  hole.forEach(([x], i) => {
    if (x < hole[iMin][0]) iMin = i
    if (x > hole[iMax][0]) iMax = i
  })
  const walk = (from: number, to: number) => {
    const out: Pt[] = []
    for (let i = from; ; i = (i + 1) % hole.length) {
      out.push(hole[i])
      if (i === to) break
    }
    return out
  }
  const a = walk(iMin, iMax)
  const b = walk(iMax, iMin).reverse()
  const meanY = (p: Pt[]) => p.reduce((s, q) => s + q[1], 0) / p.length
  let [upper, lower] = meanY(a) < meanY(b) ? [a, b] : [b, a]
  if (innerIsMaxX) {
    upper = upper.slice().reverse()
    lower = lower.slice().reverse()
  }
  return { upper, lower }
}

// Lifts an arc away from the lid margin; zero at the corners.
const liftArc = (arc: Pt[], dy: number): Pt[] =>
  arc.map(([x, y], i) => [x, y - dy * Math.pow(Math.sin((Math.PI * i) / (arc.length - 1)), 0.7)])

function paintSkin(g: CanvasRenderingContext2D, rand: () => number) {
  g.fillStyle = '#b8835f'
  g.fillRect(0, 0, SIZE, SIZE)

  // Tone map of a real face: lighter, yellower forehead; warmer middle;
  // rosier cheeks, nose and chin.
  blob(g, 1024, 1120, 340, 160, [200, 152, 110], 0.3)
  blob(g, 1024, 1560, 420, 330, [196, 128, 98], 0.16)
  for (const x of [700, mx(700)]) blob(g, x, 1490, 125, 90, [198, 104, 86], 0.2)
  blob(g, 1024, 1522, 52, 44, [198, 104, 86], 0.16)
  blob(g, 1024, 1890, 95, 60, [194, 112, 92], 0.1)

  // Low-frequency mottling so the skin is not one flat colour.
  for (let i = 0; i < 140; i++) {
    const x = 440 + rand() * 1170
    const y = 990 + rand() * 1020
    const r = 18 + rand() * 60
    const warm = rand() < 0.5
    blob(g, x, y, r, r * (0.7 + rand() * 0.6), warm ? [190, 110, 92] : [208, 166, 118], 0.05 + rand() * 0.05)
  }
  for (let i = 0; i < 90; i++) {
    const x = 1000 + rand() * 710
    const y = 30 + rand() * 1080
    const r = 30 + rand() * 80
    blob(g, x, y, r, r, rand() < 0.5 ? [190, 116, 96] : [208, 166, 122], 0.05 + rand() * 0.04)
  }
  // Ears (on the scalp island): a little deeper and rosier, as ears are, so
  // they do not catch the key light paler than the face.
  for (const y of [190, 950]) blob(g, 1462, y, 120, 120, [160, 96, 74], 0.42)
}

function paintEyeArea(g: CanvasRenderingContext2D, flip: boolean) {
  const X = (x: number) => (flip ? mx(x) : x)
  const hole = EYE_HOLE.map(([x, y]): Pt => [X(x), y])
  const { upper, lower } = lidArcs(hole, !flip)

  // Under-eye: lift the tired look a little.
  soft(g, 16, rgba(226, 184, 152, 0.18), () => {
    g.beginPath()
    g.ellipse(X(808), 1412, 54, 14, 0, 0, Math.PI * 2)
    g.fill()
  })

  // Upper lid: soft warm shading up to a faint crease.
  const crease = liftArc(upper, 30)
  soft(g, 12, rgba(124, 74, 56, 0.18), () => {
    tracePath(g, [...upper, ...crease.slice().reverse()])
    g.fill()
  })
  soft(g, 6, rgba(96, 58, 44, 0.2), () => {
    tracePath(g, crease, false)
    g.lineWidth = 4
    g.stroke()
  })

  // Lash line: dark and soft on the upper lid, lighter on the lower one.
  soft(g, 6, rgba(40, 24, 18, 0.5), () => {
    tracePath(g, upper, false)
    g.lineWidth = 12
    g.stroke()
  })
  g.save()
  g.lineCap = 'round'
  for (let i = 0; i < upper.length - 1; i++) {
    const t = i / (upper.length - 2)
    g.strokeStyle = rgba(30, 18, 13, 0.5 + 0.35 * Math.sin(Math.PI * Math.min(1, t * 1.2)))
    g.lineWidth = 5 + 4 * t
    g.beginPath()
    g.moveTo(...upper[i])
    g.lineTo(...upper[i + 1])
    g.stroke()
  }
  g.restore()
  // Lower-lid margin a touch deeper, so it does not flash pale under the
  // closed lid when blinking.
  soft(g, 5, rgba(150, 92, 76, 0.3), () => {
    g.translate(0, 8)
    tracePath(g, lower, false)
    g.lineWidth = 12
    g.stroke()
  })
  // Waterline: the wet, pinker rim of the lower lid.
  soft(g, 3, rgba(176, 108, 98, 0.5), () => {
    tracePath(g, lower, false)
    g.lineWidth = 6
    g.stroke()
  })
  soft(g, 4, rgba(60, 36, 28, 0.32), () => {
    tracePath(g, lower.slice(2), false)
    g.lineWidth = 5
    g.stroke()
  })
}

function paintBrow(g: CanvasRenderingContext2D, flip: boolean, rand: () => number) {
  const X = (x: number) => (flip ? mx(x) : x)
  // Centre line from the inner head to the tail, with its thickness.
  const ctrl: [number, number, number][] = [
    [960, 1202, 20],
    [915, 1194, 25],
    [860, 1187, 24],
    [800, 1184, 20],
    [748, 1191, 14],
    [704, 1205, 6],
  ]
  const centre = spline(ctrl.map(([x, y]) => [X(x), y]), 60)
  const thick = spline(ctrl.map(([, , t], i) => [i, t]), 60).map(([, t]) => t)
  const normal = centre.map((_, i) => {
    const a = centre[Math.max(0, i - 1)]
    const b = centre[Math.min(centre.length - 1, i + 1)]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const n: Pt = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l]
    return n[1] > 0 ? ([-n[0], -n[1]] as Pt) : n // always pointing up
  })
  const edge = (s: number) =>
    centre.map(([x, y], i): Pt => [x + normal[i][0] * thick[i] * s, y + normal[i][1] * thick[i] * s])

  // A light tint under the hairs so the brow reads as one shape.
  soft(g, 10, rgba(84, 56, 40, 0.16), () => {
    tracePath(g, [...edge(0.55), ...edge(-0.42).reverse()])
    g.fill()
  })

  g.save()
  g.lineCap = 'round'
  const out = flip ? 1 : -1 // x direction from the inner head to the tail
  for (let k = 0; k < 1150; k++) {
    const t = Math.pow(rand(), 1.1)
    const i = Math.round(t * (centre.length - 1))
    const s = rand() - 0.45
    const [cx, cy] = centre[i]
    const px = cx + normal[i][0] * thick[i] * s + (rand() - 0.5) * 3
    const py = cy + normal[i][1] * thick[i] * s + (rand() - 0.5) * 3
    // Hairs point up at the head, sweep outwards along the body and dip at the
    // tail; lower hairs lean up and upper hairs lean down so they meet.
    const head = t < 0.12
    const up = head ? 1 : t < 0.4 ? 1 - ((t - 0.12) / 0.28) * 0.85 : 0.15 - (t - 0.4) * 0.55
    const tilt = -s * 0.6
    let dx = out * (head ? 0.35 : 1)
    let dy = -(up + tilt * (head ? 0.3 : 1))
    const l = Math.hypot(dx, dy)
    dx /= l
    dy /= l
    const len = (head ? 9 : 15) * (1 - t * 0.35) * (0.7 + rand() * 0.6)
    const edgeFade = clamp01(1 - Math.pow(Math.abs(s - 0.05) / 0.5, 2))
    const tailFade = t > 0.8 ? 1 - ((t - 0.8) / 0.2) * 0.6 : 1
    const headFade = head ? 0.75 : 1
    const a = (0.18 + rand() * 0.27) * edgeFade * tailFade * headFade
    const shade = 40 + Math.floor(rand() * 32)
    g.strokeStyle = rgba(shade + 12, Math.floor(shade * 0.74), Math.floor(shade * 0.54), a)
    g.lineWidth = 1 + rand() * 0.9
    g.beginPath()
    g.moveTo(px, py)
    g.quadraticCurveTo(px + dx * len * 0.5 + dy * 1.5 * out, py + dy * len * 0.5, px + dx * len, py + dy * len)
    g.stroke()
  }
  g.restore()
}

function paintLips(g: CanvasRenderingContext2D) {
  const half: Pt[] = [
    [884, 1679],
    [906, 1664],
    [936, 1648],
    [968, 1636],
    [996, 1628],
    [1011, 1629],
  ]
  const lowerHalf: Pt[] = [
    [884, 1679],
    [905, 1698],
    [938, 1721],
    [980, 1738],
    [1024.5, 1745],
  ]
  const upper = spline([...half, [1024.5, 1635], ...half.slice().reverse().map(([x, y]): Pt => [mx(x), y])], 80)
  const lower = spline([...lowerHalf, ...lowerHalf.slice(0, -1).reverse().map(([x, y]): Pt => [mx(x), y])], 80)

  soft(g, 7, rgba(170, 100, 88, 0.8), () => {
    tracePath(g, [...upper, ...lower.slice().reverse()])
    g.fill()
  })
  // Upper lip a touch deeper; lower lip a touch lighter in the middle.
  soft(g, 14, rgba(150, 82, 72, 0.22), () => {
    tracePath(g, [...upper, [1100, 1670], [949, 1670]])
    g.fill()
  })
  blob(g, 1024.5, 1712, 70, 18, [204, 140, 122], 0.3)
  // Wetter, darker inner lip near the mouth opening.
  soft(g, 8, rgba(128, 64, 58, 0.45), () => {
    g.beginPath()
    g.ellipse(1024.5, 1686, 92, 24, 0, 0, Math.PI * 2)
    g.fill()
  })
  for (const x of [890, mx(890)]) blob(g, x, 1679, 12, 8, [92, 52, 46], 0.32)
}

function paintTeeth(g: CanvasRenderingContext2D) {
  for (const [a, b, c, d] of TEETH_RECTS) {
    const gr = g.createLinearGradient(0, b, 0, d)
    gr.addColorStop(0, '#e6dcc8')
    gr.addColorStop(0.45, '#d9cdb5')
    gr.addColorStop(1, '#b3a286')
    g.fillStyle = gr
    g.fillRect(a, b, c - a, d - b)
  }
}

// Sclera base and the iris; lid shading and corner tint are added per texel.
function paintEye(g: CanvasRenderingContext2D, dx: number, rand: () => number) {
  g.fillStyle = rgba(...SCLERA)
  for (const [x, y, r] of [
    [BACK.x, BACK.y, BACK.r],
    [RING.x, RING.y, RING.r1],
    [CAP.x, CAP.y, CAP.r],
  ]) {
    g.beginPath()
    g.arc(x + dx, y, r + 6, 0, Math.PI * 2)
    g.fill()
  }
  // A few faint vessels towards the corners.
  g.save()
  g.lineCap = 'round'
  for (let i = 0; i < 26; i++) {
    const x = RING.x + dx
    const a = rand() * Math.PI * 2
    const r0 = RING.r1 - 4
    const r1 = RING.r0 + 44 + rand() * 40
    const b = a + (rand() - 0.5) * 0.25
    g.strokeStyle = rgba(178, 84, 80, 0.06 + rand() * 0.07)
    g.lineWidth = 0.8 + rand() * 0.9
    g.beginPath()
    g.moveTo(x + Math.cos(a) * r0, RING.y + Math.sin(a) * r0)
    g.quadraticCurveTo(
      x + Math.cos(b) * (r0 + r1) * 0.5,
      RING.y + Math.sin(b) * (r0 + r1) * 0.5,
      x + Math.cos(a) * r1,
      RING.y + Math.sin(a) * r1,
    )
    g.stroke()
  }
  g.restore()

  const cx = CAP.x + dx
  const cy = CAP.y
  {
    const gr = g.createRadialGradient(cx, cy, PUPIL - 2, cx, cy, IRIS)
    gr.addColorStop(0, '#7a4e26')
    gr.addColorStop(0.25, '#6a4220')
    gr.addColorStop(0.6, '#4b2d15')
    gr.addColorStop(0.86, '#33200f')
    gr.addColorStop(1, '#1d130b')
    g.fillStyle = gr
    g.beginPath()
    g.arc(cx, cy, IRIS, 0, Math.PI * 2)
    g.fill()
  }
  // Radial fibres, light and dark, and a warm collarette round the pupil.
  g.save()
  g.beginPath()
  g.arc(cx, cy, IRIS - 1, 0, Math.PI * 2)
  g.clip()
  g.lineCap = 'round'
  for (let i = 0; i < 420; i++) {
    const a = rand() * Math.PI * 2
    const r0 = PUPIL + rand() * 12
    const r1 = r0 + 18 + rand() * (IRIS - r0 - 14)
    const light = rand() < 0.55
    g.strokeStyle = light ? rgba(168, 116, 62, 0.16 + rand() * 0.16) : rgba(28, 16, 8, 0.18 + rand() * 0.2)
    g.lineWidth = 1 + rand() * 1.6
    const wob = (rand() - 0.5) * 0.08
    g.beginPath()
    g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
    g.quadraticCurveTo(
      cx + Math.cos(a + wob) * (r0 + r1) * 0.5,
      cy + Math.sin(a + wob) * (r0 + r1) * 0.5,
      cx + Math.cos(a + wob * 0.5) * r1,
      cy + Math.sin(a + wob * 0.5) * r1,
    )
    g.stroke()
  }
  g.strokeStyle = rgba(170, 112, 52, 0.35)
  g.lineWidth = 7
  g.beginPath()
  for (let k = 0; k <= 48; k++) {
    const a = (k / 48) * Math.PI * 2
    const r = PUPIL + 15 + Math.sin(a * 7) * 2.5 + Math.sin(a * 13) * 1.5
    if (k) g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r)
    else g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r)
  }
  g.stroke()
  g.restore()

  soft(g, 5, rgba(20, 13, 9, 0.8), () => {
    g.beginPath()
    g.arc(cx, cy, IRIS - 3, 0, Math.PI * 2)
    g.lineWidth = 8
    g.stroke()
  })
  soft(g, 2, rgba(8, 6, 5, 1), () => {
    g.beginPath()
    g.arc(cx, cy, PUPIL, 0, Math.PI * 2)
    g.fill()
  })
}

function paintAtlas() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  const rand = rng(20251224)
  paintSkin(g, rand)
  paintEyeArea(g, false)
  paintEyeArea(g, true)
  paintBrow(g, false, rand)
  paintBrow(g, true, rand)
  paintLips(g)
  paintTeeth(g)
  paintEye(g, 0, rand)
  paintEye(g, EYE_DX, rand)
  const image = g.getImageData(0, 0, SIZE, SIZE)
  canvas.width = canvas.height = 0 // release the canvas; we keep the pixels
  return image
}

// Roughness (green channel): lips and mouth wetter, brows drier.
function paintRoughness(): HTMLCanvasElement {
  const S = 512
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = S
  const g = canvas.getContext('2d')!
  const grey = (v: number) => {
    const c = Math.round(v * 255)
    return rgba(c, c, c)
  }
  g.fillStyle = grey(0.7)
  g.fillRect(0, 0, S, S)
  g.save()
  g.scale(S / SIZE, S / SIZE)
  blob(g, 1024, 1150, 210, 110, [150, 150, 150], 0.6) // forehead
  blob(g, 1024, 1470, 60, 130, [135, 135, 135], 0.8) // nose
  for (const x of [830, mx(830)]) blob(g, x, 1195, 150, 50, [195, 195, 195], 0.9) // brows
  g.fillStyle = grey(0.4)
  g.beginPath()
  g.ellipse(1024.5, 1688, 150, 62, 0, 0, Math.PI * 2)
  g.fill()
  g.fillStyle = grey(0.32)
  g.fillRect(300, 470, 570, 615) // mouth interior
  g.fillStyle = grey(0.28)
  for (const [a, b, c, d] of TEETH_RECTS) g.fillRect(a, b, c - a, d - b)
  // Eyes: roughness 0.2 in green; red is the clearcoat mask, strong on the
  // cornea and weak on the sclera so the white does not mirror the room.
  for (const dx of [0, EYE_DX]) {
    g.fillStyle = 'rgb(70,51,51)'
    g.fillRect(20 + dx, 1060, 370, 980)
    const cornea = g.createRadialGradient(CAP.x + dx, CAP.y, IRIS, CAP.x + dx, CAP.y, IRIS + 16)
    cornea.addColorStop(0, 'rgb(255,51,51)')
    cornea.addColorStop(1, 'rgb(70,51,51)')
    g.fillStyle = cornea
    g.beginPath()
    g.arc(CAP.x + dx, CAP.y, IRIS + 16, 0, Math.PI * 2)
    g.fill()
  }
  g.restore()
  return canvas
}

// Fills a triangle (with a small margin) into the region map. Skin wins over
// other regions where islands touch.
function raster(R: Uint8Array, ax: number, ay: number, bx: number, by: number, cx: number, cy: number, code: number) {
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  if (area === 0) return
  const s = area > 0 ? 1 : -1
  const lab = Math.hypot(bx - ax, by - ay) || 1
  const lbc = Math.hypot(cx - bx, cy - by) || 1
  const lca = Math.hypot(ax - cx, ay - cy) || 1
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 1))
  const x1 = Math.min(SIZE - 1, Math.ceil(Math.max(ax, bx, cx) + 1))
  const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 1))
  const y1 = Math.min(SIZE - 1, Math.ceil(Math.max(ay, by, cy) + 1))
  const m = -0.75
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5
      if ((s * ((bx - ax) * (py - ay) - (by - ay) * (px - ax))) / lab < m) continue
      if ((s * ((cx - bx) * (py - by) - (cy - by) * (px - bx))) / lbc < m) continue
      if ((s * ((ax - cx) * (py - cy) - (ay - cy) * (px - cx))) / lca < m) continue
      const i = y * SIZE + x
      if (code === SKIN || R[i] === 0) R[i] = code
    }
  }
}

// Which part of the model each atlas texel belongs to. The head mesh holds the
// skin, the mouth interior and the lower teeth as separate UV islands.
function regionMap(meshes: THREE.Mesh[], map: THREE.Texture) {
  map.updateMatrix()
  const e = map.matrix.elements
  const R = new Uint8Array(SIZE * SIZE)
  for (const mesh of meshes) {
    const geo = mesh.geometry
    const uv = geo.getAttribute('uv')
    if (!uv) continue
    const n = uv.count
    const px = new Float32Array(n)
    const py = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const u = uv.getX(i)
      const v = uv.getY(i)
      px[i] = (e[0] * u + e[3] * v + e[6]) * SIZE
      py[i] = (e[1] * u + e[4] * v + e[7]) * SIZE
    }
    const index = geo.index
    const vert = (k: number) => (index ? index.getX(k) : k)
    const count = index ? index.count : n

    let codeOf: (v: number) => number
    if (mesh.morphTargetDictionary) {
      const parent = new Int32Array(n)
      for (let i = 0; i < n; i++) parent[i] = i
      const find = (a: number) => {
        while (parent[a] !== a) a = parent[a] = parent[parent[a]]
        return a
      }
      for (let k = 0; k + 2 < count; k += 3) {
        const a = find(vert(k))
        parent[find(vert(k + 1))] = a
        parent[find(vert(k + 2))] = a
      }
      const box = new Map<number, number[]>()
      for (let i = 0; i < n; i++) {
        const r = find(i)
        const b = box.get(r) ?? [Infinity, Infinity, -Infinity, -Infinity]
        b[0] = Math.min(b[0], px[i])
        b[1] = Math.min(b[1], py[i])
        b[2] = Math.max(b[2], px[i])
        b[3] = Math.max(b[3], py[i])
        box.set(r, b)
      }
      const cls = new Map<number, number>()
      for (const [r, [x0, y0, x1, y1]] of box) {
        const mouth = x0 >= 290 && x1 <= 880 && y0 >= 460 && y1 <= 1090
        cls.set(r, x1 < 300 ? TEETH : mouth ? MOUTH : SKIN)
      }
      codeOf = (v) => cls.get(find(v)) ?? SKIN
    } else {
      const name = `${mesh.name} ${mesh.parent?.name ?? ''}`.toLowerCase()
      const c = name.includes('eye') ? EYE : name.includes('teeth') || name.includes('tooth') ? TEETH : SKIN
      codeOf = () => c
    }
    for (let k = 0; k + 2 < count; k += 3) {
      const a = vert(k)
      const b = vert(k + 1)
      const c = vert(k + 2)
      raster(R, px[a], py[a], px[b], py[b], px[c], py[c], codeOf(a))
    }
  }
  return R
}

function boxBlur(src: Float32Array, S: number, r: number, passes: number) {
  const a = Float32Array.from(src)
  const b = new Float32Array(src.length)
  const inv = 1 / (2 * r + 1)
  const at = (v: number) => (v < 0 ? 0 : v >= S ? S - 1 : v)
  for (let pass = 0; pass < passes; pass++) {
    for (let y = 0; y < S; y++) {
      const o = y * S
      let acc = 0
      for (let i = -r; i <= r; i++) acc += a[o + at(i)]
      for (let x = 0; x < S; x++) {
        b[o + x] = acc * inv
        acc += a[o + at(x + r + 1)] - a[o + at(x - r)]
      }
    }
    for (let x = 0; x < S; x++) {
      let acc = 0
      for (let i = -r; i <= r; i++) acc += b[at(i) * S + x]
      for (let y = 0; y < S; y++) {
        a[y * S + x] = acc * inv
        acc += b[at(y + r + 1) * S + x] - b[at(y - r) * S + x]
      }
    }
  }
  return a
}

// Reads the original atlas back from the GPU and returns its luminance and a
// high-pass of it: crevices, nostrils and the lip line, without the broad
// darkening round the eye sockets. Returns null if the read-back fails.
function readDetail(renderer: THREE.WebGLRenderer, map: THREE.Texture, region: Uint8Array) {
  const img = map.image as { width?: number; height?: number } | undefined
  const S = img?.width && img.width === img.height && img.width <= SIZE ? img.width : 1024
  const k = SIZE / S
  const rt = new THREE.WebGLRenderTarget(S, S, { depthBuffer: false })
  const geo = new THREE.PlaneGeometry(2, 2)
  const mat = new THREE.ShaderMaterial({
    uniforms: { tMap: { value: map } },
    vertexShader:
      'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader:
      'uniform sampler2D tMap; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tMap, vUv).rgb, 1.0); }',
    depthTest: false,
    depthWrite: false,
  })
  const quad = new THREE.Mesh(geo, mat)
  quad.frustumCulled = false
  const pixels = new Uint8Array(S * S * 4)
  const prev = renderer.getRenderTarget()
  try {
    renderer.setRenderTarget(rt)
    renderer.render(quad, new THREE.OrthographicCamera())
    renderer.readRenderTargetPixels(rt, 0, 0, S, S, pixels)
  } finally {
    renderer.setRenderTarget(prev)
    rt.dispose()
    geo.dispose()
    mat.dispose()
  }

  const n = S * S
  const lum = new Float32Array(n)
  const mask = new Float32Array(n)
  let sum = 0
  let cover = 0
  let teethSum = 0
  let teethCount = 0
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x
      const reg = region[Math.floor(y * k) * SIZE + Math.floor(x * k)]
      const l = (0.3 * pixels[i * 4] + 0.59 * pixels[i * 4 + 1] + 0.11 * pixels[i * 4 + 2]) / 255
      lum[i] = l
      // Only skin feeds the blur, so other islands next to it in the atlas
      // cannot lighten or darken its edges.
      const m = reg === SKIN ? 1 : 0
      mask[i] = m
      sum += l * m
      cover += m
      if (reg === TEETH) {
        teethSum += l
        teethCount++
      }
    }
  }
  if (cover < n * 0.05 || sum / cover < 0.05) return null

  // A light blur first: the compressed atlas is blocky at the texel level.
  const clean = boxBlur(lum, S, 1, 1)
  const lm = new Float32Array(n)
  for (let i = 0; i < n; i++) lm[i] = clean[i] * mask[i]
  const r = Math.max(2, Math.round(S / 96))
  const bl = boxBlur(lm, S, r, 3)
  const bm = boxBlur(mask, S, r, 3)
  const high = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const base = bm[i] > 0.02 ? bl[i] / bm[i] : clean[i]
    high[i] = base > 0.02 ? clean[i] / base : 1
  }
  return { size: S, high, lum: clean, teeth: teethCount ? teethSum / teethCount : 0.5 }
}

// Per-texel pass: region colours, the original's detail, and the eye shading.
function finish(
  data: Uint8ClampedArray,
  region: Uint8Array,
  detail: ReturnType<typeof readDetail>,
) {
  const S = detail?.size ?? 1
  const k = S / SIZE
  const sample = (arr: Float32Array, X: number, Y: number) => {
    const fx = Math.min(S - 1.001, Math.max(0, (X + 0.5) * k - 0.5))
    const fy = Math.min(S - 1.001, Math.max(0, (Y + 0.5) * k - 0.5))
    const x0 = fx | 0
    const y0 = fy | 0
    const tx = fx - x0
    const ty = fy - y0
    const i = y0 * S + x0
    return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - ty) + (arr[i + S] * (1 - tx) + arr[i + S + 1] * tx) * ty
  }
  const grain = (x: number, y: number) => {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263)
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296
  }
  const MOUTH_RGB: RGB = [142, 66, 60]

  for (let Y = 0; Y < SIZE; Y++) {
    for (let X = 0; X < SIZE; X++) {
      const reg = region[Y * SIZE + X]
      const o = (Y * SIZE + X) * 4
      let fr = 1
      let fg = 1
      let fb = 1
      if (reg === EYE) {
        // Eyeball coordinates: rho runs from the front (0) to the eye corners
        // (1), continuous across the cap and ring islands; u is across the
        // eye and v upwards, both in screen terms.
        const dx = X < 1024 ? 0 : EYE_DX
        let rho = 1.2
        let cx = 0
        let cy = 0
        let iris = false
        if (Y > 1765) {
          const d = Math.hypot(X - CAP.x - dx, Y - CAP.y)
          rho = (d / CAP.r) * 0.42
          ;[cx, cy] = d > 1 ? [(X - CAP.x - dx) / d, (CAP.y - Y) / d] : [0, 0]
          iris = d < IRIS + 6
        } else if (Y < 1415) {
          const d = Math.hypot(X - RING.x - dx, Y - RING.y)
          rho = 0.42 + clamp01((d - RING.r0) / (RING.r1 - RING.r0)) * 0.58
          ;[cx, cy] = d > 1 ? [(X - RING.x - dx) / d, (RING.y - Y) / d] : [0, 0]
        }
        const u = rho * cx
        const v = rho * cy
        // Measured outline of the open eye in these coordinates. The upper
        // lid and lashes shade the eyeball below them; the lower lid a little.
        const top = 0.34 - 0.4 * u * u
        const bottom = -0.21 + 0.3 * u * u
        const shade =
          (1 - 0.5 * (1 - smooth(0, 0.15, top - v))) *
          (1 - 0.18 * (1 - smooth(0, 0.08, v - bottom))) *
          (1 - 0.22 * smooth(0.45, 0.9, Math.abs(u)))
        const t = iris ? 0 : smooth(0.5, 0.95, Math.abs(u))
        fr = shade * (1 - 0.02 * t)
        fg = shade * (1 - 0.1 * t)
        fb = shade * (1 - 0.12 * t)
      } else if (reg === MOUTH) {
        const f = detail ? Math.min(1.1, sample(detail.lum, X, Y) / 0.62) : 1
        data[o] = MOUTH_RGB[0] * f
        data[o + 1] = MOUTH_RGB[1] * f
        data[o + 2] = MOUTH_RGB[2] * f
        continue
      } else if (reg && detail) {
        const f =
          reg === TEETH
            ? Math.pow(Math.min(1.4, Math.max(0.5, sample(detail.lum, X, Y) / detail.teeth)), 0.6)
            : Math.pow(Math.min(1.35, Math.max(0.45, sample(detail.high, X, Y))), 0.85) * (0.985 + 0.03 * grain(X, Y))
        fr = fg = fb = f
      }
      data[o] *= fr
      data[o + 1] *= fg
      data[o + 2] *= fb
    }
  }
}

// Short, dark hair from the rest-pose position, so it stays put on the skin
// whatever the morphs do and has no UV seams.
function addHair(mat: THREE.MeshPhysicalMaterial, geo: THREE.BufferGeometry) {
  const box = new THREE.Box3().setFromBufferAttribute(geo.getAttribute('position') as THREE.BufferAttribute)
  const size = box.getSize(new THREE.Vector3())
  // Centre of the skull in plan, top of the head in height. In this model's
  // raw positions x is across, y is towards the face and z is downwards.
  const centre = new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y + size.y * 0.45, box.min.z)
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHairCentre = { value: centre }
    shader.uniforms.uHairSize = { value: size }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HAIR_GLSL}`)
      .replace('#include <map_fragment>', '#include <map_fragment>\nfloat hairM = hairMask(diffuseColor.rgb);')
      // Halve the studio environment's sharp reflections on the skin; they
      // show as pale patches on the forehead.
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#ifdef RE_IndirectSpecular\nradiance *= 0.55;\n#endif')
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
material.roughness = mix(material.roughness, 0.62, hairM);
#ifdef USE_SHEEN
material.sheenColor *= 1.0 - hairM;
#endif`,
      )
  }
  mat.customProgramCacheKey = () => 'face-hair-1'
}

const HAIR_GLSL = /* glsl */ `
uniform vec3 uHairCentre;
uniform vec3 uHairSize;
varying vec3 vRest;
float hairHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float hairNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hairHash(i), hairHash(i + vec3(1, 0, 0)), f.x), mix(hairHash(i + vec3(0, 1, 0)), hairHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hairHash(i + vec3(0, 0, 1)), hairHash(i + vec3(1, 0, 1)), f.x), mix(hairHash(i + vec3(0, 1, 1)), hairHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
// Hairline height (0 = top of the head, 1 = bottom) by angle from the front.
float hairLine(float a) {
  if (a < 0.45) return mix(0.185, 0.175, a / 0.45);
  if (a < 0.70) return mix(0.175, 0.205, (a - 0.45) / 0.25);
  if (a < 0.95) return mix(0.205, 0.33, (a - 0.70) / 0.25);
  if (a < 1.20) return mix(0.33, 0.46, (a - 0.95) / 0.25);
  if (a < 1.35) return 0.46;
  if (a < 1.50) return mix(0.46, 0.40, (a - 1.35) / 0.15);
  if (a < 1.90) return mix(0.40, 0.42, (a - 1.50) / 0.40);
  if (a < 2.30) return mix(0.42, 0.65, (a - 1.90) / 0.40);
  return 0.65;
}
float hairMask(inout vec3 col) {
  vec3 d = vRest - uHairCentre;
  float a = abs(atan(d.x, d.y));
  float h = d.z / uHairSize.z;
  float wobble = hairNoise(vRest * 0.004) - 0.5;
  float fine = hairNoise(vRest * 0.06);
  float line = hairLine(a) + wobble * 0.012 + (fine - 0.5) * 0.006;
  float m = 1.0 - smoothstep(line - 0.02, line + 0.012, h);
  float density = m * (0.84 + 0.16 * fine);
  vec3 hair = vec3(0.020, 0.0135, 0.010) * (0.7 + 0.6 * fine);
  col = mix(col, hair, density);
  return m;
}
`

// The cornea's reflection of a soft box up and to the left of the camera. A
// punctual light would only make a sub-pixel highlight on so small and smooth
// a surface; this follows the eye's real normals, so it moves correctly when
// the head turns.
function addCatchlight(mat: THREE.MeshPhysicalMaterial) {
  const dir = new THREE.Vector3(-0.18, 0.06, 1).normalize()
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCatchDir = { value: dir }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uCatchDir;')
      // The sclera is wet but not a mirror: soften the base layer's
      // reflection of the room.
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#ifdef RE_IndirectSpecular\nradiance *= 0.4;\n#endif')
      .replace(
        '#include <opaque_fragment>',
        `{
  vec3 catchDir = normalize((viewMatrix * vec4(uCatchDir, 0.0)).xyz);
  float catchAmount = smoothstep(0.989, 0.997, dot(reflect(-geometryViewDir, normal), catchDir));
  outgoingLight += vec3(1.0, 0.97, 0.93) * catchAmount * 2.0;
}
#include <opaque_fragment>`,
      )
  }
  mat.customProgramCacheKey = () => 'face-catchlight-2'
}

/** Key and rim light that go with the painted look. Returns a remover. */
export function addFaceLights(scene: THREE.Scene): () => void {
  const key = new THREE.DirectionalLight(0xfff0e2, 2.2)
  key.position.set(-1.5, 1.8, 3)
  const rim = new THREE.DirectionalLight(0xe6eeff, 0.9)
  rim.position.set(2.5, 1.2, -2)
  scene.add(key, rim)
  // Less fill from the environment, so the key light can model the face.
  const environmentIntensity = scene.environmentIntensity
  scene.environmentIntensity = 0.7
  return () => {
    scene.remove(key, rim)
    scene.environmentIntensity = environmentIntensity
    key.dispose()
    rim.dispose()
  }
}

/** Tone-mapping exposure the painted albedos are balanced for. */
export const FACE_EXPOSURE = 0.55

/**
 * Replaces the facecap materials with painted skin, eyes and teeth.
 * Returns a function that disposes everything this created.
 */
export function applyFaceLook(root: THREE.Object3D, renderer: THREE.WebGLRenderer): () => void {
  const meshes: THREE.Mesh[] = []
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh)
  })
  const original = meshes[0]?.material as THREE.MeshStandardMaterial | undefined
  const origMap = original?.map
  if (!original || !origMap) return () => {}

  const region = regionMap(meshes, origMap)
  const detail = readDetail(renderer, origMap, region)
  const image = paintAtlas()
  finish(image.data, region, detail)

  const map = new THREE.DataTexture(image.data, SIZE, SIZE, THREE.RGBAFormat)
  map.colorSpace = THREE.SRGBColorSpace
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
  const rough = new THREE.CanvasTexture(paintRoughness())
  for (const t of [map, rough]) {
    t.flipY = false
    t.offset.copy(origMap.offset)
    t.repeat.copy(origMap.repeat)
    t.rotation = origMap.rotation
    t.center.copy(origMap.center)
    t.channel = origMap.channel
    t.needsUpdate = true
  }

  const skin = new THREE.MeshPhysicalMaterial({
    name: 'skin',
    map,
    roughnessMap: rough,
    roughness: 1,
    metalness: 0,
    ior: 1.4,
    specularIntensity: 0.5,
    sheen: 0.18,
    sheenRoughness: 0.55,
    sheenColor: new THREE.Color(0.85, 0.52, 0.42),
  })
  const eyes = new THREE.MeshPhysicalMaterial({
    name: 'eyes',
    map,
    roughnessMap: rough,
    roughness: 1,
    metalness: 0,
    clearcoat: 1,
    clearcoatMap: rough,
    clearcoatRoughness: 0.06,
  })
  addCatchlight(eyes)
  const teeth = new THREE.MeshStandardMaterial({ name: 'teeth', map, roughnessMap: rough, roughness: 1, metalness: 0 })

  for (const m of meshes) {
    const name = `${m.name} ${m.parent?.name ?? ''}`.toLowerCase()
    if (m.morphTargetDictionary) {
      m.material = skin
      addHair(skin, m.geometry)
    } else if (name.includes('eye')) m.material = eyes
    else if (name.includes('teeth') || name.includes('tooth')) m.material = teeth
    else m.material = skin
  }
  original.dispose()
  origMap.dispose()

  return () => {
    map.dispose()
    rough.dispose()
    skin.dispose()
    eyes.dispose()
    teeth.dispose()
  }
}
