/**
 * Collects the messages of a Telegram album (media group) into one batch.
 *
 * Telegram delivers an album as separate updates sharing a
 * `media_group_id`, with no marker for the last one. The collector waits
 * until no new part has arrived for `quietMs`, then hands over the whole
 * group at once.
 */
export interface AlbumCollector<T> {
  /** Adds one part of the group `groupId`, restarting its quiet timer. */
  add(groupId: string, item: T): void;
  /** Hands over every pending group now and waits until all handlers settle. Used on shutdown. */
  flush(): Promise<void>;
}

/**
 * @param onAlbum receives a group's items in arrival order. Errors must be
 *   handled inside: a rejection is ignored so one album cannot affect another.
 */
export function createAlbumCollector<T>(
  quietMs: number,
  onAlbum: (items: readonly T[]) => Promise<void>,
): AlbumCollector<T> {
  const pending = new Map<string, { readonly items: T[]; timer: ReturnType<typeof setTimeout> }>();
  const running = new Set<Promise<void>>();

  const release = (groupId: string) => {
    const group = pending.get(groupId);
    if (!group) return;
    clearTimeout(group.timer);
    pending.delete(groupId);
    const done = onAlbum(group.items)
      .catch(() => undefined)
      .finally(() => running.delete(done));
    running.add(done);
  };

  return {
    add(groupId, item) {
      const group = pending.get(groupId);
      if (group) {
        group.items.push(item);
        clearTimeout(group.timer);
        group.timer = setTimeout(() => release(groupId), quietMs);
      } else {
        pending.set(groupId, { items: [item], timer: setTimeout(() => release(groupId), quietMs) });
      }
    },
    async flush() {
      for (const groupId of [...pending.keys()]) release(groupId);
      await Promise.all(running);
    },
  };
}
