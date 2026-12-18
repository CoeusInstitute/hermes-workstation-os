import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { Palette } from './colours'
import type { Vec3 } from './layout'
import { ripples, turned, type TraceEntry } from './trace'

/** The space the globe hangs in: a faint grid floor under it and a grid ceiling over it, running off into the dark. Two planes
 *  were chosen over a room of walls because their lines converge whichever way the globe is turned, so the depth always reads,
 *  and because they leave the band behind the globe's middle empty.
 *  It answers the turn. Every call sends a wave out from the node it touched; where the wave crosses a plane the grid lights
 *  in that call's colour (brass for a read, blue for a write), as a ring spreading like a drop on water. A new prompt sends one
 *  plain wave from the core. While a turn runs a slow tide of brightness crosses the grid; when nothing happens it is still,
 *  and a still grid costs no frames.
 *  The planes keep level with the eye: turning the globe sideways turns them with it, tilting it up or down leaves them where
 *  they are. Seen from above, a floor is only a sheet of graph paper behind the globe; kept level, it always runs to a horizon.
 *  It is one flat box seen from inside, drawn by one fragment shader: the grid is computed per pixel, so a line is a pixel
 *  wide at any distance. */

/** Floor and ceiling sit this far below and above the core, in globe radii; the walls are so far out that they have faded away. */
const HEIGHT = 1.6
const REACH = 24
const MAX_WAVES = 6
/** A wave travels 4.5 radii a second and is spent after 3 s: slow enough to watch the ring cross the floor, gone before the next thought. */
const SPEED = 4.5
const LIFE = 3
const START = Date.now()
/** The share of the eye's turn that the grid goes along with: at 0.35 it is seen to turn at 65% of the globe's speed
 *  (slow steady grid drift beneath the graph). */
const FOLLOW = 0.35
const UP = new THREE.Vector3(0, 1, 0)

const VERTEX = /* glsl */ `
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vFace;
void main() {
  vFace = normal;
  vLocal = position;
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`

const FRAGMENT = /* glsl */ `
uniform vec4 uWave[${MAX_WAVES}];   // xyz: where it started, w: its age in seconds, negative when unused
uniform vec3 uTint[${MAX_WAVES}];
uniform vec3 uBase;
uniform float uTime;
uniform float uLive;
uniform float uPixel;               // device pixels in one CSS pixel
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vFace;
void main() {
  // The two coordinates that run along this face. Grid lines sit halfway between whole numbers of them, so none runs
  // through the point under the core: a line there would cut the globe in two.
  vec2 uv = abs(vFace.y) > 0.5 ? vLocal.xz : (abs(vFace.x) > 0.5 ? vLocal.yz : vLocal.xy);
  vec2 grain = fwidth(uv);
  vec2 px = abs(fract(uv) - 0.5) / grain;                                     // distance to the nearest line each way, in device pixels
  float line = 1.0 - smoothstep(0.0, uPixel * 1.1, min(px.x, px.y));
  // A short brighter stroke where two lines cross: a plus sign, which cannot be taken for a node.
  float tick = line * (1.0 - smoothstep(uPixel * 5.0, uPixel * 7.0, max(px.x, px.y)));
  float fine = 1.0 - smoothstep(0.2, 0.5, max(grain.x, grain.y));             // toward the horizon the lines crowd: let them go

  vec3 rel = vWorld - cameraPosition;
  float dist = length(rel);
  float camR = length(cameraPosition);
  vec3 axis = -cameraPosition / camR;
  float off = length(rel - axis * dot(rel, axis)) / dist;                     // sine of the angle from the line of sight
  float depth = 1.0 - smoothstep(3.5, 16.0, dist);                            // gone well before the horizon
  float clear = mix(0.4, 1.0, smoothstep(0.9 / camR, 1.3 / camR, off));      // the still grid is quieter straight behind the globe

  // Each wave is a thin bright front, a pixel and a half wide, with a wider glow that lights the grid as it passes.
  float glow = 0.0;
  float edge = 0.0;
  vec3 tint = vec3(0.0);
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    float age = uWave[i].w;
    float gap = distance(vWorld, uWave[i].xyz) - age * ${SPEED.toFixed(1)};    // how far this point is from the front
    float life = step(0.0, age) * (1.0 - smoothstep(0.45, 1.0, age / ${LIFE.toFixed(1)}));
    float g = exp(-(gap / 0.55) * (gap / 0.55)) * life;
    float e = (1.0 - smoothstep(0.0, uPixel * 1.4, abs(gap) / fwidth(gap))) * life;
    glow += g;
    edge += e;
    tint += uTint[i] * (g + e);
  }
  float lit = min(glow + edge, 1.0);
  vec3 colour = lit > 0.0 ? mix(uBase, tint / (glow + edge), lit) : uBase;
  float tide = 1.0 + uLive * 0.4 * sin(dot(vWorld, vec3(0.31, 0.0, 0.23)) - uTime * 0.6);
  // The still grid keeps out of the globe's way; a wave does not, for the second it takes to pass: it is the turn speaking.
  // Lines at 0.4 against the plus signs' 1.0 (subtle grid lines with crisp plus-sign intersections).
  float strength = (max(line * 0.4, tick) * (0.75 * tide * clear + min(glow, 1.0)) + min(edge, 1.0) * 0.5) * fine * depth;
  gl_FragColor = vec4(colour, strength);
  #include <colorspace_fragment>
}`

export function Field({ palette, touched, ghost, live, reduced }: { palette: Palette; touched: Array<{ p: Vec3; e: TraceEntry }>; ghost: { at: number } | null; live: boolean; reduced: boolean }) {
  const { gl, camera, invalidate } = useThree()
  const space = useMemo(() => {
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.BackSide, transparent: true, depthWrite: false,
      uniforms: {
        uWave: { value: Array.from({ length: MAX_WAVES }, () => new THREE.Vector4(0, 0, 0, -1)) },
        uTint: { value: Array.from({ length: MAX_WAVES }, () => new THREE.Color()) },
        uBase: { value: new THREE.Color() }, uTime: { value: 0 }, uLive: { value: 0 }, uPixel: { value: 1 }
      }
    })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(REACH * 2, HEIGHT * 2, REACH * 2), material)
    mesh.frustumCulled = false
    mesh.renderOrder = -1 // before the graph's own see-through lines and lights, so they are drawn over it
    return mesh
  }, [])
  useEffect(() => () => { space.geometry.dispose(); space.material.dispose() }, [space])
  const u = space.material.uniforms
  useEffect(() => {
    u.uBase.value.copy(palette.edge)
    // Light adds on a dark globe; on a light one it would wash out, so there the grid is laid over.
    space.material.blending = palette.fog.r + palette.fog.g + palette.fog.b < 1.5 ? THREE.AdditiveBlending : THREE.NormalBlending
    invalidate()
  }, [space, u, palette, invalidate])

  const waves = useRef<Array<{ origin: Vec3; colour: THREE.Color; at: number }>>([])
  const seen = useRef(Date.now()) // what was touched before the grid existed sends no wave
  useEffect(() => {
    const fresh = reduced ? [] : ripples(touched, seen.current)
    seen.current = Math.max(seen.current, ...touched.map(t => t.e.last))
    if (fresh.length) {
      waves.current = [...waves.current, ...fresh.map(r => ({ origin: r.origin, colour: r.write ? palette.freshPath : palette.activePath, at: r.at }))].slice(-MAX_WAVES)
      invalidate()
    }
  }, [touched, reduced, palette.freshPath, palette.activePath, invalidate])
  // The last turn is let go: one plain wave from the core.
  useEffect(() => {
    if (ghost && !reduced && Date.now() - ghost.at < 1000) {
      waves.current = [...waves.current, { origin: [0, 0, 0] as Vec3, colour: palette.edge, at: ghost.at }].slice(-MAX_WAVES)
      invalidate()
    }
  }, [ghost, reduced, palette.edge, invalidate])
  // Wake the demand loop when `live` transitions so `uLive` lerps cleanly even when the globe isn't spinning.
  useEffect(() => { invalidate() }, [live, invalidate])

  const level = useMemo(() => new THREE.Vector3(), [])
  const eye = useMemo(() => new THREE.Vector3(), [])
  const yaw = useMemo(() => new THREE.Quaternion(), [])
  const drift = useRef<{ from: number; angle: number } | null>(null)
  useFrame((_, delta) => {
    const now = Date.now()
    // Level with the eye: the box is tipped by the camera's own elevation. Straight above or below there is no level direction; it keeps the last.
    if (level.set(camera.position.x, 0, camera.position.z).lengthSq() > 1e-6) {
      // The grid goes part of the way round with the eye, so it is seen to turn slower than the globe, as something further off would.
      const facing = Math.atan2(camera.position.x, camera.position.z)
      drift.current = { from: facing, angle: (drift.current?.angle ?? 0) + turned(drift.current?.from ?? facing, facing) * FOLLOW }
      space.quaternion.setFromUnitVectors(level.normalize(), eye.copy(camera.position).normalize()).multiply(yaw.setFromAxisAngle(UP, drift.current.angle))
    }
    let moving = live
    u.uWave.value.forEach((v: THREE.Vector4, i: number) => {
      const w = waves.current[i]
      const age = w ? (now - w.at) / 1000 : LIFE
      if (age >= LIFE) { v.w = -1; return }
      v.set(w.origin[0], w.origin[1], w.origin[2], Math.max(0, age))
      u.uTint.value[i].copy(w.colour)
      moving = true
    })
    const target = live ? 1 : 0
    if (u.uLive.value !== target) {
      const step = Math.min(delta, 0.1) / 0.8
      u.uLive.value = target > u.uLive.value ? Math.min(1, u.uLive.value + step) : Math.max(0, u.uLive.value - step)
      moving = true
    }
    u.uTime.value = (now - START) / 1000
    u.uPixel.value = gl.getPixelRatio()
    if (moving) invalidate()
  })

  return <primitive object={space} />
}
