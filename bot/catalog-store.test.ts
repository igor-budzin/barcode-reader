import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { CatalogStoreError, createFileCatalogStore } from "./catalog-store";
import { parseCatalog, type SpreadsheetFormat } from "./spreadsheet";

const USER = 111;
const csv = (text: string) => new TextEncoder().encode(text);
const parse = async (bytes: Uint8Array, format: SpreadsheetFormat) => parseCatalog(bytes, format);

describe("createFileCatalogStore", () => {
  let dir: string;
  let clock: number;
  const store = () => createFileCatalogStore({ dir, parse, now: () => new Date(clock++) });
  const upload = (text: string, fileName = "stock.csv") => {
    const bytes = csv(text);
    return { file: { bytes, fileName, format: "csv" as const }, catalog: parseCatalog(bytes, "csv") };
  };

  beforeEach(async () => {
    // A directory that does not exist yet: the first save creates it.
    dir = join(await mkdtemp(join(tmpdir(), "catalog-store-")), "uploads");
    clock = Date.UTC(2026, 11, 3);
  });
  afterEach(() => rm(join(dir, ".."), { recursive: true, force: true }));

  it("returns undefined before the first upload", async () => {
    assert.equal(await store().get(USER), undefined);
  });

  it("saves the file and reads it back after a restart", async () => {
    const { file, catalog } = upload("SN,Model\nA1,Switch\n");
    const saved = await store().save(USER, file, catalog);
    assert.equal(saved.meta.fileName, "stock.csv");
    assert.equal(saved.meta.uploadedAt, "2026-12-03T00:00:00.000Z");

    const reloaded = await store().get(USER);
    assert.equal(reloaded?.meta.fileName, "stock.csv");
    assert.equal(reloaded?.catalog.rows[0].sn, "A1");
  });

  it("replaces the previous file and deletes it from disk", async () => {
    const s = store();
    const first = upload("SN\nOLD\n", "old.csv");
    await s.save(USER, first.file, first.catalog);
    const second = upload("SN\nNEW\n", "new.csv");
    const saved = await s.save(USER, second.file, second.catalog);

    assert.deepEqual((await readdir(dir)).sort(), [`${USER}.json`, saved.meta.storedFile].sort());
    assert.equal((await store().get(USER))?.catalog.rows[0].sn, "NEW");
  });

  it("removes a user's file and metadata, and reports whether there was one", async () => {
    const s = store();
    const { file, catalog } = upload("SN\nA\n");
    await s.save(USER, file, catalog);
    const other = upload("SN\nB\n");
    await s.save(222, other.file, other.catalog);

    assert.equal(await s.remove(USER), true);
    assert.equal(await s.get(USER), undefined);
    assert.equal(await store().get(USER), undefined);
    assert.ok((await readdir(dir)).every((name) => name.startsWith("222")));
    assert.equal(await s.remove(USER), false);
  });

  it("removes nothing when nothing was ever uploaded", async () => {
    assert.equal(await store().remove(USER), false);
  });

  it("keeps users apart", async () => {
    const s = store();
    const a = upload("SN\nA\n");
    await s.save(USER, a.file, a.catalog);
    assert.equal(await s.get(222), undefined);
  });

  it("refuses metadata pointing outside the user's files", async () => {
    const { file, catalog } = upload("SN\nA\n");
    await store().save(USER, file, catalog);
    await writeFile(
      join(dir, `${USER}.json`),
      JSON.stringify({ fileName: "x", format: "csv", uploadedAt: "", storedFile: "../secret.csv" }),
    );
    await assert.rejects(store().get(USER), CatalogStoreError);
  });
});
