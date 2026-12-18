/** Runs tasks strictly one after another, in the order they were queued. A failed task reports to its own caller and does
 *  not stop the ones behind it. Used for everything that makes Hermes rewrite a file: each write is a separate Hermes
 *  process that reads, changes and writes the file back, so two at once could lose one. */
export function serialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return task => {
    const run = tail.then(task)
    tail = run.catch(() => {}) // the queue itself never rejects
    return run
  }
}
