import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from 'remotion'
import story from '../story.json'
import { clampFocus, poseAt, type CameraMove, type Pose } from './camera'

type Rect = { x: number; y: number; w: number; h: number }
type PoseName = 'typing' | 'sel1' | 'sel2' | 'chat' | 'locate'
export type Timeline = {
  lang: 'en' | 'zh'
  fps: number
  stage: { width: number; height: number; chatWidth: number }
  frames: number[]
  cursor: ([number, number, number] | null)[]
  clicks: { f: number; x: number; y: number; drag?: boolean }[]
  keys: { f: number; caps: string[] }[]
  captions: { f: number; n: number; side?: boolean }[]
  markers: Record<string, number>
  poses: Record<PoseName, Pose>
  toasts: [number, number, number, number, number][]
  caret: ([number, number, number] | null)[]
  caretColor: string
  rects: Record<string, Rect>
}
export type DemoProps = { lang: 'en' | 'zh'; timeline: Timeline | null }

// Step captions showcasing RightHTML's native T3 Code Extension workflow.
const CAPTIONS = {
  en: [
    'Click any text in the live HTML page — edits autosave byte-exact',
    'Click a card, press ⌘L, add an instruction',
    'Queue multiple element edits — zero copy-paste',
    "Native Ⓗ chips land straight in T3 Code's composer",
    'AI edits reload live & highlight each change',
  ],
  zh: [
    '在 T3 Code 右侧单击页面文字直改，字节级自动保存',
    '点击页面卡片按 ⌘L，直接写修改要求',
    '连续批注多个元素，无需描述位置或复制粘贴',
    '原生选区芯片直达 T3 Code 输入框，一次发送',
    'AI 改完实时刷新预览，逐处高亮定位改动',
  ],
}

const W = story.output.width
const H = story.output.height
const S = W / story.stage.width
const CYAN = '#38bdf8'
const CYAN_RGB = '56, 189, 248'
const INK_LIGHT = '#eef2f8'
const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'PingFang SC', 'Noto Sans CJK SC', 'Helvetica Neue', sans-serif"
const MONO = "'SF Mono', ui-monospace, Menlo, monospace"

const FULL: Pose = { zoom: 1, x: 0.5, y: 0.5 }
const pose = (p: Pose) => ({ zoom: p.zoom, x: p.x, y: p.y })

export function cameraTrack(t: Timeline): CameraMove[] {
  const m = t.markers
  const c = story.camera
  return [
    { at: m.typingPush, duration: c.pushFrames, ...pose(t.poses.typing) },
    { at: m.typingPull, duration: c.pullFrames, ...FULL },
    { at: m.push1, duration: c.pushFrames, ...pose(t.poses.sel1) },
    { at: m.enter1 + 4, duration: c.pullFrames, ...FULL },
    { at: m.push2, duration: c.pushFrames, ...pose(t.poses.sel2) },
    { at: m.pan, duration: c.panFrames, pan: true, ...pose(t.poses.chat) },
    { at: m.beat4, duration: c.replyPullFrames, ...FULL },
    { at: m.locatePush, duration: c.pushFrames, ...pose(t.poses.locate) },
  ]
}

function pressCurve(held: (f: number) => boolean, frame: number, down = 0.36, up = 0.22) {
  let v = 0
  for (let f = frame - 40; f <= frame; f++) v += ((held(f) ? 1 : 0) - v) * (held(f) ? down : up)
  return v
}

const Arrow = () => (
  <svg width={17} height={25} viewBox="0 0 17 25" style={{ overflow: 'visible', display: 'block' }}>
    <defs>
      <filter id="cs" x="-50%" y="-50%" width="200%" height="200%">
        <feDropShadow dx="0" dy="1.2" stdDeviation="1.4" floodColor="#000" floodOpacity="0.65" />
      </filter>
    </defs>
    <path
      d="M1 1 L1 18.6 L5.3 14.6 L8.3 21.6 L11.2 20.3 L8.3 13.6 L14.1 13.6 Z"
      fill="#0b0d12"
      stroke="#f8fafc"
      strokeWidth={1.55}
      strokeLinejoin="round"
      filter="url(#cs)"
    />
  </svg>
)

function Cursor({ t, frame }: { t: Timeline; frame: number }) {
  const at = t.cursor[Math.min(frame, t.cursor.length - 1)]
  if (!at) return null
  const press = pressCurve((f) => (t.cursor[f]?.[2] ?? 0) === 1, frame)
  return (
    <div style={{ position: 'absolute', left: at[0] * S, top: at[1] * S, transformOrigin: '0 0', transform: `scale(${S * 1.08 * (1 - 0.14 * press)})` }}>
      <div style={{ position: 'absolute', left: -1, top: -1 }}>
        <Arrow />
      </div>
    </div>
  )
}

const RIPPLE = 16
function Ripples({ t, frame }: { t: Timeline; frame: number }) {
  return (
    <>
      {t.clicks.map((c) => {
        const age = frame - c.f
        if (age < 0 || age > RIPPLE) return null
        const p = Easing.out(Easing.cubic)(age / RIPPLE)
        const r = (4 + 17 * p) * S
        return (
          <div
            key={c.f}
            style={{
              position: 'absolute',
              left: c.x * S - r,
              top: c.y * S - r,
              width: r * 2,
              height: r * 2,
              borderRadius: '50%',
              border: `${1.6 * S}px solid rgba(${CYAN_RGB}, ${0.8 * (1 - p)})`,
              background: `rgba(${CYAN_RGB}, ${0.18 * (1 - p)})`,
              boxShadow: `0 0 ${14 * S}px rgba(${CYAN_RGB}, ${0.45 * (1 - p)})`,
            }}
          />
        )
      })}
    </>
  )
}

function Caret({ t, frame }: { t: Timeline; frame: number }) {
  const c = t.caret?.[frame]
  if (!c) return null
  let still = 0
  for (; still < 900 && frame - still - 1 >= 0; still++) {
    const p = t.caret[frame - still - 1]
    if (!p || Math.abs(p[0] - c[0]) > 0.3 || Math.abs(p[1] - c[1]) > 0.3) break
  }
  let o = 1
  if (still > 30) {
    const ph = (still - 30) % 64
    const e = Easing.inOut(Easing.quad)
    o = ph < 32 ? 1 - e(Math.min(1, ph / 6)) : e(Math.min(1, (ph - 32) / 6))
  }
  const w = 1.6
  return (
    <div
      style={{
        position: 'absolute',
        left: (c[0] - w / 2) * S,
        top: c[1] * S,
        width: w * S,
        height: c[2] * S,
        borderRadius: (w / 2) * S,
        background: CYAN,
        boxShadow: `0 0 ${6 * S}px rgba(${CYAN_RGB}, 0.7)`,
        opacity: o,
      }}
    />
  )
}

// Cinematic electric-cyan luminous sweep + glowing baseline wave across each AI-edited
// element as it reloads and flashes.
function EditGlow({ t, frame }: { t: Timeline; frame: number }) {
  const bursts: { key: string; start: number; rect?: Rect; dur: number }[] = [
    { key: 'loc1', start: t.markers.settled1, rect: t.rects.locate1, dur: 56 },
    { key: 'loc2', start: t.markers.settled2, rect: t.rects.locate, dur: 86 },
  ]
  return (
    <>
      {bursts.map(({ key, start, rect, dur }) => {
        if (start == null || !rect) return null
        const age = frame - start
        if (age < 0 || age > dur) return null
        const enter = interpolate(age, [0, 10], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
        const exit = interpolate(age, [dur - 22, dur], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.in(Easing.quad) })
        const opacity = enter * exit
        const sweep = interpolate(age, [0, Math.min(44, dur * 0.72)], [-0.25, 1.2], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
          easing: Easing.inOut(Easing.cubic),
        })
        const padX = 12 * S
        const padY = 8 * S
        const bx = rect.x * S - padX
        const by = rect.y * S - padY
        const bw = rect.w * S + padX * 2
        const bh = rect.h * S + padY * 2
        const sparkX = Math.max(0, Math.min(1, sweep)) * bw
        return (
          <div
            key={key}
            style={{
              position: 'absolute',
              left: bx,
              top: by,
              width: bw,
              height: bh,
              borderRadius: 14 * S,
              pointerEvents: 'none',
              mixBlendMode: 'screen',
              opacity,
            }}
          >
            <div
              style={{
                position: 'absolute',
                inset: -16 * S,
                borderRadius: 20 * S,
                background: `radial-gradient(ellipse at ${Math.round(Math.max(10, Math.min(90, sweep * 100)))}% 55%, rgba(${CYAN_RGB}, 0.24), rgba(59, 130, 246, 0.08) 46%, transparent 74%)`,
              }}
            />
            <div style={{ position: 'absolute', inset: 0, borderRadius: 14 * S, overflow: 'hidden' }}>
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${(sweep - 0.24) * 100}%`,
                  width: '48%',
                  background: `linear-gradient(90deg, transparent, rgba(${CYAN_RGB}, 0.2) 38%, rgba(224, 242, 254, 0.34) 50%, rgba(${CYAN_RGB}, 0.2) 62%, transparent)`,
                }}
              />
            </div>
            <svg
              width={bw}
              height={24 * S}
              viewBox={`0 0 ${bw} ${24 * S}`}
              style={{ position: 'absolute', left: 0, bottom: -11 * S, overflow: 'visible', display: 'block' }}
            >
              <defs>
                <linearGradient id={`wg-${key}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor={CYAN} stopOpacity="0" />
                  <stop offset={`${Math.max(5, Math.min(85, sweep * 100 - 18))}%`} stopColor={CYAN} stopOpacity="0.45" />
                  <stop offset={`${Math.max(8, Math.min(92, sweep * 100))}%`} stopColor="#e0f2fe" stopOpacity="1" />
                  <stop offset={`${Math.max(12, Math.min(98, sweep * 100 + 18))}%`} stopColor={CYAN} stopOpacity="0.35" />
                  <stop offset="100%" stopColor={CYAN} stopOpacity="0" />
                </linearGradient>
                <filter id={`wb-${key}`} x="-20%" y="-120%" width="140%" height="340%">
                  <feGaussianBlur stdDeviation={3.5 * S} result="b" />
                  <feMerge>
                    <feMergeNode in="b" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>
              <path
                d={`M 0 ${12 * S} Q ${bw * 0.25} ${8 * S} ${bw * 0.5} ${12 * S} T ${bw} ${12 * S}`}
                fill="none"
                stroke={`url(#wg-${key})`}
                strokeWidth={2.2 * S}
                strokeLinecap="round"
                filter={`url(#wb-${key})`}
              />
              {sweep > 0.02 && sweep < 0.98 ? (
                <circle cx={sparkX} cy={12 * S} r={3.4 * S} fill="#f0f9ff" filter={`url(#wb-${key})`} />
              ) : null}
            </svg>
          </div>
        )
      })}
    </>
  )
}

const KEY_IN = 10
function Keycaps({ t, frame }: { t: Timeline; frame: number }) {
  return (
    <>
      {t.keys.map((k) => {
        const age = frame - k.f
        const chord = k.caps.length > 1
        const life = chord ? 48 : 28
        if (age < -KEY_IN || age > life) return null
        const appear = interpolate(age, [-KEY_IN, -KEY_IN + 8], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
        const fade = interpolate(age, [life - 10, life], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.in(Easing.quad) })
        const span = (i: number): [number, number] => (chord ? (i === 0 ? [-5, 12] : [0, 9]) : [0, 9])
        return (
          <div
            key={k.f}
            style={{
              position: 'absolute',
              left: W * 0.85,
              top: H * 0.85,
              transform: `translate(-50%, calc(-50% + ${(1 - appear) * 10}px))`,
              opacity: appear * fade,
              display: 'flex',
              gap: 10,
              padding: 10,
              borderRadius: 20,
              background: 'rgba(10, 12, 18, 0.9)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
            }}
          >
            {k.caps.map((c, i) => {
              const [d, u] = span(i)
              const held = (f: number) => f - k.f >= d && f - k.f < u
              const press = pressCurve(held, frame)
              const glow = pressCurve(held, frame, 0.36, 0.13)
              return (
                <div
                  key={c}
                  style={{
                    minWidth: 62,
                    height: 62,
                    padding: '0 14px',
                    boxSizing: 'border-box',
                    borderRadius: 12,
                    background: `linear-gradient(180deg, rgba(${38 + 20 * glow}, ${44 + 34 * glow}, ${56 + 48 * glow}, 1), rgba(18, 21, 29, 1))`,
                    border: `1px solid rgba(${140 + 45 * glow}, ${160 + 50 * glow}, ${190 + 60 * glow}, ${0.18 + 0.55 * glow})`,
                    boxShadow: `inset 0 1px 0 rgba(255,255,255,${0.18 + 0.18 * glow}), inset 0 -${4 * (1 - press)}px 0 rgba(0,0,0,0.45), 0 0 ${20 * glow}px rgba(${CYAN_RGB}, ${0.55 * glow})`,
                    transform: `translateY(${3.5 * press}px)`,
                    color: '#f8fafc',
                    font: `600 30px/60px ${FONT}`,
                    textAlign: 'center',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  {c === '↵' ? (
                    <svg width={26} height={26} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round">
                      <path d="M19 6v6a3 3 0 0 1-3 3H6" />
                      <path d="M10 11l-4 4 4 4" />
                    </svg>
                  ) : (
                    c
                  )}
                </div>
              )
            })}
          </div>
        )
      })}
    </>
  )
}

const CAPTION_GAP = 56
const captionWidth = (lang: 'en' | 'zh', text: string) =>
  94 + [...text].reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 27.5 : lang === 'zh' ? 14 : 14.4), 0)
function toastShift(t: Timeline, frame: number, moves: CameraMove[], width: number) {
  const p = poseAt(frame, moves)
  const s = 1 / p.zoom
  const l = clampFocus(p.x, p.zoom) - s / 2
  const top = clampFocus(p.y, p.zoom) - s / 2
  let shift = 0
  for (const [f, x, y] of t.toasts) {
    if (f !== frame) continue
    const sx0 = ((x / story.stage.width - l) / s) * W
    const sy = ((y / story.stage.height - top) / s) * H
    if (sy > H || sy < H - 170) continue
    const chatMid = ((story.stage.chatWidth / 2 / story.stage.width - l) / s) * W
    shift = Math.max(shift, W / 2 - chatMid, W / 2 + width / 2 - (sx0 - CAPTION_GAP))
  }
  return shift
}
function toastLift(t: Timeline, frame: number, moves: CameraMove[]) {
  const p = poseAt(frame, moves)
  const s = 1 / p.zoom
  const l = clampFocus(p.x, p.zoom) - s / 2
  const top = clampFocus(p.y, p.zoom) - s / 2
  let lift = 0
  for (const [f, x, y, w] of t.toasts) {
    if (f !== frame) continue
    const sx0 = ((x / story.stage.width - l) / s) * W
    const sx1 = (((x + w) / story.stage.width - l) / s) * W
    const sy = ((y / story.stage.height - top) / s) * H
    if (sx1 < W / 2 - 520 || sx0 > W / 2 + 520 || sy > H || sy < H - 170) continue
    lift = Math.max(lift, H - sy + 24 - CAPTION_BOTTOM)
  }
  return lift
}

const CAPTION_BOTTOM = 34

function Caption({ t, frame, lang, moves }: { t: Timeline; frame: number; lang: 'en' | 'zh'; moves: CameraMove[] }) {
  const cur = [...t.captions].reverse().find((c) => c.f <= frame)
  if (!cur) return null
  const age = frame - cur.f
  const inP = interpolate(age, [0, 12], [0, 1], { extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const end = t.frames.length
  const out = interpolate(frame, [end - story.crossfadeFrames, end], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  const text = CAPTIONS[lang][cur.n - 1]
  const width = captionWidth(lang, text)
  const clear = (g: number) => (cur.side ? toastShift(t, g, moves, width) : toastLift(t, g, moves))
  let away = 0
  for (let k = -10; k <= 10; k++) {
    let peak = 0
    for (let j = -20; j <= 20; j++) {
      const g = frame + k + j
      if (g >= cur.f && g < end) peak = Math.max(peak, clear(g))
    }
    away += peak / 21
  }
  const lift = cur.side ? 0 : away
  const shift = cur.side ? away : 0
  const zh = lang === 'zh'
  // Render 'Ⓗ' inside English caption #4 as a crisp inline circular H mark so Linux never shows tofu.
  const parts = text.split('Ⓗ')
  return (
    <div
      style={{
        position: 'absolute',
        left: Math.max(width / 2 + 28, W / 2 - shift),
        bottom: CAPTION_BOTTOM + lift,
        display: 'flex',
        alignItems: 'center',
        gap: 15,
        padding: '11px 28px 11px 12px',
        borderRadius: 999,
        background: 'rgba(11, 13, 19, 0.88)',
        border: '1px solid rgba(255, 255, 255, 0.13)',
        color: INK_LIGHT,
        font: `500 ${zh ? 26 : 27}px/1.25 ${FONT}`,
        letterSpacing: zh ? '0.01em' : '-0.005em',
        whiteSpace: 'nowrap',
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
        opacity: inP * out,
        transform: `translate(-50%, ${(1 - inP) * 10}px)`,
      }}
    >
      <span
        style={{
          width: 36,
          height: 36,
          flex: 'none',
          borderRadius: '50%',
          background: 'linear-gradient(135deg, #38bdf8, #2563eb)',
          color: '#06080d',
          display: 'grid',
          placeItems: 'center',
          fontSize: 19,
          fontWeight: 700,
          letterSpacing: 0,
          boxShadow: `0 0 16px rgba(${CYAN_RGB}, 0.45)`,
        }}
      >
        {cur.n}
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {parts.length > 1 ? (
          <>
            <span>{parts[0].trimEnd()}</span>
            <span
              style={{
                display: 'inline-grid',
                placeItems: 'center',
                width: 24,
                height: 24,
                borderRadius: '50%',
                border: '2px solid #7dd3fc',
                color: '#7dd3fc',
                fontSize: 14,
                fontWeight: 700,
              }}
            >
              H
            </span>
            <span>{parts[1].trimStart()}</span>
          </>
        ) : (
          text
        )}
      </span>
    </div>
  )
}

const MARK_PATH =
  'M2 5.28L51.38 5.28L50.43 13.63L56.14 13.32L46.89 53.4L46.89 9.54L26.8 16.96L26.8 58.72L2 58.72ZM46.89 53.87L46.89 58.72L28.37 58.72ZM57.15 17.83L62 17.61L62 18.28L48.74 52.56L48.24 52.56ZM61.52 30.72L62 30.72L62 38.82L49.75 53.12L49.42 52.98Q54.57 41.49 61.52 30.72ZM61.44 45.35L62 45.35L62 47.09L52.33 53.26L52.05 53.03Q56.4 49.05 61.44 45.35ZM61.3 50.59L62 50.59L62 51.52L56.11 53.48L55.92 53.26ZM62 54.24L62 58.72L47.57 58.72Z'

const END_COPY = {
  en: {
    title: 'RightHTML for T3 Code',
    sub: 'Click right on what needs fixing — native right-panel HTML editing with ⌘L chips, zero gateway',
    badge: 'T3 Code Extension',
  },
  zh: {
    title: 'RightHTML · T3 Code 插件',
    sub: '用户直给，AI 直改 — 告别网关与位置描述，在 T3 Code 右侧面板实时协同编辑 HTML',
    badge: 'T3 Code 原生插件',
  },
}
const SITE = 'yixuang.github.io/RightHTML'

function EndCard({ lang, age }: { lang: 'en' | 'zh'; age: number }) {
  const zh = lang === 'zh'
  const L = END_COPY[lang]
  const beam = interpolate(age, [0, 26], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const iconP = interpolate(age, [4, 28], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const titleP = interpolate(age, [22, 46], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const subP = interpolate(age, [40, 66], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const metaP = interpolate(age, [56, 82], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const shimmer = 0.94 + 0.06 * Math.sin(Math.max(0, age - 20) * 0.055)

  return (
    <AbsoluteFill
      style={{
        background: '#030406',
        color: '#ffffff',
        fontFamily: FONT,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: -80,
          width: 1180,
          height: 1120,
          transform: 'translateX(-50%)',
          background:
            'conic-gradient(from 180deg at 50% 0%, transparent 152deg, rgba(210, 228, 255, 0.08) 166deg, rgba(235, 245, 255, 0.22) 180deg, rgba(210, 228, 255, 0.08) 194deg, transparent 208deg)',
          filter: 'blur(34px)',
          opacity: beam * shimmer,
          pointerEvents: 'none',
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: -120,
          width: 640,
          height: 360,
          transform: 'translateX(-50%)',
          background: 'radial-gradient(ellipse at 50% 20%, rgba(235, 246, 255, 0.26), rgba(147, 197, 253, 0.08) 48%, transparent 74%)',
          opacity: beam * shimmer,
          pointerEvents: 'none',
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '57.5%',
          width: 780,
          height: 130,
          transform: 'translate(-50%, -50%)',
          background: 'radial-gradient(ellipse at 50% 50%, rgba(220, 236, 255, 0.18), rgba(148, 197, 255, 0.06) 44%, transparent 72%)',
          filter: 'blur(12px)',
          opacity: beam * iconP * shimmer,
          pointerEvents: 'none',
        }}
      />

      <div
        style={{
          position: 'relative',
          marginTop: -28,
          opacity: iconP,
          transform: `translateY(${(1 - iconP) * 18}px) scale(${0.92 + 0.08 * iconP})`,
        }}
      >
        <div
          style={{
            width: 216,
            height: 216,
            borderRadius: 50,
            background: 'linear-gradient(180deg, #1d212b 0%, #101218 52%, #08090d 100%)',
            border: '1px solid rgba(255, 255, 255, 0.13)',
            boxShadow:
              '0 36px 80px rgba(0, 0, 0, 0.92), 0 0 0 1px rgba(0, 0, 0, 0.8), inset 0 1.5px 1px rgba(255, 255, 255, 0.30), inset 0 -12px 24px rgba(0, 0, 0, 0.55)',
            display: 'grid',
            placeItems: 'center',
            position: 'relative',
          }}
        >
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 50,
              background: 'radial-gradient(ellipse at 50% 0%, rgba(255, 255, 255, 0.14), transparent 52%)',
              pointerEvents: 'none',
            }}
          />
          <svg
            width={118}
            height={118}
            viewBox="0 0 64 64"
            style={{ display: 'block', filter: 'drop-shadow(0 0 18px rgba(255, 255, 255, 0.22))' }}
          >
            <path fill="#ffffff" d={MARK_PATH} />
          </svg>
        </div>
        <div
          style={{
            width: 190,
            height: 20,
            margin: '12px auto 0',
            borderRadius: '50%',
            background: 'radial-gradient(ellipse at 50% 50%, rgba(0, 0, 0, 0.92), transparent 72%)',
            filter: 'blur(5px)',
          }}
        />
      </div>

      <div
        style={{
          marginTop: 34,
          fontSize: zh ? 58 : 60,
          fontWeight: 700,
          letterSpacing: zh ? '0.01em' : '-0.025em',
          lineHeight: 1.15,
          color: '#ffffff',
          textShadow: '0 4px 28px rgba(0, 0, 0, 0.7)',
          opacity: titleP,
          transform: `translateY(${(1 - titleP) * 14}px)`,
        }}
      >
        {L.title}
      </div>

      <div
        style={{
          marginTop: 20,
          maxWidth: 1520,
          paddingInline: 48,
          fontSize: zh ? 30 : 29,
          fontWeight: 450,
          lineHeight: 1.45,
          letterSpacing: zh ? '0.02em' : '-0.005em',
          color: 'rgba(203, 213, 225, 0.72)',
          opacity: subP,
          transform: `translateY(${(1 - subP) * 12}px)`,
        }}
      >
        {L.sub}
      </div>

      <div
        style={{
          marginTop: 42,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 14,
          padding: '10px 24px',
          borderRadius: 999,
          background: 'rgba(255, 255, 255, 0.04)',
          border: '1px solid rgba(255, 255, 255, 0.11)',
          fontSize: 22,
          color: 'rgba(226, 232, 240, 0.76)',
          opacity: metaP,
          transform: `translateY(${(1 - metaP) * 10}px)`,
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: CYAN,
            boxShadow: `0 0 12px ${CYAN}`,
          }}
        />
        <span style={{ fontWeight: 550, color: '#e2e8f0' }}>{L.badge}</span>
        <span style={{ color: 'rgba(255,255,255,0.22)' }}>·</span>
        <span style={{ fontFamily: MONO, fontSize: 21, color: 'rgba(186, 230, 253, 0.85)' }}>{SITE}</span>
      </div>
    </AbsoluteFill>
  )
}

export const Demo = ({ lang, timeline: t }: DemoProps) => {
  const frame = useCurrentFrame()
  if (!t) return null
  const n = t.frames.length
  const moves = cameraTrack(t)
  const ff = Math.min(frame, n - 1)
  const pose = poseAt(ff, moves)
  const fx = clampFocus(pose.x, pose.zoom)
  const fy = clampFocus(pose.y, pose.zoom)
  const tx = (0.5 - fx * pose.zoom) * W
  const ty = (0.5 - fy * pose.zoom) * H
  const file = String(t.frames[ff]).padStart(5, '0')
  const endAge = frame - n
  const X = story.crossfadeFrames
  const mix = interpolate(endAge, [-X, 0], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.quad) })

  return (
    <AbsoluteFill style={{ background: '#030406' }}>
      {endAge < 0 ? (
        <AbsoluteFill style={{ opacity: 1 - mix }}>
          <div style={{ position: 'absolute', left: 0, top: 0, width: W, height: H, transformOrigin: '0 0', transform: `translate(${tx}px, ${ty}px) scale(${pose.zoom})` }}>
            <Img src={staticFile(`${lang}/frames/${file}.jpg`)} style={{ position: 'absolute', inset: 0, width: W, height: H }} />
            <EditGlow t={t} frame={ff} />
            <Caret t={t} frame={ff} />
            <Ripples t={t} frame={ff} />
            <Cursor t={t} frame={ff} />
          </div>
          <Keycaps t={t} frame={ff} />
          <Caption t={t} frame={frame} lang={lang} moves={moves} />
        </AbsoluteFill>
      ) : null}
      {endAge >= -X ? (
        <AbsoluteFill style={{ opacity: mix }}>
          <EndCard lang={lang} age={endAge + X} />
        </AbsoluteFill>
      ) : null}
    </AbsoluteFill>
  )
}
