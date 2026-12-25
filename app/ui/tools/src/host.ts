import { ref, type Ref } from "vue";
import {
  type GwNativeApi,
} from "../../../shared/contracts";
import {
  unavailableParty,
  type LiveParty,
  type SkillUnlockObservation,
} from "../../../shared/builds/live-party";
import {
  skillId,
  type HeroId,
} from "../../../shared/builds/library";
import { parseBuildLibrary } from "../../../shared/builds/parse-library";
import type {
  TeamApplyPlan,
  TeamApplyResult,
} from "../../../shared/builds/team-apply";
import type {
  LibraryWindow,
  PublishedTemplate,
  PublishableTemplate,
  TemplateFiles,
} from "../../../shared/tools-bundle-contracts";
import { encodeSkillTemplate } from "../../../shared/builds/skill-template";
import {
  runTeamApply,
  runBuildApply,
  TeamApplyPreflightRefusal,
  type TeamApplyCommands,
  type TeamApplyEvent,
} from "../../../shared/builds/team-apply-runner";
import { demoLibrary, demoParty, demoSkillCatalogue } from "./fixtures";
import type { BuildLibrarySaved } from "../../../shared/builds/library";
import { cloneLibrary, type Build, type BuildLibrary } from "./model";
import { devTrace } from "./dev-trace";
import { teamApplyRuntimeProblemMessage } from "./team-apply-presentation";
import {
  createSkillCatalogue,
  loadInstalledSkills,
  type SkillCatalogue,
} from "./skill-catalog";

const PUBLISH_UNAVAILABLE =
  "GWonMac can’t add this build to Guild Wars after this game update. "
  + "The build is still saved in your library.";

export type LibraryLoad = Readonly<{
  library: BuildLibrary;
  recovered: boolean;
  /**
   * Why the skill catalogue is missing, when it is. The library still opens —
   * saved builds stay readable and editable — but nothing new can be authored,
   * and that has to be said rather than shown as an empty picker.
   */
  skillProblem?: string;
}>;

export interface ToolsHost {
  readonly label: string;
  readonly skills: SkillCatalogue;
  /**
   * The party the player is actually in.
   *
   * The harness writes it as the companion publishes; the panel only reads. A
   * host with no running game behind it leaves it `unavailable`, which is a
   * state the interface has to draw anyway — the game is not always running,
   * and "not observed" is the honest thing to say when it is not.
   */
  readonly party: Ref<LiveParty>;
  loadLibrary(): Promise<LibraryLoad>;
  saveLibrary(library: BuildLibrary): Promise<BuildLibrarySaved>;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  reloadSkills(): Promise<void>;
  publishBuild(build: Build): Promise<PublishedTemplate>;
  /** Why publishing into the running client's template list is unavailable. */
  readonly publishUnavailable: string | null;
  applyTeam(
    plan: TeamApplyPlan,
    onEvent?: (event: TeamApplyEvent) => void,
  ): Promise<TeamApplyResult>;
  applyBuild(build: Build, hero: HeroId | null, onEvent?: (event: TeamApplyEvent) => void): Promise<TeamApplyResult>;
  loadTemplates(): Promise<readonly { path: string; contents: string }[]>;
  /** Import and export of the game's template files, or null where no game can run. */
  readonly templateFiles: TemplateFiles | null;
  cancelApply(): void;
  /**
   * Why `applyTeam` cannot reach the running game, or `null` when it can.
   *
   * The interface has to be able to say this before the click. A primary button
   * that looks ready and then refuses has already spent the player's decision
   * to press it, and reads as a broken panel rather than as a capability that
   * does not exist yet.
   */
  readonly applyUnavailable: string | null;
  readonly observationUnavailable: string | null;
  /** Shows the Library as its own window over the game, out of an open Hub. */
  openWindow(): void;
  /** Opens Maps' Elite Skills planner on a skill's capture locations (Maps' link). */
  findElite(skillId: number): "opened" | "unavailable";
  reset?(): Promise<LibraryLoad>;
}

const STORAGE_KEY = "gwonmac.tools.demo.library.v2";

function teamApplyProbe(
  plan: TeamApplyPlan,
  party: LiveParty,
  commandId: number,
  cause: unknown,
  timeline: readonly TeamApplyEvent[],
) {
  const availability = (
    skill: number | null,
    unlocks: SkillUnlockObservation | null,
  ) => {
    if (skill === null) return "empty";
    if (unlocks === null) return "unobserved";
    if (skill >= unlocks.knownThrough) return "unknown";
    return unlocks.unlocked.has(skillId(skill)) ? "unlocked" : "locked";
  };
  return Object.freeze({
    schema: 1,
    commandId,
    error: cause instanceof Error ? cause.message : String(cause),
    timeline: Object.freeze(timeline.slice(-64)),
    party: Object.freeze({
      status: party.status,
      playRegion: party.playRegion,
      inOutpost: party.inOutpost,
      partial: party.partial,
      accountSkillsObserved: party.accountSkills !== null,
      characterSkillsObserved: party.characterSkills !== null,
    }),
    members: Object.freeze(plan.members.map((member, index) => {
      const live = member.hero === null
        ? (index === 0 ? party.player : null)
        : party.heroes.find((candidate) => candidate.hero === member.hero) ?? null;
      const unlocks = member.hero === null
        ? (index === 0 ? party.characterSkills : null)
        : party.accountSkills;
      const wanted = member.build?.skills.map((skill) => skill === null ? null : Number(skill))
        ?? null;
      return Object.freeze({
        slot: index + 1,
        heroId: member.hero === null ? null : Number(member.hero),
        agentId: live?.agentId ?? null,
        wantedProfessions: member.build?.professions ?? null,
        observedProfessions: live?.professions ?? null,
        wantedSkills: wanted,
        observedSkills: live?.skills?.map((skill) => skill === null ? null : Number(skill))
          ?? null,
        availability: wanted?.map((skill) => Object.freeze({
          skillId: skill,
          status: availability(skill, unlocks),
        })) ?? null,
      });
    })),
  });
}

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

/**
 * A build already encoded as the text Guild Wars stores. The renderer writes
 * templates but does not own the codec: `app/shared/builds` is compiled into
 * this bundle and is deliberately not on the protocol's shared-module
 * allowlist, so the encoding happens here and the host receives a string.
 */

/** A host made without the Library's window part (tests): no file, no window of its own, no Maps. */
const NO_LIBRARY_FILE = (): never => { throw new Error("The Build Library file is not available here."); };
const NO_LIBRARY_WINDOW: LibraryWindow = Object.freeze({
  file: Object.freeze({ load: async () => NO_LIBRARY_FILE(), save: async () => NO_LIBRARY_FILE(), list: async () => NO_LIBRARY_FILE() }),
  show: () => {},
  findElite: () => "unavailable" as const,
});

export function createNativeHost(
  api: GwNativeApi,
  publishTemplate:
    | ((template: PublishableTemplate) => Promise<PublishedTemplate>)
    | null,
  /**
   * Team Apply's certified commands, read at each Apply: `null` for a client
   * module derived without them, or while Team Apply is off. The renderer hands
   * them straight through without reading them; the sequence that turns a plan
   * into a party lives here, beside the domain.
   */
  readCommands: () => TeamApplyCommands | null,
  applyUnavailable: string | null,
  development = false,
  observationUnavailable: string | null = null,
  readTemplates?: ToolsHost["loadTemplates"],
  templateFiles: TemplateFiles | null = null,
  /**
   * Why the renderer has no template publisher, in its words. Only the
   * renderer knows the client's reason; null keeps the copy for a Guild Wars
   * update.
   */
  missing: Readonly<{ publish: string | null }> = { publish: null },
  /** What the Library's window part gives it: the saved library file, its own window, and Maps. */
  library: LibraryWindow = NO_LIBRARY_WINDOW,
): ToolsHost {
  const party = ref(unavailableParty());
  // One counter per session, so a result can be tied to the request that asked
  // for it in a log where several ran.
  let commandId = 0;
  let activeApply: AbortController | null = null;
  const skills = createSkillCatalogue([]);
  // Failures here are reported, never swallowed. A silently empty catalogue is
  // indistinguishable from a rendering bug, which is exactly how a missing
  // protocol route once cost an afternoon.
  const loadSkills = async () => {
    const parsed = await loadInstalledSkills();
    skills.replace(parsed);
    devTrace(development, "skills.loaded", { count: parsed.length });
  };
  async function execute(plan: TeamApplyPlan, onEvent?: (event: TeamApplyEvent) => void, single?: { build: Build; hero: HeroId | null }): Promise<TeamApplyResult> {
      const commands = readCommands();
      if (commands === null) {
        throw new Error(applyUnavailable ?? "Applying a team is unavailable.");
      }
      if (activeApply !== null) {
        throw new Error("A team is already being applied.");
      }
      const operation = new AbortController();
      activeApply = operation;
      const timeline: TeamApplyEvent[] = [];
      Reflect.deleteProperty(window, "gwTeamApplyProbe");
      const currentCommandId = ++commandId;
      devTrace(development, "apply.start", {
        commandId: currentCommandId,
        mode: plan.mode,
        configuredMembers: plan.members.filter((member) => member.build !== null).length,
      });
      try {
        const environment = {
          commands,
          // Read through the ref rather than captured: the overlay rewrites it on
          // every published change, and a captured value would let the sequence
          // confirm each step against the party as it was before it started.
          party: () => party.value,
          signal: operation.signal,
          onEvent: (event: TeamApplyEvent) => {
            if (development) {
              if (timeline.length === 64) timeline.shift();
              timeline.push(event);
            }
            onEvent?.(event);
          },
        };
        const result = single ? await runBuildApply(single.build, single.hero, environment, currentCommandId)
          : await runTeamApply(plan, environment, currentCommandId);
        devTrace(development, "apply.complete", {
          commandId: currentCommandId,
          completedChanges: result.completedChanges,
          skippedSkills: result.skippedSkills.length,
        });
        return result;
      } catch (cause) {
        const reportedCause = cause instanceof TeamApplyPreflightRefusal
          ? new Error(
              `${teamApplyRuntimeProblemMessage(cause.problem, id => skills.get(id).name, single ? 'build' : 'team')} 0 changes were confirmed.`,
              { cause },
            )
          : cause;
        if (cause instanceof TeamApplyPreflightRefusal) {
          const event = Object.freeze({
            state: "failed" as const,
            message: (reportedCause as Error).message,
            elapsedMs: 0,
          });
          if (development) {
            if (timeline.length === 64) timeline.shift();
            timeline.push(event);
          }
          onEvent?.(event);
        }
        const probe = teamApplyProbe(
          plan,
          party.value,
          currentCommandId,
          reportedCause,
          timeline,
        );
        if (development) {
          Reflect.set(window, "gwTeamApplyProbe", probe);
          console.warn(`[tools] team Apply probe ${JSON.stringify(probe)}`);
        } else {
          console.warn(
            "[tools] Team Apply failed",
            reportedCause instanceof Error
              ? reportedCause.message
              : String(reportedCause),
          );
        }
        devTrace(development, "apply.failed", {
          commandId: currentCommandId,
          reason: reportedCause instanceof Error
            ? reportedCause.message
            : String(reportedCause),
        });
        throw reportedCause;
      } finally {
        // A refused confirmation must not leave a packet armed to fire after
        // the UI has already reported failure. Clearing an empty mailbox is a
        // no-op; clearing a stuck one makes the failure final and the next
        // Apply independent.
        if (!operation.signal.aborted) commands.cancelPending();
        if (activeApply === operation) activeApply = null;
      }

  }
  return {
    label: "Saved on this Mac",
    skills,
    party,
    applyUnavailable,
    observationUnavailable,
    publishUnavailable: publishTemplate === null ? missing.publish ?? PUBLISH_UNAVAILABLE : null,
    openWindow: library.show,
    findElite: library.findElite,
    async loadLibrary() {
      const [saved, skills] = await Promise.all([
        library.file.load(),
        loadSkills().then(
          () => null,
          (cause: unknown) => {
            console.error("[tools] the skill catalogue did not load", cause);
            return cause instanceof Error
              ? cause.message
              : "The skill catalogue did not load.";
          },
        ),
      ]);
      devTrace(development, "library.loaded", {
        builds: saved.library.builds.length,
        teams: saved.library.teams.length,
        recovered: saved.recovered,
        skillsAvailable: skills === null,
      });
      return skills === null ? saved : { ...saved, skillProblem: skills };
    },
    async saveLibrary(next) {
      devTrace(development, "library.save.start", {
        builds: next.builds.length,
        teams: next.teams.length,
      });
      try {
        const saved = await library.file.save(next);
        devTrace(development, "library.save.complete", {
          status: saved.status,
          builds: saved.library.builds.length,
          teams: saved.library.teams.length,
        });
        return saved;
      } catch (cause) {
        devTrace(development, "library.save.failed", {
          reason: cause instanceof Error ? cause.message : String(cause),
        });
        throw cause;
      }
    },
    readClipboard: () => api.clipboard.readText(),
    writeClipboard: (text) => api.clipboard.writeText(text),
    reloadSkills: loadSkills,
    async publishBuild(build) {
      if (publishTemplate === null) throw new Error(PUBLISH_UNAVAILABLE);
      const code = encodeSkillTemplate(build);
      if (code === null) {
        throw new Error("This build cannot be written as a template.");
      }
      devTrace(development, "template.publish.start");
      const published = await publishTemplate({ name: build.name, code });
      devTrace(development, "template.publish.complete", {
        location: published.location,
      });
      return published;
    },
    applyTeam: (plan, onEvent) => execute(plan, onEvent),
    applyBuild: (build, hero, onEvent) => execute({ mode: 'none', members: hero === null
      ? [{ hero, build, behaviour: null }]
      : [{ hero: null, build: null, behaviour: null }, { hero, build, behaviour: null }] }, onEvent, { build, hero }),
    async loadTemplates() { return readTemplates ? readTemplates() : (await api.profileTemplates.loadTemplates())?.entries ?? []; },
    templateFiles,
    cancelApply() {
      if (activeApply !== null) {
        readCommands()?.cancelPending();
        activeApply.abort();
      }
    },
  };
}
