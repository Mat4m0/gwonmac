# WASM host and client certification

This document explains how `gwonmac` hosts the official Guild Wars WebAssembly
client. It also explains how the app enables build-specific repairs and tools.

This document owns the stable architecture and failure rules. Code and tests
own exact hashes, function indices, table slots, addresses, message IDs, ABI
sizes, and time limits.

## Module contract

The official JavaScript glue reads one global `Module` object. Declare it with
`var` because the generated glue declares it again.

The host selects the official JSPI WebAssembly file through `locateFile`.
`gw://app` streams the selected module from disk. This permits streaming
compilation without first copying the complete file into main-process memory.

Each protocol request reads one immutable `ActiveClient`. The request cannot
mix a JS file, WASM file, snapshot store, or compatibility result from another
generation.

Production does not use Asyncify as a fallback.

## Controller prompt texture

The optional PlayStation prompt style is a renderer-owned presentation change.
It wraps only the official client's Emscripten `glTexImage2D` and full-atlas
`glTexSubImage2D` imports. It does not patch WebGL prototypes, edit `Gw.dat`, or
alter the verified client artifacts.

The replacement requires the certified WebGL content checksum for Guild Wars'
256×512 RGBA controller atlas. The surrounding client SHA, width, and height
are not proof. The older native TexMod/uMod checksum is not accepted at runtime.
A content mismatch, malformed heap range, unsupported upload, or missing import
passes the original call through unchanged. During a match, the host temporarily
places the app-owned pixels at the existing WASM pointer, calls the synchronous
upload, and restores the client bytes in `finally`.

A level-zero redefinition, partial or compressed update, texture deletion, or
WebGL context reset withdraws the remembered match. This prevents a reused or
changed texture from inheriting stale replacement state.

Certified atlas upload (`CONTROLLER_PROMPT_ATLAS_CERTIFICATIONS` owns the
runtime values):

| Fact | Value |
| --- | --- |
| Observed JSPi client SHA-256 values | `b8cc509714b82b69fdfd79a26ba257aa4c9ef23d90bca9dfcbbd044e371cfb17`, `3cd87bf15df6812073b558e9f365c8fb8e2a54b1b4c37028e5d3a6cbaf5e6f9e` |
| WebGL upload | level 0, 256×512, RGBA/unsigned byte, 524,288 bytes |
| Direct uMod running CRC-32 | `0x74eb6846` (transform `direct`) |
| Matching candidates in the bounded diagnostic capture | 1 |
| Replacement PNG SHA-256 | `d3dcb98fa3bbc9541f6456a36611ebad44e557ef1099aad328393b4eca25f294` |

The client SHAs are evidence, not authority: the second client kept the same
atlas content after an ArenaNet rebuild. To recertify changed atlas content:

1. If ArenaNet now offers PlayStation symbols, delete the substitution.
2. Start a development build with a controller, or call
   `gwVirtualGamepad.activateUi()` in DevTools.
3. Read `gwControllerPromptTextureStats()` after the controller UI appears.
   Exactly one level-zero 256×512 RGBA candidate must be present; record all
   four reported hashes and do not choose a nearest match.
4. Confirm visually that replacing only this upload changes the controller
   prompts and no unrelated texture.
5. Add the observed hash and transform to
   `CONTROLLER_PROMPT_ATLAS_CERTIFICATIONS` and update the table above.

If the candidate is absent or ambiguous, leave the style off for that client.
Never certify from dimensions, the legacy native checksum, or visual similarity.

The replacement atlas is one removable static PNG composed from Kenney's CC0
Input Prompts; its provenance is in `THIRD-PARTY-NOTICES.md`. This is not a
Tools or Enhancement capability. It reads no game state, sends no command, and
is a launch-time renderer preference like render scale. An unknown atlas hash
passes through unchanged.

In an unpackaged development build, `gwVirtualGamepad` can expose Guild Wars'
real gamepad UI without hardware. Run `gwVirtualGamepad.activateUi()` in the
game window's DevTools console. Buttons 0–3 are Cross, Circle, Square, and
Triangle. The helper preserves physical controllers, exists only when the
preload marks the launch as development, and restores `navigator.getGamepads`
on unload. Button methods send normal gamepad state to the official client, so
use them only in a safe test area.

Awaited image, DNS, saved-login, Steam, advertisement, age, and shop operations
always return promises. The preload exposes only the required capability. The
main process keeps validation and native ownership. Steam is the only federated
provider that the host advertises (`app/renderer/login-provider.ts`), and it
advertises none while **Disable Steam login** is on in Settings › Game; the
client then shows only the email and password form. Narrow unavailable advertisement and shop
objects satisfy two defective client absence checks.

## Persistent game filesystem

The renderer initializes one Emscripten IDBFS mount before the official client
enters `main()`.

The initialization performs these steps:

1. Mount IDBFS under the app-owned `gw://app` origin.
2. Restore existing data.
3. Create the Skills and Equipment template directories.
4. Set the working directory to the mount.
5. Persist the directory invariant.
6. Release the Emscripten run dependency.

Startup stops if restore or initial persistence fails. The app must not continue
with temporary memory while telling the player that files are persistent.

The host normalizes Windows path separators at the Emscripten file-operation
boundary. Paths must remain relative and must not contain traversal.

The mount stores Guild Wars preferences, build templates, screenshots, and chat
logs. The app has no arbitrary native-file bridge.

**Reset Saved Files** records a restart request. The next startup clears only
the owned IDBFS origin before it mounts. This action does not clear ArenaNet
chunks, application settings, or Keychain items.

The official client restores a large `Gw.dat` file into this synchronous
filesystem. Do not remove it or bypass IDBFS to reduce a memory chart. Measure a
proven filesystem replacement with [Diagnostics and performance](diagnostics.md).

## Derived client chain

The downloaded official module is always canonical. The app can create
rebuildable derived modules:

```text
verified official module
  -> certified file-compatibility transform
  -> optional certified Core and Tools transform
  -> certified late stages: friend observer, Cartography, native double-click,
     sound decode repair
  -> selected module for this session
```

The app never edits the official artifact in place. A cache entry is not proof.
Reuse requires the bytes, metadata, capability profile, and shipped expected
hash to agree.

The two transforms use different input hashes. The second transform consumes
the first transform's output. They are not alternatives.

## File-compatibility transform

The official web client leaves required file operations incomplete. Without a
repair, template directories cannot be created or listed. Rename and delete can
also fail.

The deterministic transform connects only the affected call sites to bounded
IDBFS operations. It preserves the original routines for other callers.

The transform validates each complete changed caller. A change to control flow,
flags, path handling, or an unrelated call makes the proof refuse.

Each official client generation is proved once, in one verifier pass. One
isolated utility process reads the official WASM once, checks its hash, and
walks the whole derived chain for every release launch profile (Core and
Tools): template, Enhancement, friends, Cartography, native double-click and
the sound decode repair, each stage on the previous stage's output. It reports
the launch that is starting first, so Play waits only for that chain. The
process writes nothing. Known hashes take the same structural path as unknown hashes.

Play waits at most 120 s for the requested report. When that runs out, this
launch serves the official module with `check-failed`, but the pass is not
stopped: it drops to low priority, finishes the other proofs while the game
runs, and stores its record, so the next start reads the record. Low priority
is a nice value (below normal), a courtesy to the running game and not
isolation: macOS background QoS is not used. A hard bound of 10 minutes ends
any pass; a child that ignores the stop is killed 5 s later. Only one pass runs per install. A launch of the
same build joins the running pass; a launch of another build cancels it, and a
pass that was replaced never writes its record.

Main keeps the complete pass in one record per install
(`game/client-verdict.json`). The record is the verifier's own output plus its
key: official WASM SHA-256, official JS SHA-256, verifier ABI, pass ABI, the ABI
of every stage, and app version. Main signs it with HMAC-SHA256 under a
per-install key in the Keychain. At launch, a record counts only when its MAC verifies with that key
and its key equals the current one exactly; any mismatch, including an app
update, means a new pass. A record that counts goes through the same
acceptance boundary and per-stage guards as a fresh answer. A record that
authenticates but fails that boundary is deleted and the build is proved
again. Only a complete pass in which every launch was accepted is stored. A
full reset deletes the record. Without a usable Keychain key, nothing is stored
and every launch runs the pass.

Switching Tools never needs a new pass: the record holds both release
profiles. Core and Tools launches keep separate derived-module caches, so a
switch rebuilds nothing once both have run. Main still repeats each transform
and checks its output hash whenever it rebuilds a module.

A crash, timeout, changed file or malformed answer is a failed check, not a
verdict: nothing is stored, the features report `check-failed`, and the next
start tries again. An ambiguous match, unexpected layout or transform error is
a refusal, which a complete pass records like any other verdict. A stage
refuses by throwing a `ProofRefusal` (its `fail()`, an `EvidenceError` or a
`ProofLimitError`) or the WASM codec's `WasmFormatError` (`stage-refusal.ts`).
Anything else it throws, such as a `TypeError`, a plain `Error` or a stack
overflow, is a failed check for that stage: the pass is not stored and the
features of that stage report `check-failed` (for a stage before native
double-click, every capability). A guard that throws on
malformed verifier output is a failed check too: Main deletes a record that
caused it and serves the official module. Either way the app serves the
verified official module or the last stage that passed, and activation never
fails because of the check.

The pass records which Enhancement candidate each chain proved. When Main
serves a different one (it fell back where the pass did not), a later stage
whose proof was made for the pass's candidate cannot be used, and native
double-click reports `preparation-failed`, not a Guild Wars update.
When both fell back the same way, the later stages were proved on the served
candidate, and a refusal keeps its reason.

## Sound decode repair

The official client's MP3 decode task (`Engine/Sound/SndThread.cpp`) opens a
minimp3 decoder for each sound and never closes it. Every decode leaks the
decoder's 64 KiB seek index, so a sound-dense fight fills the 2 GB heap in
about 40 minutes; the graphics glitches and the memory warning before the
abort come from the same full heap. foogw found and measured it
(gwonmac/gwonmac#20).

`app/client/certification/sound-decode-repair.ts` is a certified stage after
native double-click, for Core and Tools launches alike. Both destructors of the
task first free the index, and the constructor first zeroes it, because the
decoder's open returns before clearing the decoder when it refuses its
arguments. The stage proves every role by its relocation-aware fingerprint and
how they connect: the shared vtable, the constructor passing `this + 88` to
the open, the open clearing 11,424 bytes and registering the index callback,
and that callback being the only function that touches `+6680`, so nothing
else can free the index. A build where any of this changed is refused, and the
client runs with its leak but otherwise unchanged. The stage reports no player
feature; diagnostics carry `transforms.soundDecodeRepair` and the
`wasm.soundDecodeRepair` gauge.

The streaming-sound task leaks the same way at a much lower rate and is not
repaired yet.

## Effective feature status

Main reports the effective served status for file saving, native double-click,
and each Enhancement capability and certified stage a Feature `uses`
(`ClientCompatibility.features` in `app/shared/contracts.ts`). Each
optional feature is `available`, `off`, or `unavailable`; unavailable features
also say whether a Guild Wars update, a preparation failure, or a failed
build check (`check-failed`) caused the refusal. The renderer never reconstructs these answers from settings, hashes,
or another feature.

The verifier returns independent feature facts. The runtime selects the largest
proved subset and removes each capability whose prerequisites are missing
(`requiresAll` and `requiresAny` in `app/shared/enhancement-contracts.ts`, for
example Team Apply without Party). It retries from the clean post-template
module after a feature-local failure. A common hook or final integrity failure
disables the dependent features while preserving independent proofs.

The renderer verifies the instantiated module's exact capability manifest.
Launch intent is not runtime proof.

## Certification authority

The isolated local semantic verifier is the sole runtime authority for file
compatibility, Core, and Tools capabilities. There is no remote certificate
feed. [ArenaNet client compatibility](arenanet-compatibility.md) owns the proof
rules, feature refusal boundaries, and patch day;
[Recover certification](recertify.md) is the maintainer runbook.

## Required compatibility and optional Tools

Required compatibility has two certification stages. The file-compatibility
transform restores persistent template operations. Certified Core adds the
Guild Wars cursor and native double-click, and every launch gets the sound
decode repair. These behaviors have no player switch when their proof passes.

Optional Features are off by default: new players start in the plain game.
[Settings](settings.md) (rule 6) owns the launch mode: what **Use Features**
stores, the restart it needs, and the Features-page row that says so. This
page owns what each launch loads. Every Feature except Progress and Team Apply
also has its own switch; those two follow the Features they `require`.

The persisted `gwonmacTools` value is desired state. The launch-time
`enhancementSelection.tools` value is the authoritative statement of what this
process loaded. Core selects a Core preload, registers no tool IPC, constructs
no optional store or network service, and reaches optional renderer and main
implementation only through uncalled dynamic imports. Shared validation,
settings fields, labels, disabled menu entries, and fixed companion ABI metadata
remain Core metadata. Tools implementation bytes may remain in the package.

Turning **Use Features** off during a Feature-capable launch immediately
removes Feature surfaces, shortcuts, aliases, observers, commands, file access,
and Trade network activity. It does not restart the game. The difference between
saved state and launch selection is the pending-unload state, which the Features
page shows as a restart notice. A restart selects the Core preload and module
graph; turning it on again before that restart reactivates the
already-loaded Features runtime and clears the notice.

After that restart, each Feature's own switch (for example Build Library,
Trade Chat, Travel or Xunlai Storage) controls its surface, shortcut, and
aliases during the session. Turning a tool off keeps its
saved data.

One function decides whether a Feature runs: `resolve`
(`app/shared/feature-resolve.ts`). Main gathers the facts it reads
(`app/main/feature-decision.ts`): the switches, what this launch loaded, the
developer program, and the verifier's status for each capability on the build
each game window serves. The launcher reads them in its snapshot; each game
window gets its own over `gw:features:get` and `gw:features:event` and adds
only where the character stands. Menus, shortcuts and Tools main parts ask
main's `featureOn`; the game host, the Hub and the companion parts ask the same
`resolve`. A capability the verifier did not prove keeps its Feature off with
a reason the Features tab shows. The companion publishes skill-slot geometry, not bindings, and the
renderer never turns a label into game input.

A Feature reaches another Feature through a typed link, not a window event
(`app/renderer/feature-links.ts`). The caller names the link in its manifest
(`links: { whispers: ["open"] }`); in its game window the link is null while
`resolve` has the target off, so the caller handles "not available", and a call
while the target's part is not running answers "unavailable" and reaches
nothing. Trade Chat opens a conversation with a seller this way. The in-game
Hub is no Feature; it names the links it calls in `HUB_LINKS`
(`app/features/links.ts`): Hub people opens a conversation and reads who
Whispers knows through Whispers' link, and travels to a friend through
Travel's, and its commands hand a typed item to Trade's search through Trade
Chat's, so a Feature that is off adds nothing to it. The friend list itself
is the `game.friends` block, which Whispers, Travel and Hub people read while
they show friends.

Native skill and effect drawing has a separate `nativeHudRendering` capability.
The local verifier checks its exact draw owners, traversal, and resource functions.
The transform rechecks those owners before it installs native HUD hooks. Core
and observation-only profiles preserve the original UI collection and destruction.
A changed drawing owner disables HUD presentation while leaving separately proved
skill, effect, and icon observations available to other consumers.

Disabled optional observers stop their domain reads. Core cursor observation
stays active. A small map-policy projection reads GWToolbox++'s PvP map flag
but keeps Guild Halls as an explicit gwonmac exception. PvP outposts close Tools
and Xunlai storage. Stricter live features also withdraw during transitions and
unknown regions.

If live integration is unavailable while the plain game is off and Build Library
remains enabled, the host can still mount the saved-library part of Tools. Players can
edit, import, and export builds and teams. Live party observation and Apply
remain unavailable. This host-only surface does not become
certification authority.

## Companion architecture

The Core and Tools transform installs one fixed dispatcher. It preserves each
game-owned original and calls that original exactly once before optional
observation.

One dependency-free Rust `no_std` side module reads bounded game memory. It has
no game-function imports. It cannot call back into Guild Wars from an observer.

The renderer allocates one bounded private block for the companion's data and
stack. A separate private table satisfies the side-module ABI. The companion
does not consume an existing game table entry for its own table.

The Tools companion's own regions (friends, chat, skill HUD, alcohol, progress,
effects, and the regions some features own) are allocated with the game's
`malloc`, and freed, in one fixed order, `COMPANION_HEAP_LAYOUT` in
`app/renderer/tools-companion-part.ts`. The kernel receives each region's
pointer at install, after the owned-region check, and no certificate or proof
stores an offset, so the order is a stability rule, not a proof input: a new
region takes the last place, so the memory that already works never moves. The
installer refuses a part that owns memory without a place in the table; every
other part's order is free.

The build verifies the kernel's ABI, imports, exports, private memory, lack of a
start function, and reproducible output. The renderer checks its hash before
compilation.

The companion publishes fixed-size typed snapshots. A sequence lock rejects
torn reads. Snapshots contain scalar values and no pointers. No per-frame memory
view crosses preload or IPC. Domain modules own decoding and presentation;
`certified-companion-installation.ts` owns only installation and teardown.

The snapshot publishes Xunlai access as a tri-state value. `true` means the
snapshot confirmed PvE, a non-guild-hall outpost, the current player's matching
record, and a clear access-denied flag. `false` means a fresh observation
confirmed an ineligible region, map, or player record. `null` means the proof is
missing, loading, contradictory, or stale. The storage gate uses this game
snapshot directly. A storage-only profile allocates no party observer or party
buffers, so a missing or broken roster cannot enable or disable storage.

Do not add a generic hook registry, plugin loader, raw memory API, arbitrary
function call, shared-memory packet bus, or second game model.

Quick Travel friend search uses a separately certified stage after
Enhancements. It preserves the preceding module if its proof refuses. The
companion follows the proved login request, queue, callback, and invalidation
sequence before it reads the native friend table. It publishes only a
session-local key, presence, reported map ID, alias, and current character name.
The snapshot exists only while the Travel palette is open in a supported
region. It is cleared before logout, disconnect, login, and feature withdrawal.

A friend row can authorize only the map ID shown by the ordinary reviewed
Travel catalogue. The existing context, unlock, and dispatch checks run again
when the player selects it. Matching friends remain visible when they are
offline, their map is unknown, or their destination is locked or outside the
current travel context; the row is disabled and explains why. Friend data is
never persisted.

## Command boundary

Team Apply, Travel, Xunlai, and chat aliases are separate certified
capabilities. Travel and Xunlai share a private bounded game-thread mailbox and
drain implementation, but each has its own proof, setting, manifest status, and
runtime gate. Chat aliases are effective only when at least one of those local
actions proves, and parser generation includes only commands backed by proved
actions. The profile exports no generic opcode, packet, dispatcher, or address
surface.

The named storage action backs Xunlai Storage's shortcut (Command-S), menu item and Hub row. It
queues a fixed `{ agent: 0, type: 0, data: 3 }` DataWindow payload, then calls
the certified client DataWindow handler at the existing game-thread drain. It
does not send that payload to ArenaNet. The action is enabled only with its
separate Tools setting and a fresh snapshot that proves the current player is
in a supported PvE outpost and can access storage. Every snapshot update
resynchronizes the action, so loading, character, account, and map transitions
revoke stale access immediately.

The player-record access proof is an optional, all-or-nothing feature
certificate. If it is absent, its six configuration words are zero and the
kernel can publish only `null` for Xunlai. A separately proved Travel dispatcher
remains usable; no party-state fallback is allowed.

Travel accepts only one reviewed map ID from the renderer. The exact `/tp`
command sets one named, one-shot palette toggle that the renderer takes and
clears. Search text, aliases, destinations, and numbered shortcuts stay
in the host-owned Vue interface. The play-region snapshot publishes a closed
Pre-Searing or world Travel context from the certified `AreaInfo` region. It
also publishes a fixed 28-word map-unlock bitset only after the certified
`WorldContext` array is read completely; unknown evidence stays unknown instead
of looking like every map is locked. The host combines both facts before it
offers or queues a destination. Pre-Searing characters can use only the six
reviewed Pre-Searing outposts, and world characters cannot return across the
Searing boundary. At the certified frame drain, the transform rechecks the
reviewed map list and live unlock bit, then invokes the independently proved
client helper that resolves the player's current region and language, validates
those values, and writes the four-word Travel payload with district Any. It then
calls the
exact client Travel dispatcher with `kTravel`. An unknown or locked map,
unreadable unlock array, unresolved live context, or changed helper stops only
Travel without dispatching another client UI message.

Guild Hall travel is a separate named action inside Travel. It does not treat a
Guild Hall layout map ID as an ordinary destination. The companion publishes
only whether the current character has a nonzero Guild Hall key and whether
the current `AreaInfo` record has the Guild Hall flag. The 16-byte key stays
inside the game module.

At the game-thread drain, the action calls the certified current-area type
reader. Type `4` sends `kLeaveGuildHall` with no payload. Every other
supported ready area re-reads the current guild key, checks its pointer and four
words, copies it into the private Travel payload, and sends `kGuildHall`.
Changed or missing Guild Hall evidence removes only this action. Ordinary map
Travel remains available.

The Tools host owns one Travel attempt: `idle`, `queued`, or `loading`. A
three-second start deadline and a separate thirty-second arrival deadline both
return it to `idle`; disconnect, corrupt snapshot, and other non-loading states
also end a loading attempt. The Vue component renders this state but does not
interpret the game protocol or own its timers.

Recent destinations are independent of attempt state. The host records every
changed ready map that belongs to the reviewed direct-travel catalogue,
including arrivals outside the palette. Main serializes at most ten unique map
IDs per character in atomic `travel-history.json`. The companion hashes the
official 128-bit character UUID before publication; raw UUIDs and names never
cross the boundary or reach disk. Recent excludes the current map and any
positively locked destination. The small local catalogue can still show the
reviewed current outpost as disabled when a ferry reached it without an unlock.
History cannot authorize travel.

Shortcut slots remain in `settings.json` in the district-bearing shape that
older releases wrote. The runtime projects those records to map IDs and ignores
their district values. Synonyms live in `travel-preferences.json`, a
Travel-owned atomic document.
Main exposes one composed Travel preference snapshot to every renderer. A save
includes the snapshot the renderer edited. Main refuses the save if another
window changed either durable owner first. One accepted save can change
shortcut slots or the Travel-owned document, never both. Main also serializes
ordinary `settings.json` writes with Travel writes, so a settings change cannot
replace a concurrent shortcut change.

Team Apply requires the Build Library Feature, a proved Team Apply
capability, a positively classified PvE outpost, fresh party state,
and an explicit player action.

The runner checks policy before each command and while it confirms results. A
map transition or policy change stops the operation. A refusal is an explicit
result. It is not inferred from a command builder's return value.

The companion remains read-only. Command construction and confirmation stay in
their named domains.

## Failure and teardown

Installation validates the manifest, exports, table, kernel ABI, and allocation
ranges. It enables dispatch last.

Teardown uses the reverse safety order:

1. Disable dispatch.
2. Stop observers and UI.
3. Clear the callback only when its identity matches.
4. Free owned regions.
5. Drop references.

Failure falls back to the strongest proven earlier stage. A Tools failure uses
the file-compatible module. A complete certification failure uses the official
module.

Use [Enhancement development](enhancement-development.md) for change and
recertification procedures.
