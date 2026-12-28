/** Makes a change of what the page shows as one cross-fade, where the browser can and motion is wanted. */
export async function crossfade(update: () => unknown): Promise<void> {
  if (
    !document.startViewTransition ||
    document.hidden ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    await update()
    return
  }
  const transition = document.startViewTransition(async () => {
    await update()
  })
  // Rejected when the next change cuts this one short, which is no failure.
  transition.ready.catch(() => {})
  await transition.updateCallbackDone
}
