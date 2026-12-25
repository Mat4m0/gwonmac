# Account profiles

This document owns the account-profile data and launch boundary.

## Product model

Every installation has at least one profile. There is no Single or Multiple
Accounts mode. The launcher always opens first, lists profiles, and lets the
player add another account without a restart.

One profile ID owns at most one live game window. **Play** opens a closed
profile. **Show** restores and focuses its existing window. Profiles open
sequentially and the first new window remains the client-generation canary.
Failure in one profile does not close another profile.

The account picker offers **Play** or **Show** beside each account. These
actions affect only that account and do not change the remembered selection.
Checkboxes choose the group for the main launch button. Opening accounts
cannot be launched again; failed accounts offer **Retry**. The picker
scrolls when the account list exceeds the available window height. Waiting
accounts offer **Cancel** without changing the remembered selection.

Accounts uses compact rows with selection checkboxes and individual actions.
The last selected account remains checked until another account is selected.
**Edit** changes the name, icon, and color. Names remain unique across the
workspace and update open game-window titles. An adopted Main account stores
its optional display name in `legacyPrimaryProfileName` in the workspace;
its profile ID, storage, and login remain unchanged. Name and appearance
writes use their existing owners. If one write fails, the editor stays open
and warns that some changes may already be saved. Retrying is safe.

The launcher remembers the last Home or Accounts page in its presentation
preferences. Settings and Help do not replace this startup
destination. Missing preferences keep Home as the default. Existing documents
need no migration. Older builds ignore these additive presentation fields;
saving with an older build can discard the remembered page or adopted name.

## Canonical owners

| State | Owner |
|---|---|
| Profile registry and deletion journal | `multi/workspace.json` |
| Launcher setup, content order, starting page, remembered selection, profile appearance | `launcher-state.json` |
| Live profile state | Main-process profile runtime |
| Queued launch intent and launcher snapshot | Main-process launcher orchestrator |
| Launcher and game-window identity | Main-process window registry |
| Window presentation | Main-process window coordinator |
| Launcher bounds and window mode | `launcher-window-state.json` |
| Application settings, client downloads, repair, updates, Tools install | Global main-process owners |
| Cartography visited-map knowledge | Global `cartography-map-knowledge.json` |
| Login, Steam session, game storage, private libraries, window state | Resolved profile storage |
| Shared templates and builds | Existing shared Multi libraries |

The renderer displays validated snapshots and sends narrow commands. It never
chooses storage, migrates data, owns update state, or identifies its profile.
Main resolves the immutable profile from the registered native sender.

`launcher-state.json` contains presentation state only. It is created
atomically before account bootstrap and is not another profile or settings
store. Corrupt JSON is copied to a durable diagnostic backup while the source
remains in place, then conservative defaults atomically replace it. A crash at
any point therefore retries corruption recovery instead of looking like a
fresh installation. Recovery skips forced setup and keeps **Launcher
preferences were reset** pending across restarts until the player dismisses
the recovery notices. Ordinary read failures remain fatal and are never
treated as corruption.

Every other stored JSON document follows the same split (`json-document.ts`):
only damaged content is set aside, never a file that could not be read. A
damaged `templates.json` is copied to a backup and stays in place until the
next save replaces it. The account starts without a library, so the game keeps
its own template files; an empty library would delete them. When the library
cannot be read at all, the account also starts, and that window saves no
templates.

The guided launcher tour has been removed. Existing `introductionVersion`
fields are ignored on load and disappear on the next presentation save.

## Existing installation adoption

The first unified launch publishes the workspace atomically and idempotently:

- A fresh installation gets one isolated profile named **Main account**.
- Released Single Account data is adopted as **Main account** in place.
- An existing Multiple Accounts workspace keeps all profile IDs and data.
- Dormant Multiple Accounts profiles remain beside an adopted Main account.
- An interrupted publish reloads the durable candidate before deciding whether
  it committed. A retry cannot create duplicate profiles.
- A corrupt, future, or impossible workspace is never quarantined or replaced.
  Startup offers Retry or Quit and leaves source bytes untouched.

The adopted Main account is a virtual profile with one reserved public ID. It
does not consume the 16 isolated-profile limit and is not inserted into the
old `profiles` array. `launcher-mode.json` stays byte-for-byte untouched and has
no operational role. [Migrations](migrations.md) tracks this adapter.

## Storage resolver

Only `profile-storage.ts` knows about adopted storage.

The adopted Main account resolves to the released default Electron session,
fixed Keychain items, root build library, native template filesystem, root
reset marker, and root window state. No file or credential is copied, moved,
linked, or deleted during cutover.

A normal profile resolves to `persist:gw-multi-<profileId>`, profile-scoped
Keychain items, profile game storage, private window state, and the selected
existing shared or private template/build library.

Deleting a normal archived profile is journaled before native cleanup. The
adopted Main account cannot be archived or deleted while it owns released
storage.

Main account is the first active account in the launcher list: the adopted
profile when there is one, else the first profile that is not archived.
`archiveMultiProfile` refuses to archive it for every caller, so one account
always stays to play.

## Companion window policy

The launcher remains visible while profiles open. After complete success, it
hides and focuses the first selected game. **Show** also hides the launcher
after it restores the selected game. A failure keeps the launcher visible for
recovery. This keeps the launcher out of normal game-window switching.

**Window → Show Launcher** restores it without changing a game. **Settings…**
restores it at Settings. Closing the launcher hides it while a game is open.
Closing one game affects only that profile; closing the final game reveals the
launcher. A Dock activation restores the most recently used live window. If
that window has closed, it falls back through the previous game windows before
revealing the launcher. The Dock and Window menus' **Show Launcher** commands
preserve the current launcher page. The native **Accounts** menu opens account
management or activates a named account. Running accounts show their existing
window; waiting and opening accounts cannot be launched again. Menu names and
states refresh from the canonical launcher snapshot.

The launcher restores its normal bounds and maximized or fullscreen state
independently of game windows. It reuses the existing display-fitting rules
when a saved monitor is unavailable. Placement writes are queued and flushed
on close and application quit.
A second app launch restores the launcher explicitly. An asynchronous Play
completion does not steal focus if the player has already moved to another app.

The policy uses normal `BrowserWindow` ordering. It does not use always-on-top,
panels, parent-child windows, all-workspaces behavior, or an AppKit bridge.
Physical Dock, Command-Tab, Spaces, Stage Manager, and multi-display ordering
remain packaged macOS qualification boundaries.

## Launch queue and first frame

The main process owns one ordered queue of requested profile IDs, kept in
`core/profile-runtime.ts` with each profile's launch state: a profile is
Waiting exactly while it is in the queue. Play appends a Ready profile without
a window, and a Failed one as a retry that replaces its window and starts with
fresh renderer recovery, also after the player closed that window. With a
playable client the queue drains at once; during first preparation the
profiles wait and preparation continues independently. The drain opens one
profile at a time and takes the next one from the queue each time, so Cancel
waiting removes any profile that has not started, also while an earlier
profile of the same Play is still opening. Cancel returns a profile to the
row it had before Play: Ready, or Failed for a retry, so its failed window
still offers Retry. A Play that joins a running drain
waits for its own profiles and fails only if one of them failed; new windows
cascade from the first profile of each Play. The first candidate window
completes the existing client canary before another profile starts; if the
canary fails, every waiting profile returns to Ready. A global client failure
moves the launcher to one repair state without marking every profile as
failed.

A game window is created only after a playable client exists. Electron keeps it
hidden after `ready-to-show`; the game renderer then submits the dedicated
`gameReadyToPresent` event with its owning profile. Main accepts that event once per document,
restores maximize or fullscreen state, and presents the window only if the
launch still owns focus. A crash or 90-second timeout destroys only that
profile window and returns a local retry state. A crash first rolls back an
unconfirmed client, so Retry opens one that worked. Diagnostics are not used as
presentation control flow.

**Open** means the profile owns an existing native game window with a live
renderer; it does not imply a game-server login or network connection. Hidden
and minimized windows remain Open. Normal closure returns the profile to
Ready. Renderer failure removes Open immediately: automatic recovery and
manual reload use Opening until the replacement document submits its first
frame; unrecovered failure offers Retry. Reload does not restore old
bounds or steal focus. Late startup checks cannot promote a closed or replaced
window back to Open.

Main publishes lifecycle changes through revisioned launcher snapshots. The
launcher subscribes before fetching its initial snapshot and ignores older
revisions, so closing a window during connection cannot leave stale status.
Snapshots reconcile running state against the existing window registry and
renderer health. There is no polling timer, persisted online flag, or second
window registry.

## Security boundary

The launcher uses the isolated `persist:gw-launcher` session and exact
`gw://app/launcher/index.html` main-frame URL. Its reduced preload can read the
revisioned launcher snapshot and request validated profile, setup, settings,
Tools, game-file, update, and external-link actions. It cannot access game
sockets, credentials, Steam tokens, player files, templates, snapshots, or game
diagnostics. Game windows cannot invoke launcher mutation channels.

## Account switching from Hub

Hub exposes the existing account launcher through two game-only capabilities:
`accounts.get` returns names and runtime state, and `accounts.open` accepts one
saved target ID plus `open` or `replace`. Main resolves the current account from
its immutable window registry. The renderer cannot submit a source account or
close an arbitrary window. No credentials or filesystem paths enter Hub.

`acc second` presents explicit choices to keep the current account open or replace
it. An already-running target is focused rather than duplicated. Replacement first
activates the target and checks its running state, then invokes the source window's
normal filesystem-save and close path. A refused, incomplete or duplicate launch
leaves the source open. A cancelled close leaves both windows open. The user still
signs in through the normal game flow; this is a profile-window switch, not an
automatic login or cross-account character lookup.

Focused tests cover launch ordering, keep-open behavior, failures, duplicate
requests, current-account refusal and request validation. The offline Hub fixture
records synthetic actions and never opens or closes a real account.
