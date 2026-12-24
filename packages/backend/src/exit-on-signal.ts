/** Ends a server the user stops with Ctrl-C as a success; the default is to die by the signal, which a package manager reports as a failed command. Exiting also runs the 'exit' handlers, which remove this dashboard's record for `devtools-mcp`. */
export function exitCleanlyOnSignal(message?: string): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    // Not `once`: a package manager passes on a Ctrl-C the terminal already sent, and the second would then kill the exit half way.
    process.on(signal, () => {
      if (message) {
        console.log(message)
      }
      process.exit(0)
    })
  }
}
