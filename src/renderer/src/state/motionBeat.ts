/**
 * The beat every looping animation moves on: 30 times a second, all at once, whatever the screen's refresh rate.
 *
 * A window with anything moving is drawn and presented again at each change. Moving at every refresh of a 120 Hz
 * screen, two windows with a bot at work kept the graphics thread waiting on the screen, and a video beside the chat
 * (Studio's Shelf, Stage and Cut) got no decoded pictures and stopped until the turn ended. So a loop in CSS is
 * stepped, each step one beat long (`animation: pulse 1.4s steps(21) infinite`, test/motionBeat.test.ts checks them
 * all), and the orbs draw once a beat. Loops that started at different moments would still change at different
 * refreshes and add up, so each one's start is moved onto the beat.
 */
export const BEAT_MS = 1000 / 30

/** Which beat a time on the page's clock (an animation frame's, an animation's start) falls in. */
export const beatOf = (ms: number): number => Math.floor(ms / BEAT_MS)

/** Moves the start of each looping CSS animation on the page back onto the beat, as it starts. */
export function keepLoopsOnBeat(page: Document = document): () => void {
  const started = (event: AnimationEvent) => {
    const element = event.target as Element | null
    // A loop on ::before or ::after is found through its element.
    for (const animation of element?.getAnimations?.({ subtree: true }) ?? []) {
      if ((animation as CSSAnimation).animationName !== event.animationName) continue
      if (animation.effect?.getTiming().iterations !== Infinity || typeof animation.startTime !== 'number') continue
      const at = beatOf(animation.startTime) * BEAT_MS
      if (Math.abs(animation.startTime - at) > 0.01) animation.startTime = at
    }
  }
  page.addEventListener('animationstart', started)
  return () => page.removeEventListener('animationstart', started)
}
