import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAlbumCollector } from "./album";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("createAlbumCollector", () => {
  it("hands over a group once it has been quiet", async () => {
    const albums: number[][] = [];
    const collector = createAlbumCollector<number>(20, async (items) => {
      albums.push([...items]);
    });
    collector.add("g", 1);
    await delay(5);
    collector.add("g", 2);
    await delay(5);
    assert.deepEqual(albums, []);
    await delay(40);
    assert.deepEqual(albums, [[1, 2]]);
  });

  it("keeps groups apart", async () => {
    const albums: string[][] = [];
    const collector = createAlbumCollector<string>(1000, async (items) => {
      albums.push([...items]);
    });
    collector.add("a", "a1");
    collector.add("b", "b1");
    collector.add("a", "a2");
    await collector.flush();
    assert.deepEqual(albums, [["a1", "a2"], ["b1"]]);
  });

  it("flush waits for handlers and survives a failing one", async () => {
    let finished = false;
    const collector = createAlbumCollector<number>(1000, async (items) => {
      await delay(10);
      if (items[0] === 1) throw new Error("boom");
      finished = true;
    });
    collector.add("bad", 1);
    collector.add("good", 2);
    await collector.flush();
    assert.equal(finished, true);
  });
});
