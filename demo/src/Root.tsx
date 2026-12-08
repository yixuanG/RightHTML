import { Composition, staticFile } from 'remotion'
import story from '../story.json'
import { Demo, type DemoProps, type Timeline } from './Demo'

const load = async ({ props }: { props: DemoProps }) => {
  const res = await fetch(staticFile(`${props.lang}/timeline.json`))
  if (!res.ok) throw new Error(`public/${props.lang}/timeline.json is missing: record the footage first`)
  const timeline = (await res.json()) as Timeline
  return {
    durationInFrames: timeline.frames.length + story.endCardFrames,
    props: { ...props, timeline },
  }
}

export const Root = () => (
  <>
    {(['en', 'zh'] as const).map((lang) => (
      <Composition
        key={lang}
        id={lang === 'en' ? 'DemoEn' : 'DemoZh'}
        component={Demo}
        fps={story.fps}
        width={story.output.width}
        height={story.output.height}
        durationInFrames={story.endCardFrames + 1}
        defaultProps={{ lang, timeline: null } as DemoProps}
        calculateMetadata={load}
      />
    ))}
  </>
)
