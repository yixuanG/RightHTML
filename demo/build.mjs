#!/usr/bin/env node
// Rebuilds the RightHTML demo: footage, the Remotion edit, and every shipped file.
//
//   node demo/build.mjs [--lang en|zh] [--skip-record] [--review <dir>]
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import story from './story.json' with { type: 'json' }

const DEMO = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(DEMO, '..')
const OUT = path.join(DEMO, 'out')
const SITE = path.join(REPO, 'site/assets')
const GIF = path.join(REPO, 'docs/demo.gif')
const MP4_LIMIT = 7_000_000
const GIF_LIMIT = 6_000_000

const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const LANGS = argv.includes('--lang') ? [option('--lang', 'en') === 'zh' ? 'zh' : 'en'] : ['en', 'zh']
const SKIP_RECORD = argv.includes('--skip-record')
const REVIEW = option('--review', '') && path.resolve(option('--review', ''))

const FFMPEG =
  process.env.FFMPEG_PATH ||
  ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => existsSync(p)) ||
  'ffmpeg'
const GIFSICLE =
  process.env.GIFSICLE_PATH || ['/opt/homebrew/bin/gifsicle', '/usr/local/bin/gifsicle', '/usr/bin/gifsicle'].find((p) => existsSync(p))
const ffmpeg = (args) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] })
const node = (args, cwd = REPO) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
const size = async (file) => (await fs.stat(file)).size
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`
const log = (m) => console.log(`build: ${m}`)

const timelineOf = async (lang) => JSON.parse(await fs.readFile(path.join(DEMO, 'public', lang, 'timeline.json'), 'utf8'))
// Hero poster: full dual-pane dark T3 Code + RightHTML right as the crimson alert KPI card
// lands and the luminous cyan highlight sweeps across it.
const posterFrame = (t) => (t.markers.settled1 != null ? t.markers.settled1 + 14 : t.keys[t.keys.length - 1].f - 8)

async function main() {
  await fs.mkdir(OUT, { recursive: true })
  await fs.mkdir(SITE, { recursive: true })
  await fs.mkdir(path.dirname(GIF), { recursive: true })

  if (!SKIP_RECORD) {
    if (existsSync(path.join(REPO, 'node_modules/vite/bin/vite.js'))) {
      log('building web/dist')
      node([path.join(REPO, 'node_modules/vite/bin/vite.js'), 'build', 'web', '--logLevel', 'warn'])
    }
    for (const lang of LANGS) {
      log(`recording ${lang} footage`)
      node([path.join(DEMO, 'record/footage.mjs'), '--lang', lang])
    }
  }

  const { bundle } = await import('@remotion/bundler')
  const { renderMedia, selectComposition } = await import('@remotion/renderer')
  log('bundling the composition')
  const serveUrl = await bundle({ entryPoint: path.join(DEMO, 'src/index.ts'), publicDir: path.join(DEMO, 'public') })

  const results = []
  for (const lang of LANGS) {
    const id = lang === 'en' ? 'DemoEn' : 'DemoZh'
    const inputProps = { lang, timeline: null }
    const composition = await selectComposition({ serveUrl, id, inputProps })
    const master = path.join(OUT, `${lang}.master.mp4`)
    log(`rendering ${id} (${composition.durationInFrames} frames)`)
    let last = -1
    await renderMedia({
      serveUrl,
      composition,
      inputProps,
      codec: 'h264',
      crf: 12,
      pixelFormat: 'yuv420p',
      imageFormat: 'jpeg',
      jpegQuality: 95,
      muted: true,
      outputLocation: master,
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 20) * 5
        if (pct !== last) process.stdout.write(`\r${id}: ${(last = pct)}%`)
      },
    })
    process.stdout.write('\n')

    const mp4 = path.join(SITE, `demo.${lang}.mp4`)
    let crf = 22
    for (;;) {
      ffmpeg(['-i', master, '-an', '-c:v', 'libx264', '-preset', 'slower', '-tune', 'animation', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-movflags', '+faststart', mp4])
      if ((await size(mp4)) < MP4_LIMIT || crf >= 34) break
      crf += 1
    }
    const t = await timelineOf(lang)
    const poster = path.join(SITE, `demo.${lang}.jpg`)
    ffmpeg(['-i', master, '-vf', `select=eq(n\\,${posterFrame(t)})`, '-frames:v', '1', '-q:v', '2', poster])
    results.push({ lang, mp4, crf, frames: composition.durationInFrames, size: await size(mp4), poster: await size(poster) })

    if (lang === 'en') {
      let gif
      for (const [fps, colors, width] of [[12, 128, 860], [10, 128, 860], [10, 96, 860], [10, 96, 800], [10, 96, 760], [10, 96, 720], [8, 96, 720]]) {
        ffmpeg([
          '-i', master,
          '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
          '-loop', '0', GIF,
        ])
        if (GIFSICLE) execFileSync(GIFSICLE, ['-O3', '--lossy=30', '-b', GIF])
        gif = { gif: GIF, fps, colors, width, size: await size(GIF) }
        if (gif.size < GIF_LIMIT) break
      }
      results.push(gif)
    }
    if (REVIEW) await review(lang, master, t)
  }

  for (const r of results) {
    if (r.gif) log(`${path.relative(REPO, r.gif)}  ${mb(r.size)}  ${r.width} px, ${r.fps} fps, ${r.colors} colours`)
    else log(`${path.relative(REPO, r.mp4)}  ${mb(r.size)}  crf ${r.crf}  ${(r.frames / story.fps).toFixed(2)} s  (poster ${(r.poster / 1024).toFixed(0)} KB)`)
  }
  if (results.some((r) => r.size >= (r.gif ? GIF_LIMIT : MP4_LIMIT))) throw new Error('an output is over its size limit')
}

async function review(lang, master, t) {
  await fs.mkdir(REVIEW, { recursive: true })
  const m = t.markers
  const c = story.camera
  const end = t.frames.length
  const keys = t.keys.map((k) => k.f)
  const stills = {
    '00-whole-frame': m.enter - 4,
    '02-inline-edit': m.typed - 6,
    '05-saved': m.saved + 10,
    '10-cmdL1': keys[1] + 2,
    '11-instruction1': m.typed1 + 8,
    '14-chip1-landed': m.chip1 + 24,
    '19-instruction2': m.typed2 + 8,
    '22-two-chips-card1': m.hover1 + 24,
    '23-two-chips-card2': m.hover2 + 30,
    '27-edits-landed': m.updated + 12,
    '30-locate1-flash': m.settled1 + 14,
    '33-locate2-flash': m.locatePush + c.pushFrames + 8,
    '36-end-card': end + story.endCardFrames - 20,
  }
  for (const [name, n] of Object.entries(stills)) {
    if (n == null || Number.isNaN(n)) continue
    ffmpeg(['-i', master, '-vf', `select=eq(n\\,${n})`, '-frames:v', '1', path.join(REVIEW, `${lang}-${name}.png`)])
  }
  const total = end + story.endCardFrames
  const shots = Math.ceil(total / 30)
  ffmpeg(['-i', master, '-vf', `select=not(mod(n\\,30)),scale=384:240,tile=6x${Math.ceil(shots / 6)}:padding=4:color=#08090c`, '-frames:v', '1', path.join(REVIEW, `${lang}-contact-0.5s.png`)])
}

main().catch((e) => {
  console.error(e?.stack || e?.message || e)
  process.exit(1)
})
