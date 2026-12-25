/**
 * The Build Library's data part on the renderer side: the one way this window reads and writes
 * the saved library, over the Library main part's channels (../shared/ipc.ts). Main owns the
 * file, its format and its place (../main.ts). Its window view (./host.ts) goes through one
 * instance.
 */
import type { BuildLibraryNativeApi } from "../shared/ipc.js";
import type { LibraryFile } from "../shared/link.js";
import { requireToolsApi } from "../../../renderer/tools-native-api.js";

export function createLibraryFile(channels: BuildLibraryNativeApi["buildLibrary"]): LibraryFile {
  return Object.freeze({
    load: () => channels.get(),
    save: (library) => channels.set(library),
  });
}

let file: LibraryFile | null = null;

/** This window's library file, made at its first use (a Core launch has no Tools channels). */
export function libraryFile(): LibraryFile {
  file ??= createLibraryFile(requireToolsApi().buildLibrary);
  return file;
}
