// The one release test that executes production code: it loads the *built*
// Tools preload — build/preload/preload-tools.cjs, one of the files a packaged
// app actually runs —
// in a vm with a recording `ipcRenderer` and calls every capability it exposes.
//
// This behavior test replaced the deleted source scans. The old release suite
// searched the preload's text for all 32 channel strings, which proved a copy
// existed and nothing about what the preload did with it. Here the channels are
// read from the canonical channel tables (app/shared/ipc/), every exposed
// method is called, and the set of
// channels actually invoked is compared against the set of channels main is
// required to answer — so a capability wired to the wrong channel, or a channel
// no renderer can reach, fails.
//
// The preload imports the tables from app/shared and Rollup bundles them in
// (scripts/build-renderer.mjs), so there is no channel copy to police. This
// file's subject is the artifact.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import type { CartographyEvidenceCapture } from "../../app/shared/cartography-evidence.ts";
import type {
  GwNativeApi,
  RendererSettingsPatch,
  RendererCommand,
  RendererInit,
} from "../../app/shared/contracts.ts";
import type { ChannelTable } from "../../app/shared/ipc/channel-table.ts";
import type { GameChannels } from "../../app/shared/ipc/game.ts";
import type { ToolsChannels } from "../../app/shared/ipc/tools.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TOOLS_ARTIFACT = "build/preload/preload-tools.cjs";
const CORE_ARTIFACT = "build/preload/preload-core.cjs";

// The canonical channel tables come out of `build/`, the same tree the artifact
// under test comes from, and are typed from the `app/` modules `build/` is
// emitted from. The annotation is on the declaration rather than an assertion
// on the call: a dynamic `import()` whose specifier is not a literal resolves
// to `any`, and an untyped table would let the cases below name a channel that
// does not exist and read `undefined` instead of failing.
const { RENDERER_INIT_ARGUMENT }: typeof import("../../app/shared/contracts.ts") = await import(
  new URL("../../build/shared/contracts.js", import.meta.url).href
);
const { GAME_CHANNELS }: typeof import("../../app/shared/ipc/game.ts") = await import(
  new URL("../../build/shared/ipc/game.js", import.meta.url).href
);
const { TOOL_CONTRACTS }: typeof import("../../app/shared/ipc/tools.ts") = await import(
  new URL("../../build/shared/ipc/tools.js", import.meta.url).href
);
const TOOL_TABLES: readonly ChannelTable[] = TOOL_CONTRACTS.map((contract) => contract.channels);
const TABLES: readonly ChannelTable[] = [GAME_CHANNELS, ...TOOL_TABLES];

/** The channel string of one game-window table entry, Core or Tools. */
function ipc(key: keyof GameChannels | keyof ToolsChannels): string {
  for (const table of TABLES) {
    const spec = table[key];
    if (spec) return spec.channel;
  }
  throw new Error(`${key} is in no game-window channel table`);
}
const toolsSource = await readFile(path.join(root, TOOLS_ARTIFACT), "utf8");
const coreSource = await readFile(path.join(root, CORE_ARTIFACT), "utf8");

/** One recorded `ipcRenderer.invoke` or `.send`. */
interface Recorded {
  channel: string;
  args: unknown[];
}

/** A main→renderer listener the preload registered with `ipcRenderer.on`. */
type IpcListener = (event: unknown, ...args: unknown[]) => void;

/**
 * Loads the built preload into a fresh realm and returns what it exposed
 * alongside everything it asked `ipcRenderer` to do.
 *
 * `argv` is the renderer's own argv, which is where the launch configuration
 * arrives from `webPreferences.additionalArguments`.
 *
 * The vm boundary is untyped — the subject is a JavaScript artifact — so
 * `GwNativeApi` here states the contract this file requires the preload to
 * meet, not something the load proves. The coverage test below executes that
 * requirement against what the artifact really exposed.
 */
function load(argv: string[] = [], source = toolsSource) {
  const invoked: Recorded[] = [];
  const sent: Recorded[] = [];
  const listeners = new Map<string, IpcListener[]>();
  // Written from inside the `require` shim below, so it is read back through
  // an object rather than through two `let` bindings the checker would see as
  // never assigned.
  const exposed: { worldName?: string; api?: GwNativeApi } = {};
  vm.runInNewContext(source, {
    console,
    process: { argv },
    require(name: string) {
      assert.equal(name, "electron", "the preload requires only electron");
      return {
        contextBridge: {
          exposeInMainWorld(worldName: string, value: GwNativeApi) {
            exposed.worldName = worldName;
            exposed.api = value;
          },
        },
        ipcRenderer: {
          invoke(channel: string, ...args: unknown[]) {
            invoked.push({ channel, args });
            return Promise.resolve(`resolved:${channel}`);
          },
          send(channel: string, ...args: unknown[]) {
            sent.push({ channel, args });
          },
          on(channel: string, handler: IpcListener) {
            listeners.set(channel, [...(listeners.get(channel) ?? []), handler]);
          },
          removeListener(channel: string, handler: IpcListener) {
            listeners.set(
              channel,
              (listeners.get(channel) ?? []).filter((one) => one !== handler),
            );
          },
        },
      };
    },
  });
  assert.equal(
    exposed.worldName,
    "gwNative",
    "the preload exposed the wrong world name",
  );
  assert.ok(exposed.api, "the preload exposed nothing");
  return {
    api: exposed.api,
    invoked,
    sent,
    /** The listeners registered for a channel, in registration order. */
    handlers: (channel: string): IpcListener[] => listeners.get(channel) ?? [],
  };
}

/** Every function the bridge exposes, as dotted paths. */
function methodPaths(value: object, prefix = ""): string[] {
  const paths: string[] = [];
  for (const key of Object.keys(value)) {
    const member: unknown = Reflect.get(value, key);
    const here = prefix ? `${prefix}.${key}` : key;
    if (typeof member === "function") paths.push(here);
    else if (member && typeof member === "object") {
      paths.push(...methodPaths(member, here));
    }
  }
  return paths;
}

/**
 * A capability addressed by dotted path. Reflection is the point of the table
 * below — comparing it against what the bridge really exposes is what makes
 * the coverage assertion evidence — so the walk is by string and the signature
 * is the widest one every capability satisfies.
 */
type Capability = (...args: unknown[]) => unknown;

const isCapability = (value: unknown): value is Capability =>
  typeof value === "function";

function call(api: GwNativeApi, dotted: string): Capability {
  let owner: unknown = api;
  for (const key of dotted.split(".")) {
    if (owner === null || typeof owner !== "object") break;
    owner = Reflect.get(owner, key);
  }
  if (!isCapability(owner)) {
    throw new TypeError(`the bridge exposes no capability at ${dotted}`);
  }
  return owner;
}

const PACKET = new Uint8Array([1, 2, 3, 4]);
const RENDERER_SETTINGS_PATCH = {
  autoRelogAfterReload: true,
} satisfies RendererSettingsPatch;
const CARTOGRAPHY_EVIDENCE_CAPTURE = {
  source: {
    layoutId: null,
    gridRevision: 1,
    toolboxSha256: "a".repeat(64),
    kernelSha256: null,
  },
  continent: { status: "unavailable", reason: "not-observed" },
  currentInstance: {
    status: "unavailable",
    reason: "not-observed",
    mapId: null,
    areaEpoch: null,
    resourceGeneration: null,
    kernel: null,
  },
} satisfies CartographyEvidenceCapture;

/** A request/response capability, with the arguments a caller really passes. */
interface Invocation {
  path: string;
  args: unknown[];
  channel: string;
}

// Every request/response capability, with the arguments a caller really passes.
// Nothing here is optional: the coverage assertion below fails if a method the
// preload exposes is missing from this table or from SUBSCRIPTIONS.
const INVOCATIONS: Invocation[] = [
  { path: "snapshot.metadata", args: [], channel: ipc("snapshotMetadata") },
  { path: "dns.resolve", args: ["geodc.arenanetworks.com"], channel: ipc("dnsResolve") },
  { path: "sockets.connect", args: ["10.0.0.1:6112"], channel: ipc("socketConnect") },
  { path: "sockets.send", args: [7, PACKET], channel: ipc("socketSend") },
  { path: "sockets.close", args: [7], channel: ipc("socketClose") },
  { path: "settings.get", args: [], channel: ipc("settingsGet") },
  { path: "settings.set", args: [RENDERER_SETTINGS_PATCH], channel: ipc("settingsSet") },
  {
    path: "travelPreferences.get",
    args: [],
    channel: ipc("travelPreferencesGet"),
  },
  {
    path: "travelPreferences.set",
    args: [{
      expected: {
        shortcuts: [null, null, null, null, null, null, null, null, null],
        synonyms: [],
      },
      patch: { synonyms: [{ term: "home", mapId: 55 }] },
    }],
    channel: ipc("travelPreferencesSet"),
  },
  {
    path: "eliteTracking.openWiki",
    args: [{ locationId: "abcdef0123456789", page: "boss" }],
    channel: ipc("eliteWikiOpen"),
  },
  {
    path: "eliteTracking.get",
    args: [{ characterKey: "0123456789abcdef" }],
    channel: ipc("eliteTrackingGet"),
  },
  {
    path: "eliteTracking.update",
    args: [{ characterKey: "0123456789abcdef", change: { kind: "track", skillId: 338 } }],
    channel: ipc("eliteTrackingUpdate"),
  },
  {
    path: "travelHistory.get",
    args: [{ characterKey: "0123456789abcdef" }],
    channel: ipc("travelHistoryGet"),
  },
  {
    path: "travelHistory.record",
    args: [{ characterKey: "0123456789abcdef", mapId: 55 }],
    channel: ipc("travelHistoryRecord"),
  },
  { path: "trade.subscribe", args: ["kamadan"], channel: ipc("tradeSubscribe") },
  { path: "trade.unsubscribe", args: [], channel: ipc("tradeUnsubscribe") },
  {
    path: "trade.search",
    args: [{ source: "kamadan", query: "black dye", scope: "all" }],
    channel: ipc("tradeSearch"),
  },
  { path: "trade.retry", args: ["kamadan"], channel: ipc("tradeRetry") },
  { path: "trade.getSaved", args: [], channel: ipc("tradeSavedGet") },
  {
    path: "trade.setSaved",
    args: [{ offers: [], players: [] }],
    channel: ipc("tradeSavedSet"),
  },
  { path: "trade.getMarketRates", args: [], channel: ipc("marketRatesGet") },
  { path: "trade.getTraderQuotes", args: [], channel: ipc("traderQuotesGet") },
  {
    path: "trade.getTraderPriceHistory",
    args: [{
      modelId: "0b039e",
      from: 1_785_004_800_000,
      to: 1_787_596_800_000,
    }],
    channel: ipc("traderPriceHistoryGet"),
  },
  {
    path: "profileTemplates.loadTemplates",
    args: [],
    channel: ipc("profileTemplatesLoad"),
  },
  {
    path: "profileTemplates.saveTemplates",
    args: [[{ path: "Skills/Alt.txt", contents: "OQCiUyo8AkVwR4KMMGAAAEAA" }]],
    channel: ipc("profileTemplatesSave"),
  },
  { path: "buildLibrary.get", args: [], channel: ipc("buildLibraryGet") },
  {
    path: "buildLibrary.set",
    args: [{ version: 1, builds: [], teams: [], tags: [] }],
    channel: ipc("buildLibrarySet"),
  },
  { path: "credentials.load", args: [], channel: ipc("credentialsLoad") },
  {
    path: "credentials.save",
    args: [{ username: "u", password: "p" }],
    channel: ipc("credentialsSave"),
  },
  { path: "credentials.clear", args: [], channel: ipc("credentialsClear") },
  { path: "steam.getToken", args: [true], channel: ipc("steamToken") },
  {
    path: "steam.store",
    args: ["0123456789abcdef0123456789abcdef", 1_800_000_000_000],
    channel: ipc("steamStore"),
  },
  { path: "steam.clear", args: [], channel: ipc("steamClear") },
  { path: "diagnostics.clockSync", args: [1_234], channel: ipc("diagnosticsClockSync") },
  {
    path: "diagnostics.recordClockOffset",
    args: [-40, 900],
    channel: ipc("diagnosticsClockResult"),
  },
  {
    path: "diagnostics.recordGraphics",
    args: [{ renderer: "Apple M1" }],
    channel: ipc("diagnosticsGraphics"),
  },
  {
    path: "diagnostics.recordRendererMetrics",
    args: [{ rafCount: 60 }],
    channel: ipc("diagnosticsRendererMetrics"),
  },
  {
    path: "diagnostics.recordRendererFrames",
    args: [{ frames: [] }],
    channel: ipc("diagnosticsRendererFrames"),
  },
  {
    path: "diagnostics.recordRendererMilestone",
    args: ["renderer.loaded", 5_000, { detail: 1 }],
    channel: ipc("diagnosticsRendererMilestone"),
  },
  { path: "diagnostics.current", args: [], channel: ipc("diagnosticsCurrent") },
  {
    path: "diagnostics.submitVisualCapture",
    args: [{
      token: "visual-capture-token",
      status: "captured",
      webglPng: PACKET,
      offscreenPng: PACKET,
      metadata: {
        frameSequence: 42,
        capturedAtRendererMs: 1_234,
        canvasBounds: { x: 0, y: 0, width: 800, height: 600 },
        canvasWidth: 800,
        canvasHeight: 600,
        offscreenWidth: 800,
        offscreenHeight: 600,
        drawingBufferWidth: 800,
        drawingBufferHeight: 600,
        devicePixelRatio: 2,
      },
    }],
    channel: ipc("diagnosticsVisualSubmit"),
  },
  {
    path: "diagnostics.setProfile",
    args: ["official-baseline"],
    channel: ipc("diagnosticsProfileSet"),
  },
  {
    path: "cartography.getMapKnowledge",
    args: ["a".repeat(64)],
    channel: ipc("cartographyMapKnowledgeGet"),
  },
  {
    path: "cartography.recordMapKnowledge",
    args: [{
      kernelSha256: "a".repeat(64),
      mapId: 55,
      continent: 0,
      width: 4,
      height: 4,
      revealRadius: 1,
      words: [3],
    }],
    channel: ipc("cartographyMapKnowledgeRecord"),
  },
  {
    path: "cartography.exportEvidence",
    args: [CARTOGRAPHY_EVIDENCE_CAPTURE],
    channel: ipc("cartographyEvidenceExport"),
  },
  { path: "app.openExternal", args: ["bugReport"], channel: ipc("appOpenExternal") },
  { path: "accounts.get", args: [], channel: ipc("hubAccountsGet") },
  { path: "accounts.open", args: [{ id: "e98a37bc-5211-4bc5-8094-0b1286b3c42d", mode: "open" }], channel: ipc("hubAccountOpen") },
  { path: "app.showLauncher", args: [], channel: ipc("appShowLauncher") },
  { path: "hubSettings.get", args: [], channel: ipc("hubSettingsGet") },
  { path: "hubSettings.update", args: [{ kind: "tool", tool: "whispers", enabled: false }], channel: ipc("hubSettingsUpdate") },
  { path: "hubSettings.capture", args: ["character.switch"], channel: ipc("hubShortcutCapture") },
  { path: "hubSettings.cancelCapture", args: [], channel: ipc("hubShortcutCaptureCancel") },
  { path: "app.openSettings", args: [{ section: "game" }], channel: ipc("appOpenSettings") },
  { path: "app.requestQuit", args: [], channel: ipc("appRequestQuit") },
  { path: "app.showQuitOrReload", args: [], channel: ipc("appShowQuitOrReload") },
  {
    path: "app.reloadGame",
    args: ["memory-warning"],
    channel: ipc("appReloadGame"),
  },
  {
    path: "app.claimRelogIntent",
    args: [],
    channel: ipc("appClaimRelogIntent"),
  },
  {
    path: "clipboard.writeText",
    args: ["copied text"],
    channel: ipc("clipboardWriteText"),
  },
  {
    path: "clipboard.readText",
    args: [],
    channel: ipc("clipboardReadText"),
  },
  {
    path: "clipboard.edit",
    args: [{ command: "paste", field: "text" }],
    channel: ipc("clipboardEdit"),
  },
  {
    path: "templates.export",
    args: [[{ path: "Skills/Shockaxe.txt", contents: "OQCiUyo8AkVwR4KMMGAAAEAA" }]],
    channel: ipc("templatesExport"),
  },
  {
    path: "client.featureFailure",
    args: [["nativeCursor"]],
    channel: ipc("clientFeatureFailure"),
  },
  {
    path: "client.healthy",
    args: [{ generation: 7, fingerprint: "a".repeat(64) }],
    channel: ipc("clientHealthy"),
  },
  { path: "client.readyToPresent", args: [], channel: ipc("gameReadyToPresent") },
  { path: "client.session", args: [], channel: ipc("clientSession") },
  { path: "features.get", args: [], channel: ipc("featuresGet") },
];

/** The main→renderer streams, which subscribe instead of invoking. */
interface Subscription {
  path: string;
  channel: string;
  /**
   * Named through the contract rather than walked by `path`, so a renamed
   * stream fails `tsc` here as well as at run time. `path` stays because it is
   * what the coverage assertion compares against the exposed surface.
   */
  subscribe: (
    api: GwNativeApi,
    listener: (value: unknown) => void,
  ) => () => void;
}

const SUBSCRIPTIONS: Subscription[] = [
  {
    path: "sockets.onEvent",
    channel: ipc("socketEvent"),
    subscribe: (api, listener) => api.sockets.onEvent(listener),
  },
  {
    path: "settings.onChange",
    channel: ipc("settingsEvent"),
    subscribe: (api, listener) => api.settings.onChange(listener),
  },
  {
    path: "features.onChange",
    channel: ipc("featuresEvent"),
    subscribe: (api, listener) => api.features.onChange(listener),
  },
  {
    path: "inputTrace.onEntry",
    channel: ipc("inputTraceEvent"),
    subscribe: (api, listener) => api.inputTrace.onEntry(listener),
  },
  {
    path: "trade.onEvent",
    channel: ipc("tradeEvent"),
    subscribe: (api, listener) => api.trade.onEvent(listener),
  },
];

test("every exposed capability is exercised by this file", () => {
  const { api } = load();
  assert.deepEqual(
    methodPaths(api).sort(),
    [
      "commands.handle",
      ...INVOCATIONS.map((one) => one.path),
      ...SUBSCRIPTIONS.map((one) => one.path),
    ].sort(),
    "a capability was added to or removed from the preload without a test here",
  );
});

test("the Core preload exposes no optional Tools namespace or channel", () => {
  const { api } = load([], coreSource);
  for (const namespace of [
    "cartography",
    "trade",
    "travelPreferences",
    "travelHistory",
    "eliteTracking",
    "buildLibrary",
  ]) {
    assert.equal(
      Reflect.has(api, namespace),
      false,
      `${namespace} leaked into the Core bridge`,
    );
  }
  for (const channel of TOOL_TABLES.flatMap((table) => Object.values(table).map((spec) => spec.channel))) {
    assert.doesNotMatch(coreSource, new RegExp(channel.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  }
});

test("game preloads expose no launcher management capability", () => {
  const { api } = load();
  for (const namespace of [
    "progress",
    "shortcuts",
    "skillKeys",
    "cache",
    "gameStorage",
    "appUpdates",
  ]) {
    assert.equal(
      Reflect.has(api, namespace),
      false,
      `${namespace} leaked from the launcher into the game bridge`,
    );
  }
  assert.equal(Reflect.has(api.client, "retry"), false);
  assert.equal(Reflect.has(api.settings, "reset"), false);
  assert.equal(Reflect.has(api.settings, "restartForTools"), false);
});

test("each capability invokes the channel the contracts name, with its arguments", async () => {
  const { api, invoked } = load();
  for (const { path: dotted, args, channel } of INVOCATIONS) {
    const settled = await call(api, dotted)(...args);
    assert.deepEqual(
      invoked.at(-1),
      { channel, args },
      `${dotted} did not forward its arguments to ${channel}`,
    );
    // The bridge returns main's answer unchanged; it neither unwraps nor
    // re-wraps it. `cache.downloadAll` in particular carries a failure code as
    // a value, because Electron flattens an `invoke` rejection to its message.
    assert.equal(settled, `resolved:${channel}`, `${dotted} lost main's answer`);
  }
  assert.equal(invoked.length, INVOCATIONS.length, "a capability invoked twice");
});

test("the renderer can reach every channel main is required to answer", () => {
  // What the deleted 32-channel source scan was reaching for, executed. The
  // channels with an `ipcMain.handle` handler are exactly the channels some
  // exposed capability calls: nothing main answers is unreachable, and nothing
  // the preload calls is unanswered.
  const invokeChannels = TABLES
    .flatMap((table) => Object.values(table))
    .filter((spec) => spec.kind === "invoke")
    .map((spec) => spec.channel);
  assert.deepEqual(
    [...new Set(INVOCATIONS.map((one) => one.channel))].sort(),
    invokeChannels.sort(),
  );
});

test("an oversized or shapeless packet is refused in the renderer, without IPC", async () => {
  const { api, invoked } = load();
  const MAX = 4 * 1024 * 1024;
  // Addressed reflectively on purpose. The guard exists for a renderer that
  // ignores `send(socketId: number, data: Uint8Array)`, so the payloads it has
  // to refuse cannot be passed through the typed capability.
  const send = call(api, "sockets.send");
  for (const payload of [
    undefined,
    null,
    "not a view",
    { byteLength: "0" },
    new Uint8Array(MAX + 1),
  ]) {
    await assert.rejects(
      async () => send(1, payload),
      // The rejection is built inside the vm's realm, so it is not an
      // `instanceof` of this realm's `TypeError`; the name is what crosses.
      { name: "TypeError", message: /invalid socket payload/u },
    );
  }
  // The type argument keeps `invoked` a list of records afterwards: a bare
  // `deepEqual` against `[]` is an assertion signature, so it would narrow the
  // binding to `never[]` and the ceiling check below would have nothing to read.
  assert.deepEqual<Recorded[]>(
    invoked,
    [],
    "a refused packet still crossed the bridge",
  );

  // The ceiling itself, not one byte below it.
  await api.sockets.send(1, new Uint8Array(MAX));
  assert.equal(invoked.length, 1);
  assert.equal(invoked[0]?.channel, ipc("socketSend"));
});

test("a packet view crosses the bridge as it was handed over", async () => {
  // The preload adds no copy: compacting a WASM heap view is the renderer's job
  // and is proved in tests/unit/socket-host.test.ts. What is proved here is that
  // nothing between that compaction and Electron's own structured clone
  // substitutes a different object.
  const { api, invoked } = load();
  await api.sockets.send(3, PACKET);
  assert.equal(invoked[0]?.args[1], PACKET);
});

test("subscriptions are independent, and unsubscribing is idempotent", () => {
  const { api, invoked, handlers } = load();
  for (const { path: dotted, channel, subscribe } of SUBSCRIPTIONS) {
    const receivedA: unknown[] = [];
    const receivedB: unknown[] = [];
    const stopA = subscribe(api, (value) => receivedA.push(value));
    const stopB = subscribe(api, (value) => receivedB.push(value));
    // No subscribe/unsubscribe command: main broadcasts, the preload filters.
    assert.deepEqual(invoked, [], `${dotted} asked main to start the stream`);
    assert.equal(handlers(channel).length, 2);

    const emit = (value: unknown) => {
      for (const handler of [...handlers(channel)]) handler({}, value);
    };
    emit("first");
    assert.deepEqual([receivedA, receivedB], [["first"], ["first"]]);

    stopA();
    stopA();
    emit("second");
    assert.deepEqual(
      [receivedA, receivedB],
      [["first"], ["first", "second"]],
      `${dotted} unsubscribed the wrong listener`,
    );

    stopB();
    assert.deepEqual(handlers(channel), [], `${dotted} leaked a listener`);
    assert.deepEqual(invoked, []);
  }
});

test("the sender event never reaches the subscriber", () => {
  // `IpcRendererEvent` carries `sender` and `ports`. Passing it on would hand
  // the page a live ipcRenderer through the frozen bridge.
  const { api, handlers } = load();
  const seen: unknown[][] = [];
  api.settings.onChange((...args: unknown[]) => seen.push(args));
  const event = { sender: "the whole ipcRenderer", ports: [] };
  const [deliver] = handlers(ipc("settingsEvent"));
  assert.ok(deliver, "the preload subscribed to no settings channel");
  deliver(event, { renderScale: 2 });
  assert.deepEqual(seen, [[{ renderScale: 2 }]]);
});

test("a renderer command is acknowledged once its handler has settled", async () => {
  const { api, sent, handlers } = load();
  let release: (() => void) | undefined;
  const handled: RendererCommand[] = [];
  api.commands.handle((command) => {
    handled.push(command);
    return new Promise<void>((resolve) => {
      release = () => resolve();
    });
  });
  assert.equal(handlers(ipc("rendererCommand")).length, 1);

  const [deliver] = handlers(ipc("rendererCommand"));
  assert.ok(deliver, "the preload registered no renderer-command listener");
  deliver({}, 11, { name: "flushCapture" });
  // A macrotask, not a microtask: draining the whole queue is what makes the
  // next assertion evidence rather than a race the preload happens to win.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(handled, [{ name: "flushCapture" }]);
  // Main's quit path awaits this acknowledgement so a capture flush finishes
  // inside the capture window. Sending it early would defeat the wait.
  assert.deepEqual(sent, [], "the command was acknowledged before it was handled");

  assert.ok(release, "the preload never invoked the command handler");
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent, [
    { channel: ipc("rendererCommandDone"), args: [11, "completed"] },
  ]);
});

test("a handler that throws reports failure instead of false completion", async () => {
  const { api, sent, handlers } = load();
  api.commands.handle(() => {
    throw new Error("the renderer is having a bad day");
  });
  const [deliver] = handlers(ipc("rendererCommand"));
  assert.ok(deliver, "the preload registered no renderer-command listener");
  deliver({}, 12, { name: "flushCapture" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent, [
    { channel: ipc("rendererCommandDone"), args: [12, "failed"] },
  ]);
});

test("a renderer can decline a semantic command for main-process fallback", async () => {
  const { api, sent, handlers } = load();
  api.commands.handle(() => "unhandled");
  const [deliver] = handlers(ipc("rendererCommand"));
  assert.ok(deliver, "the preload registered no renderer-command listener");
  deliver({}, 13, { type: "text.edit", command: "copy" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent, [
    { channel: ipc("rendererCommandDone"), args: [13, "unhandled"] },
  ]);
});

test("the renderer command transport accepts exactly one handler", () => {
  const { api, handlers } = load();
  api.commands.handle(() => undefined);
  assert.throws(
    () => api.commands.handle(() => undefined),
    /already registered/,
  );
  assert.equal(handlers(ipc("rendererCommand")).length, 1);
});

test("the launch configuration is read from argv, and defaults to production", () => {
  // A renderer that cannot read its argument gets no Enhancement and no trace,
  // rather than a developer posture nobody asked for.
  const plainInit = (value: RendererInit) => ({
    ...value,
    enhancementSelection: { ...value.enhancementSelection },
  });
  assert.deepEqual(plainInit(load().api.init), {
    development: false,
    enhancementProgram: "none",
    enhancementSelection: { nativeCursor: false, tools: false },
    diagnosticProfile: "standard",
    templateFsTrace: false,
    texturePackGeneration: null,
    doubleClickMs: null,
  });
  assert.deepEqual(
    plainInit(
      load([
        "--irrelevant",
        RENDERER_INIT_ARGUMENT +
          JSON.stringify({
            development: true,
            enhancementSelection: {
              nativeCursor: true,
            },
            diagnosticProfile: "direct-canvas",
            templateFsTrace: true,
            texturePackGeneration: "0123456789abcdef0123456789abcdef",
            doubleClickMs: 1200,
          }),
      ]).api.init,
    ),
    {
      development: true,
      enhancementProgram: "none",
      enhancementSelection: { nativeCursor: true, tools: false },
      diagnosticProfile: "direct-canvas",
      templateFsTrace: true,
      texturePackGeneration: "0123456789abcdef0123456789abcdef",
      doubleClickMs: 1200,
    },
  );
  assert.deepEqual(
    plainInit(load([
      RENDERER_INIT_ARGUMENT + JSON.stringify({
        enhancementProgram: "toolbox-foundation",
        enhancementSelection: { nativeCursor: true },
      }),
      RENDERER_INIT_ARGUMENT + JSON.stringify({
        enhancementProgram: "target-observer",
        enhancementSelection: { nativeCursor: true },
      }),
    ]).api.init),
    {
      development: false,
      enhancementProgram: "none",
      enhancementSelection: { nativeCursor: false, tools: false },
      diagnosticProfile: "standard",
      templateFsTrace: false,
      texturePackGeneration: null,
      doubleClickMs: null,
    },
  );
  // Anything that is not the exact boolean `true`, and anything unparseable,
  // is off.
  for (const malformed of [
    '{"enhancementSelection":{"nativeCursor":"yes"}',
    '{"enhancementSelection":{"nativeCursor":1}}',
    // A double-click interval must be a plausible positive number of milliseconds.
    '{"doubleClickMs":"700"}',
    '{"doubleClickMs":-5}',
    '{"doubleClickMs":1e9}',
  ]) {
    assert.deepEqual(
      plainInit(load([RENDERER_INIT_ARGUMENT + malformed]).api.init),
      {
        development: false,
        enhancementProgram: "none",
        enhancementSelection: { nativeCursor: false, tools: false },
        diagnosticProfile: "standard",
        templateFsTrace: false,
        texturePackGeneration: null,
        doubleClickMs: null,
      },
      malformed,
    );
  }
});

test("the bridge and every namespace it exposes are frozen", () => {
  const { api } = load();
  assert.equal(Object.isFrozen(api), true);
  for (const key of Object.keys(api)) {
    assert.equal(
      Object.isFrozen(Reflect.get(api, key)),
      true,
      `${key} is not frozen`,
    );
  }
  // Two of those values are constants rather than namespaces of functions —
  // the launch configuration and the derived client's dirfd markers — and they
  // are frozen by the same loop.
  assert.equal(Object.isFrozen(api.init), true);
  assert.equal(Object.isFrozen(api.wasmBridgeMarkers), true);
});
