/**
 * Keeps each user's uploaded spreadsheet on disk, one per Telegram user ID,
 * with a parsed copy cached in memory.
 *
 * Layout in the uploads directory:
 *
 *   <userId>.json                    metadata; points at the current file
 *   <userId>-<uploadedAtMs>.<ext>    the uploaded file, bytes unchanged
 *
 * A new upload is written under a new name and becomes current only when
 * the metadata is renamed into place, so a crash mid-upload leaves the
 * previous file in use. Older files are deleted afterwards. Removal works the
 * other way round: the metadata goes first, so a half-finished removal
 * leaves no catalog rather than a broken one.
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Catalog, SpreadsheetFormat } from "./spreadsheet";

export interface CatalogMeta {
  /** File name as the user sent it, shown back to them. */
  readonly fileName: string;
  readonly format: SpreadsheetFormat;
  /** ISO 8601 upload time. */
  readonly uploadedAt: string;
  /** Name of the stored file inside the uploads directory. */
  readonly storedFile: string;
}

export interface StoredCatalog {
  readonly meta: CatalogMeta;
  readonly catalog: Catalog;
}

export interface UploadedFile {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly format: SpreadsheetFormat;
}

export interface CatalogStore {
  /** The user's current catalog, or `undefined` if they have not uploaded one. */
  get(userId: number): Promise<StoredCatalog | undefined>;
  /** Makes `file` (already parsed into `catalog`) the user's catalog, replacing any previous one. */
  save(userId: number, file: UploadedFile, catalog: Catalog): Promise<StoredCatalog>;
  /** Deletes the user's catalog. Resolves `true` if there was one. */
  remove(userId: number): Promise<boolean>;
}

/** The stored metadata is unreadable: the file was edited by hand or written by another version. */
export class CatalogStoreError extends Error {
  readonly _tag = "CatalogStoreError";
  constructor(
    readonly userId: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`Catalog of user ${userId}: ${message}`, options);
    this.name = "CatalogStoreError";
  }
}

export interface FileCatalogStoreOptions {
  readonly dir: string;
  /** Parses a stored file after a restart. Injected so the server can run it through its work queue. */
  readonly parse: (bytes: Uint8Array, format: SpreadsheetFormat) => Promise<Catalog>;
  readonly now?: () => Date;
}

export function createFileCatalogStore(options: FileCatalogStoreOptions): CatalogStore {
  const { dir, parse, now = () => new Date() } = options;
  const cache = new Map<number, StoredCatalog>();
  const metaPath = (userId: number) => join(dir, `${userId}.json`);

  return {
    async get(userId) {
      const cached = cache.get(userId);
      if (cached) return cached;

      let raw: string;
      try {
        raw = await readFile(metaPath(userId), "utf8");
      } catch (err) {
        if (isNotFound(err)) return undefined;
        throw err;
      }
      const meta = parseMeta(userId, raw);
      const catalog = await parse(await readFile(join(dir, meta.storedFile)), meta.format);
      const stored = { meta, catalog };
      cache.set(userId, stored);
      return stored;
    },

    async save(userId, file, catalog) {
      const uploadedAt = now();
      const meta: CatalogMeta = {
        fileName: file.fileName,
        format: file.format,
        uploadedAt: uploadedAt.toISOString(),
        storedFile: `${userId}-${uploadedAt.getTime()}.${file.format}`,
      };
      await mkdir(dir, { recursive: true });
      await writeAtomically(join(dir, meta.storedFile), file.bytes);
      await writeAtomically(metaPath(userId), JSON.stringify(meta, null, 2));

      const stored = { meta, catalog };
      cache.set(userId, stored);
      await removeOlderFiles(dir, userId, meta.storedFile);
      return stored;
    },

    async remove(userId) {
      cache.delete(userId);
      let existed = true;
      try {
        await rm(metaPath(userId));
      } catch (err) {
        if (!isNotFound(err)) throw err;
        existed = false;
      }
      try {
        await removeOlderFiles(dir, userId, undefined);
      } catch (err) {
        // Nothing was ever uploaded, so the directory does not exist.
        if (!isNotFound(err)) throw err;
      }
      return existed;
    },
  };
}

/** Writes to a temporary name, then renames: readers never see a half-written file. */
async function writeAtomically(path: string, data: Uint8Array | string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

/** Deletes the user's stored files, except `keep`. */
async function removeOlderFiles(dir: string, userId: number, keep: string | undefined): Promise<void> {
  const prefix = `${userId}-`;
  for (const name of await readdir(dir)) {
    if (name.startsWith(prefix) && name !== keep) await rm(join(dir, name), { force: true });
  }
}

const FORMATS: ReadonlySet<string> = new Set<SpreadsheetFormat>(["xlsx", "xls", "csv"]);

function parseMeta(userId: number, raw: string): CatalogMeta {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (cause) {
    throw new CatalogStoreError(userId, "metadata is not JSON", { cause });
  }
  const meta = value as Partial<Record<keyof CatalogMeta, unknown>> | null;
  if (
    typeof meta?.fileName !== "string" ||
    typeof meta.uploadedAt !== "string" ||
    typeof meta.storedFile !== "string" ||
    typeof meta.format !== "string" ||
    !FORMATS.has(meta.format) ||
    // The stored name is joined to the directory: refuse anything that could leave it.
    !new RegExp(`^${userId}-\\d+\\.(xlsx|xls|csv)$`).test(meta.storedFile)
  ) {
    throw new CatalogStoreError(userId, "metadata is malformed");
  }
  return meta as CatalogMeta;
}

function isNotFound(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT";
}
