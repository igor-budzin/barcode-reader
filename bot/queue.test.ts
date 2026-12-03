import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSerialQueue } from "./queue";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("createSerialQueue", () => {
  it("runs tasks one at a time in order", async () => {
    const queue = createSerialQueue();
    const events: string[] = [];
    const task = (name: string, ms: number) => async () => {
      events.push(`start ${name}`);
      await delay(ms);
      events.push(`end ${name}`);
      return name;
    };
    const results = await Promise.all([queue.run(task("a", 20)), queue.run(task("b", 1)), queue.run(task("c", 5))]);
    assert.deepEqual(results, ["a", "b", "c"]);
    assert.deepEqual(events, ["start a", "end a", "start b", "end b", "start c", "end c"]);
  });

  it("keeps going after a task fails", async () => {
    const queue = createSerialQueue();
    const failed = queue.run(async () => {
      throw new Error("boom");
    });
    const next = queue.run(async () => "ok");
    await assert.rejects(failed, /boom/);
    assert.equal(await next, "ok");
  });

  it("reports size and idles when drained", async () => {
    const queue = createSerialQueue();
    void queue.run(() => delay(5));
    void queue.run(() => delay(5));
    assert.equal(queue.size, 2);
    await queue.idle();
    assert.equal(queue.size, 0);
  });
});
