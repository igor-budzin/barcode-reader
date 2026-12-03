/**
 * Runs async tasks one at a time, in arrival order.
 *
 * Decoding is CPU-bound and allocates several full-size image buffers, so
 * running images concurrently would not finish sooner but would multiply
 * peak memory. One at a time keeps memory bounded on a small instance.
 */
export interface SerialQueue {
  /** Queues `task`; resolves or rejects with its result. */
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Resolves once every queued task has settled. */
  idle(): Promise<void>;
  /** Number of tasks queued or running. */
  readonly size: number;
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  let size = 0;
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      size++;
      const result = tail.then(task).finally(() => {
        size--;
      });
      // The chain must survive a failed task.
      tail = result.catch(() => undefined);
      return result;
    },
    idle: () => tail.then(() => undefined),
    get size() {
      return size;
    },
  };
}
