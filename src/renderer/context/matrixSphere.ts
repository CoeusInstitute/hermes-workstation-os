/** Software 3D point-cloud Matrix Sphere renderer.
 *  Uses one reusable Canvas 2D ImageData buffer (zero WebGL/WebGPU contexts, zero external deps, zero color literals).
 *  Transparent RGBA output blends luminously on dark surfaces (additive emission) and crisply on light surfaces (ink absorption). */

import type { SpherePalette, SphereQuality, VisualizerPrefs } from '../chat/voicePrefs'

export const MATRIX_QUALITY: Record<SphereQuality, { columns: number; maxSide: number }> = {
  eco: { columns: 96, maxSide: 360 },
  balanced: { columns: 152, maxSide: 576 },
  fine: { columns: 208, maxSide: 800 }
}

const TAU = Math.PI * 2
const STRIDE = 5
const SUB = 4 // quarter-pixel antialiased dot positions

function buildLattice(columns: number): Float32Array {
  const rows = columns / 2
  const points = new Float32Array(columns * rows * STRIDE)
  let pos = 0
  for (let j = 0; j < rows; j++) {
    const latitude = ((j + 0.5) / rows - 0.5) * Math.PI
    const ring = Math.cos(latitude)
    const sinLat = Math.sin(latitude)
    for (let i = 0; i < columns; i++) {
      const longitude = (TAU * i) / columns
      points[pos++] = ring * Math.cos(longitude)
      points[pos++] = sinLat
      points[pos++] = ring * Math.sin(longitude)
      points[pos++] = ring
      points[pos++] = longitude
    }
  }
  return points
}

/** Resolve the 6 CSS custom-property stops (`--ms-<palette>-1..6`) for the active appearance into a 256-entry RGB lookup table. */
export function resolvePaletteTable(palette: SpherePalette): Float32Array {
  const table = new Float32Array(256 * 3)
  const stops: Array<[number, number, number]> = []
  try {
    const probe = document.createElement('span')
    const sampler = document.createElement('canvas')
    sampler.width = sampler.height = 1
    const sctx = sampler.getContext('2d', { willReadFrequently: true })
    document.body.appendChild(probe)
    try {
      for (let idx = 1; idx <= 6; idx++) {
        probe.style.color = `var(--ms-${palette}-${idx})`
        const css = getComputedStyle(probe).color
        if (sctx && css) {
          sctx.clearRect(0, 0, 1, 1)
          sctx.fillStyle = css
          sctx.fillRect(0, 0, 1, 1)
          const d = sctx.getImageData(0, 0, 1, 1).data
          stops.push([d[0], d[1], d[2]])
        }
      }
    } finally {
      probe.remove()
    }
  } catch { /* fallback neutral table below if DOM/canvas unavailable */ }

  if (stops.length < 2) {
    for (let i = 0; i < 256; i++) {
      const v = 130 + (i / 255) * 110
      table[3 * i] = v
      table[3 * i + 1] = v
      table[3 * i + 2] = v
    }
    return table
  }

  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * (stops.length - 1)
    const lo = Math.min(stops.length - 2, Math.floor(x))
    const t = x - lo
    const a = stops[lo]
    const b = stops[lo + 1]
    table[3 * i] = a[0] + (b[0] - a[0]) * t
    table[3 * i + 1] = a[1] + (b[1] - a[1]) * t
    table[3 * i + 2] = a[2] + (b[2] - a[2]) * t
  }
  return table
}

function makeSpots(side: number, radius: number): { spots: Float32Array[]; edge: number } {
  const spots: Float32Array[] = []
  const edge = Math.ceil(radius + 0.8)
  for (let qy = 0; qy < SUB; qy++) {
    for (let qx = 0; qx < SUB; qx++) {
      const pixels: number[] = []
      for (let y = -edge; y <= edge; y++) {
        for (let x = -edge; x <= edge; x++) {
          const d = Math.hypot(x - qx / SUB, y - qy / SUB)
          const weight = Math.min(1, radius + 0.56 - d)
          if (weight > 0) pixels.push((y * side + x) * 4, weight)
        }
      }
      spots.push(new Float32Array(pixels))
    }
  }
  return { spots, edge }
}

export interface MatrixSphereStats {
  pixels: number
  points: number
  arrayBytes: number
}

export interface MatrixSphereRenderer {
  resize(cssSize: number, dpr: number, options: VisualizerPrefs, colors: Float32Array): void
  draw(bands: ArrayLike<number>, time: number, angle: number, options: VisualizerPrefs, lightMode: boolean, gentle?: boolean): void
  stats(): MatrixSphereStats
}

/** Create a software 3D point-cloud renderer bound to `canvas`, or `null` if Canvas 2D ImageData is unavailable. */
export function createMatrixSphereRenderer(canvas: HTMLCanvasElement): MatrixSphereRenderer | null {
  const rawCtx = canvas.getContext('2d')
  if (!rawCtx || typeof rawCtx.createImageData !== 'function' || typeof rawCtx.putImageData !== 'function') return null
  const c2d: CanvasRenderingContext2D = rawCtx

  let side = 0
  let columns = 0
  let dotSize = 0
  let spotEdge = 3
  let points: Float32Array = new Float32Array(0)
  let colors: Float32Array = new Float32Array(256 * 3)
  const frameColors = new Float32Array(256 * 3)
  let spots: Float32Array[] = []
  let image: ImageData | null = null
  let words: Uint32Array | null = null

  function resize(cssSize: number, dpr: number, options: VisualizerPrefs, nextColors: Float32Array) {
    const quality = MATRIX_QUALITY[options.quality]
    const size = Math.min(quality.maxSide, Math.max(96, Math.round(cssSize * Math.min(2, Math.max(1, dpr)))))
    const newGrid = columns !== quality.columns
    if (newGrid) {
      columns = quality.columns
      points = buildLattice(columns)
    }
    colors = nextColors
    if (side !== size || newGrid || dotSize !== options.dotSize) {
      dotSize = options.dotSize
      const built = makeSpots(size, Math.max(0.22, ((size / columns) * 0.38 * dotSize) / 100))
      spots = built.spots
      spotEdge = built.edge
    }
    if (side !== size) {
      side = size
      canvas.width = canvas.height = side
      const created = c2d.createImageData(side, side)
      if (!created?.data?.buffer) {
        image = null
        words = null
        return
      }
      image = created
      words = new Uint32Array(image.data.buffer)
    }
  }

  function draw(
    bands: ArrayLike<number>,
    time: number,
    angle: number,
    options: VisualizerPrefs,
    lightMode: boolean,
    gentle = false
  ) {
    if (!image || !words || side === 0) return
    const low = Math.max(0, Math.min(1, bands[0] ?? 0))
    const mid = Math.max(0, Math.min(1, bands[1] ?? 0))
    const high = Math.max(0, Math.min(1, bands[2] ?? 0))
    const air = Math.max(0, Math.min(1, bands[3] ?? 0))

    // Audio envelope and spectral tilt: zero when silent so resting geometry stays cleanly spherical.
    const amp = Math.min(1, 0.34 * low + 0.34 * mid + 0.21 * high + 0.11 * air)
    const peakBand = Math.max(low, mid, high, air)
    const activity = Math.min(1, 0.55 * amp + 0.45 * peakBand)
    const bandSum = low + mid + high + air
    const centroid = bandSum > 0.001
      ? (0.10 * low + 0.38 * mid + 0.78 * high + 1.0 * air) / bandSum
      : 0.45
    const freqTilt = (centroid - 0.45) * 2.0

    const strength = (gentle ? Math.min(options.depth, 15) : options.depth) / 100
    const activeStrength = strength * activity
    const pulse = strength * (0.44 * low + 0.36 * mid + 0.20 * high)

    // Pre-adjust the 256-entry palette once per frame for frequency hue shift, saturation surge, and amplitude depth.
    // Keep RGB channel gain below clipping in dark mode so loud highlights stay vividly saturated rather than washing to white.
    const hueAngle = Math.max(-0.62, Math.min(0.62, freqTilt * 0.58 * activity))
    const cosH = Math.cos(hueAngle)
    const sinH = Math.sin(hueAngle)
    const kThird = (1 - cosH) / 3
    const sThird = Math.sqrt(1 / 3) * sinH
    const m00 = cosH + kThird
    const m01 = kThird - sThird
    const m02 = kThird + sThird
    const sat = 0.80 + 0.82 * activity + 0.28 * Math.min(1, Math.abs(freqTilt))
    const brightGain = lightMode
      ? 1 - 0.22 * activity
      : 0.84 + 0.16 * activity + 0.08 * (0.5 * high + 0.5 * air)
    for (let i = 0; i < 256 * 3; i += 3) {
      const r0 = colors[i]
      const g0 = colors[i + 1]
      const b0 = colors[i + 2]
      const hr = m00 * r0 + m01 * g0 + m02 * b0
      const hg = m02 * r0 + m00 * g0 + m01 * b0
      const hb = m01 * r0 + m02 * g0 + m00 * b0
      const lum = 0.299 * hr + 0.587 * hg + 0.114 * hb
      const sr = (lum + (hr - lum) * sat) * brightGain
      const sg = (lum + (hg - lum) * sat) * brightGain
      const sb = (lum + (hb - lum) * sat) * brightGain
      frameColors[i] = sr < 0 ? 0 : sr > 255 ? 255 : sr
      frameColors[i + 1] = sg < 0 ? 0 : sg > 255 ? 255 : sg
      frameColors[i + 2] = sb < 0 ? 0 : sb > 255 ? 255 : sb
    }

    const scaleFactor = options.size / 100
    const margin = Math.max(4, spotEdge + 1)
    const maxCoord = side - margin
    const half = side / 2
    const baseRadius = Math.min(side * 0.405, side * (0.36 * scaleFactor + 0.016 * Math.min(1.5, pulse)))
    const maxOutward = Math.min(0.28, 0.22 * activeStrength)
    const radius = Math.min(baseRadius, (half - margin - 1) / (1 + maxOutward * 1.06))

    const turn = Math.cos(angle)
    const spin = Math.sin(angle)
    const tilt = 0.28 + (0.04 + 0.14 * activity) * Math.sin(time * 0.47)
    const pitchC = Math.cos(tilt)
    const pitchS = Math.sin(tilt)
    const roll = -0.42 + (0.03 + 0.11 * activity) * Math.sin(time * 0.23)
    const rollC = Math.cos(roll)
    const rollS = Math.sin(roll)
    const twistScale = Math.min(0.28, activeStrength)
    const freqColorShift = 0.56 * freqTilt * activity
    const pixels = image.data
    words.fill(0)

    for (let i = 0; i < points.length; i += STRIDE) {
      const px0 = points[i]
      const py0 = points[i + 1]
      const pz0 = points[i + 2]
      const x = px0 * turn - pz0 * spin
      const y = py0
      const z = px0 * spin + pz0 * turn
      const ring = points[i + 3]
      const lon = points[i + 4] + angle

      // Broad lobes follow low/Body; mid/Vowels drive sharp V-ridge folds; high/Clarity and Air add crisp treble crests.
      const fold = Math.sin(5.6 * y + 2.2 * x + 1.6 * z + 1.32 * time)
      const wave = Math.sin(10.5 * y - 3.8 * z + 2.2 * x - 1.75 * time + 0.85 * fold)
      const fine = Math.sin(24 * y + 4.8 * x + 3.4 * z + time * 2.9)
      const bulge = Math.cos(3 * lon + 4 * y - 0.83 * time) * ring

      const foldSharp = fold * Math.abs(fold)
      const bulgeSharp = bulge * Math.abs(bulge)
      const waveRidge = 1 - Math.abs(wave)
      const waveSharp = (waveRidge * waveRidge - 0.23) * 1.4
      const fineRidge = 1 - Math.abs(fine)
      const fineSharp = (fineRidge * fineRidge * fineRidge - 0.17) * 1.55

      // Near-zero displacement and zero twist when silent keep the static silhouette genuinely spherical.
      const rawDisp = 0.003 * fold + 0.0015 * wave
        + strength * (
          0.115 * low * bulgeSharp
          + 0.095 * (0.55 * low + 0.45 * mid) * foldSharp
          + 0.105 * mid * waveSharp
          + 0.072 * high * fineSharp
          + 0.042 * air * fine * Math.abs(fine)
        )
      const disp = rawDisp / (1 + Math.abs(rawDisp) / 0.30)
      const surface = 1 + disp

      const twist = twistScale * (0.09 * foldSharp + 0.07 * wave)
      const tx = x + z * twist
      const tz = z - x * twist
      const ty = y * pitchC - tz * pitchS
      const depth = tz * pitchC + y * pitchS
      const dx = tx * rollC - ty * rollS
      const dy = tx * rollS + ty * rollC
      const proj = (radius * surface) / (1 - 0.093 * depth)
      const u = Math.round((half + proj * dx) * SUB)
      const v = Math.round((half + proj * dy) * SUB)
      const px = u >> 2
      const py = v >> 2
      if (px < margin || px >= maxCoord || py < margin || py >= maxCoord) continue

      const front = Math.max(0, Math.min(1, (depth + 0.22) * 2.3))
      const rim = 1 - Math.min(1, Math.abs(depth))
      const crestPos = disp > 0 ? disp : 0
      const light = (0.058 + 0.91 * front + 0.11 * rim)
        * (0.18 + 0.82 * Math.sqrt(ring))
        * (
          0.58
          + 0.48 * activity
          + 0.20 * Math.min(1.5, pulse)
          + (0.02 + 0.20 * activity) * fold
          + (0.02 + 0.16 * mid) * waveSharp
          + 0.28 * high * (fineSharp > 0 ? fineSharp : 0)
          + 0.30 * air * (fine > 0 ? fine : 0)
          + crestPos * 2.8
        )
      const mix = 0.46
        + 0.28 * dx
        + 0.14 * dy
        + freqColorShift
        + 1.35 * disp
        - 0.24 * low * (fold < 0 ? -fold : 0)
        + 0.26 * mid * wave
        + 0.34 * high * (fineSharp > 0 ? fineSharp : 0)
        + 0.40 * air * (fine > 0 ? fine : 0)
      const k = Math.max(0, Math.min(255, Math.round(255 * mix))) * 3
      const spot = spots[(v & 3) * SUB + (u & 3)]
      const base = (py * side + px) * 4

      if (lightMode) {
        // Order-independent ink absorption: boosted dot density keeps jewel/pigment points crisp on light parchment/slate even at small StatusBlock sizes.
        const ink = Math.min(1.65, light * 1.48)
        const absR = (255 - frameColors[k]) * ink
        const absG = (255 - frameColors[k + 1]) * ink
        const absB = (255 - frameColors[k + 2]) * ink
        for (let j = 0; j < spot.length; j += 2) {
          const p = base + spot[j]
          const a = spot[j + 1]
          pixels[p] += absR * a * (1 - pixels[p] / 260)
          pixels[p + 1] += absG * a * (1 - pixels[p + 1] / 260)
          pixels[p + 2] += absB * a * (1 - pixels[p + 2] / 260)
        }
      } else {
        // Additive luminous emission: overlapping ridges glow brightly over dark charcoal/slate.
        const red = frameColors[k] * light
        const green = frameColors[k + 1] * light
        const blue = frameColors[k + 2] * light
        for (let j = 0; j < spot.length; j += 2) {
          const p = base + spot[j]
          const a = spot[j + 1]
          pixels[p] += red * a * (1 - pixels[p] / 275)
          pixels[p + 1] += green * a * (1 - pixels[p + 1] / 275)
          pixels[p + 2] += blue * a * (1 - pixels[p + 2] / 275)
        }
      }
    }

    // Convert accumulated channel buffers into un-premultiplied transparent RGBA so zero-dot pixels stay 100% transparent.
    const len = pixels.length
    if (lightMode) {
      for (let p = 0; p < len; p += 4) {
        const ar = pixels[p]
        const ag = pixels[p + 1]
        const ab = pixels[p + 2]
        const m = ar > ag ? (ar > ab ? ar : ab) : (ag > ab ? ag : ab)
        if (m > 0) {
          const inv = 255 / m
          pixels[p] = 255 - ar * inv
          pixels[p + 1] = 255 - ag * inv
          pixels[p + 2] = 255 - ab * inv
          pixels[p + 3] = Math.min(255, Math.round(m * 1.25))
        }
      }
    } else {
      for (let p = 0; p < len; p += 4) {
        const r = pixels[p]
        const g = pixels[p + 1]
        const b = pixels[p + 2]
        const m = r > g ? (r > b ? r : b) : (g > b ? g : b)
        if (m > 0) {
          const inv = 255 / m
          pixels[p] = r * inv
          pixels[p + 1] = g * inv
          pixels[p + 2] = b * inv
          pixels[p + 3] = m
        }
      }
    }

    c2d.putImageData(image, 0, 0)
  }

  function stats(): MatrixSphereStats {
    const spotBytes = spots.reduce((n, s) => n + s.byteLength, 0)
    const imageBytes = image ? image.data.byteLength : 0
    return {
      pixels: side,
      points: points.length / STRIDE,
      arrayBytes: imageBytes + points.byteLength + colors.byteLength + frameColors.byteLength + spotBytes
    }
  }

  return { resize, draw, stats }
}
