/**
 * Owns how main reads one JSON document of player data, and how a Feature's main part keeps one.
 *
 * `readJsonDocument` gives the three answers every reader needs. A missing file is the empty
 * document. Content that does not parse goes to the reader's damage policy, ordinarily `setAside`:
 * move the file aside and start from a fallback. Any other read error (EACCES, EIO, EMFILE...) is
 * not damage: it is thrown, and the file is left exactly as it is.
 *
 * `jsonDocument` adds what a Feature needs to keep a document: one operation at a time per file,
 * so a read-modify-write from two windows cannot lose a change, and an atomic replacement
 * readable only by the player (0o600). The Feature owns the format: `parse` reads every document
 * the released app writes, and throws for anything else.
 *
 * Main only: Travel history, Elite Skills capture plans, Maps' map knowledge and Trade Chat's
 * saved offers use `jsonDocument` (their main/ folders); the readers in this folder with their
 * own write path use `readJsonDocument`.
 */
import { readFile } from "node:fs/promises";
import { writeAtomicJson } from "./atomic-file.js";
import { quarantineCorruptDocument } from "./corrupt-document.js";
import { Mutex } from "./mutex.js";

/** Player data is private to the player's account on this Mac. */
const DOCUMENT_MODE = 0o600;

/** The answer to damaged content: what becomes of the file, and what the caller gets instead. */
type DamagePolicy<Document> = (
  damaged: Readonly<{ bytes: Buffer; cause: unknown }>,
) => Document | Promise<Document>;

/** The ordinary damage policy: move the file aside, report where it went, use `fallback`. */
export function setAside<Document>(
  path: string,
  fallback: Document,
  onSetAside?: (backupPath: string) => void | Promise<void>,
): DamagePolicy<Document> {
  return async () => {
    const backupPath = await quarantineCorruptDocument(path);
    if (backupPath) await onSetAside?.(backupPath);
    return fallback;
  };
}

export async function readJsonDocument<Document>(
  path: string,
  { parse, empty, damaged }: Readonly<{
    /** The document from parsed JSON; throws when it is not one. */
    parse(value: unknown, bytes: Buffer): Document;
    /** What a missing file stands for. */
    empty: Document;
    damaged: DamagePolicy<Document>;
  }>,
): Promise<Document> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  }
  try {
    return parse(JSON.parse(bytes.toString("utf8")), bytes);
  } catch (cause) {
    return damaged({ bytes, cause });
  }
}

export type JsonDocument<Document> = Readonly<{
  /**
   * Runs `operation` alone on the file at `path`, with the document as stored and a `save` that
   * replaces it. Nothing else this store runs on that file starts before `operation` settles.
   */
  run<Result>(path: string, operation: (stored: Document, save: (next: Document) => Promise<void>) => Promise<Result>): Promise<Result>;
}>;

export function jsonDocument<Document>({ parse, empty }: Readonly<{
  /** The document from parsed JSON; throws when it is not one. */
  parse(value: unknown): Document;
  /** The document a missing or unreadable file stands for. */
  empty: Document;
}>): JsonDocument<Document> {
  const locks = new Map<string, Mutex>();
  const lock = (path: string): Mutex => {
    let found = locks.get(path);
    if (found === undefined) {
      found = new Mutex();
      locks.set(path, found);
    }
    return found;
  };
  const read = (path: string): Promise<Document> =>
    readJsonDocument(path, { parse, empty, damaged: setAside(path, empty) });
  const save = (path: string) => (next: Document) => writeAtomicJson(path, next, DOCUMENT_MODE);
  return Object.freeze({
    run: (path, operation) => lock(path).run(async () => operation(await read(path), save(path))),
  });
}
