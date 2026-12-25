/** The offline Build Library host for the workbench, previews and tests. No player loads it. */
import { ref } from "vue";
import { parseBuildLibrary } from "../../../shared/builds/parse-library";
import { demoLibrary, demoParty, demoSkillCatalogue } from "./fixtures";
import { cloneLibrary, type BuildLibrary } from "./model";
import type { ToolsHost } from "./host";

const STORAGE_KEY = "gwonmac.tools.demo.library.v2";

function safeFileName(value: string): string {
  const cleaned = value
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .trim()
    .replace(/\s+/gu, " ");
  return `${cleaned || "GWonMac Build"}.txt`;
}

export function createDemoHost(storage: Storage | null = null): ToolsHost {
  let memory = cloneLibrary(demoLibrary);
  let clipboard = "";
  const read = (): BuildLibrary => {
    if (!storage) return cloneLibrary(memory);
    const saved = storage.getItem(STORAGE_KEY);
    if (!saved) return cloneLibrary(memory);
    try {
      return cloneLibrary(parseBuildLibrary(JSON.parse(saved) as unknown));
    } catch {
      storage.removeItem(STORAGE_KEY);
    }
    return cloneLibrary(memory);
  };
  return {
    label: storage ? "Local fixture library" : "Session fixture library",
    skills: demoSkillCatalogue,
    // Deliberately the *partial* shape the companion actually publishes today —
    // a hero count with one identified hero and no ordering. A fixture showing
    // a full roster would let this section be designed against data the running
    // game cannot yet supply, and the gap would surface as a bug report.
    party: ref(demoParty),
    // The fixture host answers its own apply, so it has nothing to refuse.
    applyUnavailable: null,
    observationUnavailable: null,
    publishUnavailable: null,
    openWindow: () => {},
    findElite: () => "unavailable",
    async loadLibrary() {
      memory = read();
      return { library: cloneLibrary(memory), recovered: false };
    },
    async saveLibrary(library) {
      memory = cloneLibrary(library);
      storage?.setItem(STORAGE_KEY, JSON.stringify(memory));
      return { status: "saved", library: cloneLibrary(memory) };
    },
    readClipboard: async () =>
      typeof navigator !== "undefined" && navigator.clipboard
        ? navigator.clipboard.readText()
        : clipboard,
    writeClipboard: async (text) => {
      clipboard = text;
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      }
    },
    reloadSkills: async () => undefined,
    async publishBuild(build) {
      await new Promise((resolve) => setTimeout(resolve, 180));
      return { fileName: safeFileName(build.name), location: "Templates/Skills" };
    },
    async loadTemplates() { return []; },
    templateFiles: null,
    async applyBuild() { return { commandId: 1, completedChanges: 0, skippedSkills: [] }; },
    async applyTeam() {
      await new Promise((resolve) => setTimeout(resolve, 180));
      return { commandId: 1, completedChanges: 0, skippedSkills: [] };
    },
    cancelApply() {},
    async reset() {
      storage?.removeItem(STORAGE_KEY);
      memory = cloneLibrary(demoLibrary);
      return { library: cloneLibrary(memory), recovered: false };
    },
  };
}
