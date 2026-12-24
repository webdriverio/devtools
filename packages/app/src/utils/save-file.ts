/** Hands the browser a file to save, built in the page. */
export function saveFile(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // The save reads the URL after this task.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
