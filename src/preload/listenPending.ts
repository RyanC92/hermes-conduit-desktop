/** Subscribe before taking the backlog. Both mount and wake-ups use the same atomic drain,
 * so a missed wake-up during startup or two overlapping takes can't lose or duplicate an item. */
export function listenPending<T>(
  subscribe: (wake: () => void) => () => void,
  take: () => Promise<T[]>,
  receive: (item: T) => void
): () => void {
  const drain = () => {
    void take().then(items => items.forEach(item => receive(item))).catch(() => undefined)
  }
  const unsubscribe = subscribe(drain)
  drain()
  return unsubscribe
}
