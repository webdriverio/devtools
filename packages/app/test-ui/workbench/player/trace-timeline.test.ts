import type { CommandLog, TracePlayerFrame } from '@wdio/devtools-shared'

import {
  commandContext,
  framesContext,
  playerArchiveContext,
  type PlayerArchive
} from '@/controller/context.js'
import { KBD } from '@/controller/keyboard.js'
import {
  PLAYER_RESTART_EVENT,
  PLAYER_SEEK_ACTION_EVENT,
  PLAYER_SPEED_EVENT,
  PLAYER_STATE_EVENT,
  type PlayerState
} from '@components/browser/trace-timeline-constants.js'
import {
  formatTickLabel,
  formatTimecode,
  tickStep
} from '@components/browser/trace-timeline-utils.js'
import '@components/browser/trace-timeline.js'

import { commandLog } from '../../support/builders.js'
import { mountWithContext, settle } from '../../support/mount.js'
import { playerArchive } from '../../support/trace-archive.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'
import {
  filmstrip,
  FRAME_IMAGES,
  loginTrace,
  PORTRAIT_CAPTURE
} from './fixtures.js'

const TAG = 'wdio-devtools-trace-timeline'
const STRIP = '[data-scrub]'
const THUMB = '.thumb'
const TICK_LABEL = '.ruler span'
const BAR = '.action'
const PREVIEW = '.preview'

type Timeline = HTMLElementTagNameMap[typeof TAG]

const { commands, openLogin, typeUsername, readFlash } = loginTrace
const { frames, first, typing, last } = filmstrip
/** Origin and span of the strip's window, as the component derives them. */
const START = first.timestamp
const DURATION = last.timestamp - START

function mountTimeline(
  timelineCommands: CommandLog[],
  timelineFrames: TracePlayerFrame[],
  archive: PlayerArchive = playerArchive(FRAME_IMAGES)
): Promise<Timeline> {
  return mountWithContext<Timeline>(TAG, [
    { context: commandContext, value: timelineCommands },
    { context: framesContext, value: timelineFrames },
    { context: playerArchiveContext, value: archive }
  ])
}

const imageOf = (thumb: HTMLElement) =>
  thumb.style.backgroundImage.replace(/^url\("?|"?\)$/g, '')

/** The film's images once each has been read from the zip. */
async function loadedThumbs(el: Timeline, count = 1): Promise<string[]> {
  for (let tick = 0; tick < 100; tick++) {
    await settle(el)
    const images = shadowAll(el, THUMB).map(imageOf)
    if (images.length >= count && images.every(Boolean)) {
      return images
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('the film never loaded')
}

const pointerAt = (el: Timeline, type: string, ms: number) => {
  const strip = shadow(el, STRIP)!
  const { left, width } = strip.getBoundingClientRect()
  strip.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      composed: true,
      clientX: left + (ms / DURATION) * width
    })
  )
}

/** Clicks the strip at a moment of the recording. */
async function clickAt(el: Timeline, ms: number): Promise<void> {
  pointerAt(el, 'pointerdown', ms)
  pointerAt(el, 'pointerup', ms)
  await settle(el)
}

/** Where the playhead is, as a share of the strip. */
const playhead = (el: Timeline) =>
  parseFloat(
    shadow(el, '.playhead')!.style.transform.replace('translateX(', '')
  ) / 100

/** The clock the strip mirrors to the controls bar on its next render. */
function nextPlayerState(): Promise<PlayerState> {
  return new Promise((resolve) => {
    window.addEventListener(
      PLAYER_STATE_EVENT,
      (event) => resolve((event as CustomEvent<PlayerState>).detail),
      { once: true }
    )
  })
}

/** The next `show-command` the strip announces, whole: the workbench reads the
 *  command, the Logs panel badges the elapsed offset that comes with it. */
function nextShowCommand(): Promise<CommandEventProps> {
  return new Promise((resolve) => {
    window.addEventListener('show-command', (event) => resolve(event.detail), {
      once: true
    })
  })
}

/** The action the strip asks the workbench to show next. */
const nextShownCommand = (): Promise<CommandLog> =>
  nextShowCommand().then((detail) => detail.command)

const lefts = (els: HTMLElement[]) => els.map((el) => el.style.left)

/** Where the strip puts a wall-clock timestamp: its share of the window, from
 *  the same origin and span the component derives. */
const at = (timestamp: number) => `${((timestamp - START) / DURATION) * 100}%`

/** Ruler ticks as the strip lays them out — one every `tickStep(duration)`, up
 *  to but not including the end of the window. */
function rulerTicks(duration: number): number[] {
  const step = tickStep(duration)
  const ticks: number[] = []
  for (let tick = step; tick < duration; tick += step) {
    ticks.push(tick)
  }
  return ticks
}

const byTimestamp = (entries: CommandLog[]) =>
  [...entries].sort((a, b) => a.timestamp - b.timestamp)

describe('wdio-devtools-trace-timeline', () => {
  describe('opening', () => {
    it('shows the first action of a trace nothing failed in', async () => {
      const shown = nextShownCommand()
      await mountTimeline(commands, frames)

      expect(await shown).toBe(byTimestamp(commands)[0])
    })

    it('shows the action that failed, with the clock moved to it', async () => {
      const failed: CommandLog = {
        ...typeUsername,
        error: { name: 'Error', message: 'no such element' }
      }
      const shown = nextShownCommand()
      const el = await mountTimeline(
        commands.map((command) =>
          command === typeUsername ? failed : command
        ),
        frames
      )
      await settle(el)

      expect(await shown).toBe(failed)
      expect(playhead(el)).toBeCloseTo((failed.timestamp - START) / DURATION)
    })

    it('opens the next trace of a run on its own failure', async () => {
      const el = await mountTimeline(commands, frames)
      await settle(el)
      const failed: CommandLog = {
        ...readFlash,
        error: { name: 'Error', message: 'no such element' }
      }
      const shown = nextShownCommand()
      el.archive = playerArchive(FRAME_IMAGES)
      el.commands = commands.map((command) =>
        command === readFlash ? failed : command
      )

      expect(await shown).toBe(failed)
    })
  })

  describe('filmstrip', () => {
    it('shows each capture from its moment until the page changed', async () => {
      const el = await mountTimeline(commands, frames)

      // The last one, captured in the last instant, gets room of its own.
      expect(lefts(shadowAll(el, THUMB)).slice(0, -1)).toEqual(
        frames.slice(0, -1).map((frame) => at(frame.timestamp))
      )
      const last = shadowAll(el, THUMB)[frames.length - 1]!.style
      expect(parseFloat(last.left) + parseFloat(last.width)).toBe(100)
      expect(parseFloat(last.width)).toBeGreaterThan(0)
    })

    it("renders each frame's image, read from the zip, as its thumbnail", async () => {
      const archive = playerArchive(FRAME_IMAGES)
      const el = await mountTimeline(commands, frames, archive)

      // Wide enough for every one of them.
      el.style.width = '800px'
      const images = await loadedThumbs(el, frames.length)

      expect(images).toEqual(
        frames.map((frame) => archive.entries.cachedUrl(frame.entry))
      )
      expect(images[0]).toMatch(/^blob:/)
    })

    it('holds a placeholder for a frame not read yet', async () => {
      const el = await mountTimeline(commands, frames, playerArchive({}))

      expect(shadowAll(el, THUMB).map(imageOf).some(Boolean)).toBe(false)
      expect(shadowAll(el, THUMB)).toHaveLength(frames.length)
    })

    it('draws no more frames than the entry cache holds at once', async () => {
      const archive = playerArchive(FRAME_IMAGES)
      const big = playerArchive(
        FRAME_IMAGES,
        undefined,
        archive.entries.maxBytes / 4
      )
      const el = await mountTimeline(commands, frames, big)

      expect(shadowAll(el, THUMB)).toHaveLength(3)
    })

    it('reads no image when even one frame is larger than its share of the cache', async () => {
      const archive = playerArchive(FRAME_IMAGES)
      const huge = playerArchive(
        FRAME_IMAGES,
        undefined,
        archive.entries.maxBytes * 2
      )
      const el = await mountTimeline(commands, frames, huge)
      await new Promise((resolve) => setTimeout(resolve, 50))
      await settle(el)

      expect(shadowAll(el, THUMB).length).toBeGreaterThan(0)
      expect(shadowAll(el, THUMB).map(imageOf).some(Boolean)).toBe(false)
      expect(huge.entries.cachedUrl(frames[0]!.entry)).toBeUndefined()
    })

    it('releases its frames to the cache when it leaves the page', async () => {
      const images = {
        ...FRAME_IMAGES,
        'resources/other.png': FRAME_IMAGES['resources/frame.png']!
      }
      const archive = playerArchive(images, undefined, undefined, 1)
      const el = await mountTimeline(commands, frames, archive)
      await loadedThumbs(el)

      el.remove()
      await archive.entries.url('resources/other.png')

      expect(archive.entries.cachedUrl(frames[0]!.entry)).toBeUndefined()
    })

    it('draws no more frames than fit the strip', async () => {
      const many = Array.from({ length: 400 }, (_, i) => ({
        timestamp: START + i * 5,
        entry: frames[i % frames.length]!.entry
      }))
      const el = await mountTimeline(commands, many)
      el.style.width = '300px'
      el.style.height = '100px'
      // The strip is measured by a ResizeObserver, which reports after layout.
      for (let frame = 0; frame < 30; frame++) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
        await settle(el)
        if (shadowAll(el, THUMB).length < many.length / 4) {
          break
        }
      }

      const drawn = shadowAll(el, THUMB)
      expect(drawn.length).toBeLessThan(many.length / 4)
      expect(drawn[0]!.style.left).toBe('0%')
      const last = drawn[drawn.length - 1]!.style
      expect(parseFloat(last.left) + parseFloat(last.width)).toBeCloseTo(100)
    })

    it('says so when the trace captured no frames', async () => {
      const el = await mountTimeline(commands, [])

      expect(shadowAll(el, THUMB)).toHaveLength(0)
      expect(text(shadow(el, STRIP))).toContain('No frames captured')
    })

    it('renders a single captured frame at the start of the strip', async () => {
      const el = await mountTimeline([], [first])
      const thumbs = shadowAll(el, THUMB)

      expect(thumbs).toHaveLength(1)
      expect(thumbs[0].style.left).toBe('0%')
      expect(thumbs[0].style.width).toBe('100%')
    })

    it('fits more of a narrow capture than of a wide one', async () => {
      const many = Array.from({ length: 400 }, (_, i) => ({
        timestamp: START + i * 5,
        entry: frames[i % frames.length]!.entry
      }))
      const drawnFor = async (frameSize: PlayerArchive['frameSize']) => {
        const el = await mountTimeline(
          commands,
          many,
          playerArchive(FRAME_IMAGES, frameSize)
        )
        // The strip is measured by a ResizeObserver, which reports after layout.
        for (let frame = 0; frame < 3; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve))
          await settle(el)
        }
        return shadowAll(el, THUMB).length
      }

      expect(await drawnFor(PORTRAIT_CAPTURE)).toBeGreaterThan(
        await drawnFor(undefined)
      )
    })
  })

  describe('pointing at the strip', () => {
    it('shows the page at that moment, larger, with the action that ran then', async () => {
      const archive = playerArchive(FRAME_IMAGES)
      const el = await mountTimeline(commands, frames, archive)
      await loadedThumbs(el)

      pointerAt(el, 'pointermove', typing.timestamp - START)
      await settle(el)

      const preview = shadow(el, PREVIEW)!
      expect(preview.matches(':popover-open')).toBe(true)
      expect(shadow(el, `${PREVIEW} img`)?.getAttribute('src')).toBe(
        archive.entries.cachedUrl(typing.entry)
      )
      expect(text(preview)).toContain(formatTimecode(typing.timestamp - START))
      expect(text(preview)).toContain(typeUsername.command)
    })

    it('leaves the clock where it is, and closes when the pointer leaves', async () => {
      const el = await mountTimeline(commands, frames)
      const before = el.currentMs

      pointerAt(el, 'pointermove', 1000)
      await settle(el)
      pointerAt(el, 'pointerleave', 1000)
      await settle(el)

      expect(el.currentMs).toBe(before)
      expect(shadow(el, PREVIEW)!.matches(':popover-open')).toBe(false)
    })
  })

  it('tells a screen reader the time and the action the playhead is on', async () => {
    const el = await mountTimeline(commands, frames)

    await clickAt(el, typing.timestamp - START)

    const strip = shadow(el, STRIP)!
    expect(strip.getAttribute('role')).toBe('slider')
    expect(strip.getAttribute('aria-valuenow')).toBe(
      String(typing.timestamp - START)
    )
    expect(strip.getAttribute('aria-valuetext')).toContain(typeUsername.command)
  })

  describe('action bars', () => {
    const spanned = (
      command: string,
      from: number,
      to: number,
      extra: Partial<CommandLog> = {}
    ) => commandLog({ command, startTime: from, timestamp: to, ...extra })
    const share = (ms: number) => ((ms - START) / DURATION) * 100

    it('draws each action from when it started to when it finished', async () => {
      const el = await mountTimeline(
        [spanned('click', START + 300, START + 500)],
        frames
      )

      const [bar] = shadowAll<HTMLElement>(el, BAR)
      expect(parseFloat(bar.style.left)).toBeCloseTo(share(START + 300))
      expect(parseFloat(bar.style.width)).toBeCloseTo(
        share(START + 500) - share(START + 300)
      )
      expect(text(bar)).toBe('click')
    })

    it('draws one bar for an action that ran others inside it', async () => {
      const el = await mountTimeline(
        [
          spanned('findElement', START + 110, START + 120),
          spanned('waitUntil', START + 100, START + 400)
        ],
        frames
      )

      expect(texts(el, BAR)).toEqual(['waitUntil'])
    })

    it('colours a failure over what kind of action it was', async () => {
      const el = await mountTimeline(
        [
          spanned('setValue', START + 100, START + 200),
          spanned('click', START + 200, START + 300, {
            point: { x: 1, y: 1 }
          } as Partial<CommandLog>),
          spanned('setValue', START + 300, START + 400, {
            error: { name: 'Error', message: 'no such element' }
          })
        ],
        frames
      )

      expect(shadowAll(el, BAR).map((bar) => bar.classList.item(1))).toEqual([
        'keyboard',
        'pointer',
        'failed'
      ])
    })

    it('draws none for a trace without commands', async () => {
      const el = await mountTimeline([], frames)

      expect(shadowAll(el, BAR)).toHaveLength(0)
    })
  })

  describe('ruler', () => {
    it('labels the ruler at the interval that fits the recording', async () => {
      const el = await mountTimeline(commands, frames)

      // 2000ms over the 14 divisions the ruler aims for lands on the 250ms step.
      expect(tickStep(DURATION)).toBe(250)
      expect(texts(el, TICK_LABEL)).toEqual(
        rulerTicks(DURATION).map(formatTickLabel)
      )
      expect(texts(el, TICK_LABEL)).toEqual([
        '250ms',
        '500ms',
        '750ms',
        '1.0s',
        '1.3s',
        '1.5s',
        '1.8s'
      ])
    })

    it('positions each ruler label at its tick', async () => {
      const el = await mountTimeline(commands, frames)

      expect(lefts(shadowAll(el, TICK_LABEL))).toEqual(
        rulerTicks(DURATION).map((tick) => `${(tick / DURATION) * 100}%`)
      )
    })

    it('draws no ruler at all for an empty trace', async () => {
      const el = await mountTimeline([], [])

      expect(texts(el, TICK_LABEL)).toEqual([])
      expect(text(shadow(el, STRIP))).toContain('No frames captured')
    })
  })

  describe('selection', () => {
    it('announces the first action as soon as commands arrive', async () => {
      const shown = nextShownCommand()

      await mountTimeline(commands, frames)

      expect(await shown).toEqual(openLogin)
    })

    it('announces the action running at the moment clicked', async () => {
      const el = await mountTimeline(commands, frames)
      const shown = nextShownCommand()

      await clickAt(el, typing.timestamp - START)

      expect(await shown).toEqual(typeUsername)
    })

    it('moves the clock to an action picked elsewhere, and stops playing', async () => {
      const el = await mountTimeline(commands, frames)
      window.dispatchEvent(new CustomEvent(KBD.togglePlay))
      let announced = 0
      const count = () => announced++

      window.dispatchEvent(
        new CustomEvent('show-command', { detail: { command: typeUsername } })
      )
      window.addEventListener('show-command', count)
      await settle(el)
      await new Promise((resolve) => requestAnimationFrame(resolve))
      window.removeEventListener('show-command', count)

      expect(el.playing).toBe(false)
      expect(el.currentMs).toBe(typeUsername.timestamp - START)
      expect(announced).toBe(0)
    })

    it('steps on from an action picked elsewhere', async () => {
      const el = await mountTimeline(commands, frames)
      window.dispatchEvent(
        new CustomEvent('show-command', { detail: { command: openLogin } })
      )
      await settle(el)
      const shown = nextShownCommand()

      window.dispatchEvent(new CustomEvent(KBD.step, { detail: { dir: 1 } }))

      const sorted = byTimestamp(commands)
      expect(await shown).toBe(sorted[sorted.indexOf(openLogin) + 1])
    })

    it('leaves the clock for an action of another trace', async () => {
      const el = await mountTimeline(commands, frames)
      window.dispatchEvent(
        new CustomEvent('show-command', {
          detail: { command: { ...readFlash } }
        })
      )
      await settle(el)

      expect(el.currentMs).toBe(0)
    })

    it('does not re-announce the action already selected', async () => {
      const el = await mountTimeline(commands, frames)
      let announced = 0
      const count = () => {
        announced += 1
      }
      window.addEventListener('show-command', count)

      // The frame at 500ms still falls after `url` and before `$`.
      await clickAt(el, frames[1].timestamp - START)
      window.removeEventListener('show-command', count)

      expect(announced).toBe(0)
    })
  })

  describe('playback clock', () => {
    it('steps the clock to the next action', async () => {
      const el = await mountTimeline(commands, frames)
      const state = nextPlayerState()

      window.dispatchEvent(new CustomEvent(KBD.step, { detail: { dir: 1 } }))
      await settle(el)

      expect((await state).currentMs).toBe(openLogin.timestamp - START)
    })

    it('jumps the clock to the end of the recording', async () => {
      const el = await mountTimeline(commands, frames)
      const state = nextPlayerState()

      window.dispatchEvent(new CustomEvent(KBD.jump, { detail: { to: 'end' } }))
      await settle(el)

      expect(await state).toMatchObject({
        currentMs: DURATION,
        duration: DURATION
      })
    })

    it('parks the playhead at the clock position', async () => {
      const el = await mountTimeline(commands, frames)

      window.dispatchEvent(new CustomEvent(KBD.jump, { detail: { to: 'end' } }))
      await settle(el)

      expect(playhead(el)).toBe(1)
    })

    it('returns the clock to the start on restart', async () => {
      const el = await mountTimeline(commands, frames)
      const jumped = nextPlayerState()
      window.dispatchEvent(new CustomEvent(KBD.jump, { detail: { to: 'end' } }))
      await jumped

      const restarted = nextPlayerState()
      window.dispatchEvent(new CustomEvent(PLAYER_RESTART_EVENT))
      await settle(el)

      expect(await restarted).toMatchObject({ currentMs: 0, playing: false })
    })

    it('takes its playback speed from the controls bar', async () => {
      const el = await mountTimeline(commands, frames)
      const state = nextPlayerState()

      window.dispatchEvent(
        new CustomEvent(PLAYER_SPEED_EVENT, { detail: { value: 2 } })
      )
      await settle(el)

      expect((await state).speed).toBe(2)
    })

    it('reports playing while the clock runs and stops on the second toggle', async () => {
      await mountTimeline(commands, frames)

      const started = nextPlayerState()
      window.dispatchEvent(new CustomEvent(KBD.togglePlay))
      expect((await started).playing).toBe(true)

      const stopped = nextPlayerState()
      window.dispatchEvent(new CustomEvent(KBD.togglePlay))
      expect((await stopped).playing).toBe(false)
    })
  })

  describe('following a trace link', () => {
    const withIds = (list: CommandLog[]) =>
      list.map((command, i) => ({ ...command, callId: `call@${i + 1}` }))
    const seek = (callId: string) =>
      window.dispatchEvent(
        new CustomEvent<string>(PLAYER_SEEK_ACTION_EVENT, { detail: callId })
      )

    it('moves to the linked action', async () => {
      const linked = withIds(commands)
      const target = linked[commands.indexOf(typeUsername)]
      const el = await mountTimeline(linked, frames)
      const shown = nextShowCommand()

      seek(target.callId)

      const detail = await shown
      expect(detail.command).toBe(target)
      expect(el.currentMs).toBe(target.timestamp - START)
    })

    it('keeps the linked action when the first frame re-syncs at the same clock', async () => {
      const linked = withIds(commands)
      const target = linked[commands.indexOf(typeUsername)]
      const seen: CommandLog[] = []
      const record = (event: CustomEvent<CommandEventProps>) =>
        seen.push(event.detail.command)

      const el = await mountTimeline(linked, frames)
      window.addEventListener('show-command', record)
      seek(target.callId)
      await new Promise((resolve) => requestAnimationFrame(resolve))
      await settle(el)
      window.removeEventListener('show-command', record)

      expect(seen).toEqual([target])
    })

    it('restarts from the first action after following a link', async () => {
      const linked = withIds(commands)
      await mountTimeline(linked, frames)
      seek(linked[commands.indexOf(readFlash)].callId)
      const shown = nextShownCommand()

      window.dispatchEvent(new CustomEvent(PLAYER_RESTART_EVENT))

      expect(await shown).toBe(linked[commands.indexOf(openLogin)])
    })

    it('announces the last action again when played through after a link to it', async () => {
      // No frames, so the last action ends the recording and the link parks the clock at its end.
      const linked = withIds(commands)
      const sorted = [...linked].sort((a, b) => a.timestamp - b.timestamp)
      const last = sorted[sorted.length - 1]
      const el = await mountTimeline(linked, [])
      seek(last.callId)
      await settle(el)
      window.dispatchEvent(
        new CustomEvent(PLAYER_SPEED_EVENT, { detail: { value: 5 } })
      )
      const seen: CommandLog[] = []
      const record = (event: CustomEvent<CommandEventProps>) =>
        seen.push(event.detail.command)
      window.addEventListener('show-command', record)

      window.dispatchEvent(new CustomEvent(KBD.togglePlay))
      const deadline = Date.now() + 5_000
      while ((el.playing || !seen.length) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      window.removeEventListener('show-command', record)

      expect(seen[seen.length - 1]).toBe(last)
    })

    it('ignores an id the trace does not hold', async () => {
      const el = await mountTimeline(withIds(commands), frames)
      const before = el.currentMs
      let announced = 0
      const count = () => announced++
      window.addEventListener('show-command', count)

      seek('call@99')
      await settle(el)
      window.removeEventListener('show-command', count)

      expect(announced).toBe(0)
      expect(el.currentMs).toBe(before)
    })
  })
})
