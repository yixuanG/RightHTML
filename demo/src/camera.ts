// The camera track: a move eases from the pose on screen to its target, then holds
// until the next move starts. A move that starts while another is in flight takes
// over from the pose actually on screen (truncation, never blending).
//
// A pose is the rectangle of the stage in view. Both ends of a move are clamped to
// the stage before anything is interpolated, and the rectangle in between is a
// straight blend of the two: its edges never leave the stage, so a move cannot hit a
// wall halfway and stop dead, or sit still at a wall before it sets off. The size of
// the rectangle eases in log space, so a push in or out keeps one perceived speed.
//
// The technique follows snapcn's `@snapcn/screen-recording` camera track
// (https://github.com/shadcn-labs/snapcn, registry/snap-cn/screen-recording);
// it is written out here rather than installed, with this demo's own easing.
import { Easing, interpolate } from 'remotion'

// `pan`: a symmetric ease for long sideways moves, so the peak speed stays readable.
export type CameraMove = { at: number; duration: number; zoom: number; x: number; y: number; pan?: boolean }
export type Pose = { zoom: number; x: number; y: number }

// Push and pull: a quick start, a long settle.
export const CAMERA_EASE = Easing.bezier(0.25, 0.1, 0.25, 1)
// Pan: sine in and out.
export const PAN_EASE = Easing.bezier(0.37, 0, 0.63, 1)
const REST: Pose = { zoom: 1, x: 0.5, y: 0.5 }
const lerp = (a: number, b: number, p: number) => a + (b - a) * p

export function clampFocus(v: number, zoom: number) {
  const lo = 0.5 / zoom
  const hi = 1 - lo
  return lo >= hi ? 0.5 : Math.min(Math.max(v, lo), hi)
}

// The view in stage fractions: left, top, size (the same fraction of both axes).
const view = (p: Pose) => {
  const s = 1 / p.zoom
  return { l: clampFocus(p.x, p.zoom) - s / 2, t: clampFocus(p.y, p.zoom) - s / 2, s }
}

export function between(a: Pose, b: Pose, e: number): Pose {
  const A = view(a)
  const B = view(b)
  let s = A.s
  let u = e
  if (Math.abs(A.s - B.s) > 1e-6) {
    s = Math.exp(lerp(Math.log(A.s), Math.log(B.s), e))
    u = (A.s - s) / (A.s - B.s)
  }
  return { zoom: 1 / s, x: lerp(A.l, B.l, u) + s / 2, y: lerp(A.t, B.t, u) + s / 2 }
}

const progress = (frame: number, at: number, dur: number, pan = false) =>
  dur <= 0
    ? 1
    : interpolate(frame, [at, at + dur], [0, 1], { easing: pan ? PAN_EASE : CAMERA_EASE, extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })

export function poseAt(frame: number, moves: CameraMove[]): Pose {
  const sorted = [...moves].sort((a, b) => a.at - b.at)
  let on = REST
  let cur: { from: Pose; to: Pose; at: number; dur: number; pan: boolean } | null = null
  for (const m of sorted) {
    if (m.at > frame) break
    if (cur) on = between(cur.from, cur.to, progress(m.at, cur.at, cur.dur, cur.pan))
    cur = { from: on, to: { zoom: m.zoom, x: m.x, y: m.y }, at: m.at, dur: m.duration, pan: !!m.pan }
  }
  if (!cur) return on
  return between(cur.from, cur.to, progress(frame, cur.at, cur.dur, cur.pan))
}
