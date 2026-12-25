import { expect, test, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { closeOffline, isDomActiveElement, launchPlayableClient, type OfflineFixture } from './fixtures.mjs';
import { startGameInput } from './input-helpers.js';
import { buildId, skillBarOf, teamId, teamSlotsOf } from '../../app/shared/builds/library.js';

/**
 * The Hub input contract at the native boundary (spec §13): physical shortcut
 * interception in main, key releases, game focus restoration, direct scopes and
 * native-dialog priority. A canvas key recorder stands in for Guild Wars' canvas
 * listeners. A key can reach the game only while the canvas has focus, so each
 * release check sends the key-up after the press has moved focus back to the
 * canvas. The fixture's golden table
 * (`app/ui/tools/tests/keyboard-contract.golden.json`, run by vitest and
 * Playwright) covers the same keys without the main process.
 */
type RecordingWindow = typeof window & { __hubContractKeys?: string[]; __hubContractPointer?: string[]; __hubContractTrips?: number[] };
type DialogRecord = { __hubContractDialogs?: string[] };
type Modifier = 'meta' | 'shift' | 'isautorepeat';

async function launch(settings: Record<string, unknown> = {}) {
  const fixture = await launchPlayableClient('gw-hub-input-contract-e2e-', {}, userData =>
    writeFile(path.join(userData, 'settings.json'), JSON.stringify({ gwonmacTools: true, buildLibrary: true, ...settings })));
  await startGameInput(fixture.page);
  await fixture.page.evaluate(() => {
    document.getElementById('loading')?.classList.add('gone');
    const canvas = document.getElementById('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('#canvas is missing');
    const keys: string[] = [];
    const pointer: string[] = [];
    Object.assign(window as RecordingWindow, { __hubContractKeys: keys, __hubContractPointer: pointer });
    // A synthetic key is the buffered character-select Enter that input.ts sends in place of a physical one.
    for (const type of ['keydown', 'keyup'] as const) {
      canvas.addEventListener(type, event => { keys.push(`${type}:${event.code}${event.repeat ? ':repeat' : ''}${event.isTrusted ? '' : ':synthetic'}`); }, true);
    }
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick'] as const) {
      canvas.addEventListener(type, event => { pointer.push(`${type}:${event.detail}`); }, true);
    }
    canvas.focus();
  });
  return fixture;
}

const canvasKeys = (page: Page) => page.evaluate(() => [...(window as RecordingWindow).__hubContractKeys ?? []]);
const clearCanvasKeys = (page: Page) => page.evaluate(() => { (window as RecordingWindow).__hubContractKeys?.splice(0); });
const canvasPointer = (page: Page) => page.evaluate(() => [...(window as RecordingWindow).__hubContractPointer ?? []]);
const canvasKeysFor = async (page: Page, code: string) => (await canvasKeys(page)).filter(key => key.includes(code));

/** One physical key event through Electron's input pipeline, so main's shortcut claiming runs. */
async function sendKey(fixture: OfflineFixture, type: 'keyDown' | 'keyUp', keyCode: string, modifiers: Modifier[] = []) {
  await fixture.app.evaluate(({ BrowserWindow }, { url, type, keyCode, modifiers }) => {
    const contents = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url)?.webContents;
    if (!contents) throw new Error('Game fixture window is missing');
    contents.sendInputEvent({ type, keyCode, modifiers });
  }, { url: fixture.page.url(), type, keyCode, modifiers });
}
async function chord(fixture: OfflineFixture, keyCode: string, modifiers: Modifier[] = []) {
  await sendKey(fixture, 'keyDown', keyCode, modifiers);
  await sendKey(fixture, 'keyUp', keyCode, modifiers);
}
/**
 * A held key as macOS delivers it: one press, then (after `whilePressed`, which
 * waits for the press to close its surface) three auto-repeats and the release.
 */
async function hold(fixture: OfflineFixture, keyCode: string, whilePressed: () => Promise<void>) {
  await sendKey(fixture, 'keyDown', keyCode);
  await whilePressed();
  for (let repeat = 0; repeat < 3; repeat++) await sendKey(fixture, 'keyDown', keyCode, ['isautorepeat']);
  await sendKey(fixture, 'keyUp', keyCode);
}
/** Electron's own mouse events at one point, `count` presses 120 ms apart, with the click counts macOS reports. */
async function nativeClickRun(fixture: OfflineFixture, x: number, y: number, count: number) {
  const send = (events: readonly Record<string, unknown>[]) => fixture.app.evaluate(({ BrowserWindow }, { url, events }) => {
    const contents = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url)?.webContents;
    if (!contents) throw new Error('Game fixture window is missing');
    for (const event of events) contents.sendInputEvent(event as unknown as Electron.MouseInputEvent);
  }, { url: fixture.page.url(), events });
  await send([{ type: 'mouseMove', x, y }]);
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    await send([{ type: 'mouseDown', x, y, button: 'left', clickCount }, { type: 'mouseUp', x, y, button: 'left', clickCount }]);
    if (clickCount < count) await fixture.page.waitForTimeout(120);
  }
}
/** Replaces the native Quit or Reload sheet with Cancel and records each message it would show. */
async function stubQuitOrReloadSheet(fixture: OfflineFixture) {
  await fixture.app.evaluate(({ dialog }) => {
    const record: string[] = [];
    (globalThis as DialogRecord).__hubContractDialogs = record;
    Object.defineProperty(dialog, 'showMessageBox', {
      configurable: true,
      // The sheet's Cancel button (cancelId 2).
      value: async (_window: unknown, options: { message?: string }) => { record.push(options.message ?? ''); return { response: 2, checkboxChecked: false }; },
    });
  });
  return {
    dialogs: () => fixture.app.evaluate(() => [...(globalThis as DialogRecord).__hubContractDialogs ?? []]),
    clear: () => fixture.app.evaluate(() => { (globalThis as DialogRecord).__hubContractDialogs?.splice(0); }),
  };
}
/** An outpost-ready Travel whose trips are recorded and arrive at once, so the next trip is not refused as in progress. */
async function installReadyTravel(page: Page) {
  await page.evaluate(async () => {
    const specifier = './features/travel/renderer/travel-palette.js';
    const module = await import(specifier) as typeof import('../../app/features/travel/renderer/travel-palette.js');
    const trips: number[] = [];
    (window as RecordingWindow).__hubContractTrips = trips;
    const ready = (mapId: number) => ({
      status: 'ready', mapId, travelContext: 'world', characterKey: null, guildHall: false, hasGuildHall: false, explorable: false,
      unlockedMapWords: Array.from({ length: 28 }, () => 0xffff_ffff),
    } as const);
    const palette = module.createTravelPalette(document.body, {
      travel: request => { trips.push(request.mapId); setTimeout(() => palette.update(ready(request.mapId)), 0); },
      guildHall: () => undefined, guildHallUnavailable: () => null, unavailable: () => null,
    });
    palette.setEnabled(true);
    // Command-T reaches the palette through Travel's link, as its companion part provides it.
    const linksPath = './feature-links.js';
    const links = await import(linksPath) as typeof import('../../app/renderer/feature-links.js');
    links.provideLink('travel', { toggle: palette.toggle, friendTripBlocked: () => 'unavailable', toFriend: () => 'unavailable', showProgress: () => 'unavailable' });
    // Beacon's Perch: neither Kamadan nor favourite 1 (Ascalon City), so both are trips.
    palette.update(ready(133));
  });
}
const trips = (page: Page) => page.evaluate(() => [...(window as RecordingWindow).__hubContractTrips ?? []]);

const hubOf = (page: Page) => page.getByRole('dialog', { name: /^Hub(?: — .+)?$/u });
const searchOf = (page: Page) => page.locator('.hub-search input');

test('Command-R and typed search stay in the Hub, and the game gets the next key after it closes', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await page.keyboard.type('kam');
    await expect(searchOf(page)).toHaveValue('kam');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(hub).toBeHidden();
    await expect.poll(() => isDomActiveElement(page.locator('#canvas'))).toBe(true);
    await clearCanvasKeys(page);
    await page.keyboard.press('w');
    expect(await canvasKeys(page)).toEqual(['keydown:KeyW', 'keyup:KeyW']);
  } finally { await closeOffline(fixture); }
});

test('Command-R returns an open Hub to Home and keeps its press out of the game', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await searchOf(page).fill('kam');
    await clearCanvasKeys(page);
    // Command-R returns to Home; its repeat and release stay owned by that press.
    await sendKey(fixture, 'keyDown', 'R', ['meta']);
    await expect(hub).toBeVisible();
    await expect(hub.locator('.hub-caption')).toHaveText('Home');
    await expect(searchOf(page)).toHaveValue('kam');
    await sendKey(fixture, 'keyDown', 'R', ['meta', 'isautorepeat']);
    await sendKey(fixture, 'keyUp', 'R', ['meta']);
    await page.keyboard.press('w');
    await expect(searchOf(page)).toHaveValue('w');
    expect(await canvasKeys(page)).toEqual([]);
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await expect(hub).toBeHidden();
    await page.keyboard.press('w');
    // The release belongs to the claimed press; the next key belongs to the game.
    expect(await canvasKeys(page)).toEqual(['keydown:KeyW', 'keyup:KeyW']);
  } finally { await closeOffline(fixture); }
});

test('Command-B and Command-T open their scope in the open Hub and never type into search', async () => {
  const fixture = await launch({ travelPalette: true });
  try {
    const { page } = fixture;
    await page.evaluate(async () => {
      const specifier = './features/travel/renderer/travel-palette.js';
      const module = await import(specifier) as typeof import('../../app/features/travel/renderer/travel-palette.js');
      const palette = module.createTravelPalette(document.body, {
        travel: () => undefined, guildHall: () => undefined, guildHallUnavailable: () => null, unavailable: () => null,
      });
      palette.setEnabled(true);
      // Command-T reaches the palette through Travel's link, as its companion part provides it.
      const linksPath = './feature-links.js';
      const links = await import(linksPath) as typeof import('../../app/renderer/feature-links.js');
      links.provideLink('travel', { toggle: palette.toggle, friendTripBlocked: () => 'unavailable', toFriend: () => 'unavailable', showProgress: () => 'unavailable' });
    });
    const hub = hubOf(page);
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    // The Build Library loads after launch, and until then Command-B honestly refuses with
    // "Build Library is loading". Wait until the Hub offers it, so the race cannot decide the case.
    await searchOf(page).fill('build library');
    await expect(hub.locator('.hub-row[data-id="builds"]')).toHaveAttribute('aria-disabled', 'false');
    await searchOf(page).fill('kam');
    await chord(fixture, 'B', ['meta']);
    await expect(hub.locator('.hub-caption')).toHaveText('Build Library');
    await expect(searchOf(page)).toBeFocused();
    await expect(searchOf(page)).toHaveValue('');
    await chord(fixture, 'T', ['meta']);
    await expect(hub.locator('.hub-caption')).toHaveText('Travel');
    const travel = page.getByRole('combobox', { name: 'Destination, phrase, or friend' });
    await expect.poll(() => isDomActiveElement(travel)).toBe(true);
    await expect(travel).toHaveValue('');
    expect([...await canvasKeysFor(page, 'KeyB'), ...await canvasKeysFor(page, 'KeyT')]).toEqual([]);
  } finally { await closeOffline(fixture); }
});

test('Command-D hands the open Hub to Whispers, and its closing release stays out of the game', async () => {
  const fixture = await launch({ whispersEnabled: true });
  try {
    const { page } = fixture;
    await page.evaluate(async () => {
      const modelPath = './shared/whisper-session.js';
      const surfacePath = './features/whispers/renderer/whisper-surface.js';
      const model = await import(modelPath) as typeof import('../../app/shared/whisper-session.js');
      const surface = await import(surfacePath) as typeof import('../../app/features/whispers/renderer/whisper-surface.js');
      const session = model.createWhisperSession(async () => {});
      session.setAvailable(true);
      const { toggle } = surface.createWhisperSurface(document.body, session);
      // Command-D reaches the surface through Whispers' link, as its companion part provides it.
      const linksPath = './feature-links.js';
      const links = await import(linksPath) as typeof import('../../app/renderer/feature-links.js');
      links.provideLink('whispers', { toggle, open: () => 'unavailable', people: () => 'unavailable' });
    });
    await expect(page.locator('#whisper-window')).toBeAttached();
    const hub = hubOf(page);
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await chord(fixture, 'D', ['meta']);
    await expect(hub).toBeHidden();
    await expect(page.locator('#whisper-person')).toBeFocused();
    await clearCanvasKeys(page);
    // Held Command-D closes Whispers and returns focus to the game before D is released.
    await sendKey(fixture, 'keyDown', 'D', ['meta']);
    await expect(page.locator('#whisper-window')).toBeHidden();
    await expect.poll(() => isDomActiveElement(page.locator('#canvas'))).toBe(true);
    await sendKey(fixture, 'keyUp', 'D', ['meta']);
    await page.keyboard.press('w');
    expect(await canvasKeys(page)).toEqual(['keydown:KeyW', 'keyup:KeyW']);
  } finally { await closeOffline(fixture); }
});

test('Command-Q opens the native Quit or Reload sheet over the open Hub, and Cancel leaves the Hub as it was', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const { dialogs } = await stubQuitOrReloadSheet(fixture);
    const hub = hubOf(page);
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await searchOf(page).fill('kam');
    await clearCanvasKeys(page);
    await sendKey(fixture, 'keyDown', 'Q', ['meta']);
    await expect.poll(dialogs).toEqual(['Quit or reload Guild Wars?']);
    await sendKey(fixture, 'keyUp', 'Q', ['meta']);
    // Main owns Command-Q before the Hub: nothing reaches search or the game, and the task survives.
    await expect(hub).toBeVisible();
    await expect(searchOf(page)).toHaveValue('kam');
    await expect(searchOf(page)).toBeFocused();
    expect(await canvasKeysFor(page, 'KeyQ')).toEqual([]);
    expect(await dialogs()).toEqual(['Quit or reload Guild Wars?']);
  } finally { await closeOffline(fixture); }
});

const openWindows = (fixture: OfflineFixture) => fixture.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(win => !win.isDestroyed()).length);

// HUB-001: the Hub row promises this sheet, so it opens it and never quits directly.
test('the Hub "Quit or Reload Game…" row opens the same native sheet and quits nothing', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const { dialogs } = await stubQuitOrReloadSheet(fixture);
    await chord(fixture, 'R', ['meta']);
    await expect(hubOf(page)).toBeVisible();
    await searchOf(page).fill('reload');
    await clearCanvasKeys(page);
    await page.keyboard.press('Enter');
    await expect.poll(dialogs).toEqual(['Quit or reload Guild Wars?']);
    // Cancel resumes the originating task, as the browser contract already asserts.
    await expect(hubOf(page)).toBeVisible();
    await expect(searchOf(page)).toHaveValue('reload');
    await expect(searchOf(page)).toBeFocused();
    expect(await openWindows(fixture)).toBeGreaterThan(0);
    expect(page.isClosed()).toBe(false);
    expect(await canvasKeysFor(page, 'Enter')).toEqual([]);
  } finally { await closeOffline(fixture); }
});

// PTR-28 (HUB-001, HUB-242): a human double-click on the row or on the footer
// primary, or one click on the row, asks for the sheet once. Cancel restores
// the task without replaying the trailing click into the game.
test('clicks on the "Quit or Reload Game…" row or its footer primary show the sheet once and quit nothing', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    const sheet = await stubQuitOrReloadSheet(fixture);
    const centre = async (locator: import('@playwright/test').Locator) => {
      const box = (await locator.boundingBox())!;
      return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)] as const;
    };
    const cases: [string, number, () => import('@playwright/test').Locator][] = [
      ['row double-click', 2, () => hub.locator('.hub-row', { hasText: 'Quit or Reload Game' }).first()],
      ['row click', 1, () => hub.locator('.hub-row', { hasText: 'Quit or Reload Game' }).first()],
      ['footer double-click', 2, () => hub.locator('.hub-primary')],
    ];
    for (const [name, count, target] of cases) {
      await page.evaluate(() => window.gwHub?.show());
      await expect(hub).toBeVisible();
      await searchOf(page).fill('reload');
      await expect(hub.locator('.hub-primary'), name).toContainText('Review options');
      const [x, y] = await centre(target());
      await sheet.clear();
      await page.evaluate(() => { (window as RecordingWindow).__hubContractPointer?.splice(0); });
      await nativeClickRun(fixture, x, y, count);
      await expect(hub, name).toBeVisible();
      await expect(searchOf(page), name).toHaveValue('reload');
      await expect(searchOf(page), name).toBeFocused();
      await expect.poll(sheet.dialogs, { message: name }).toEqual(['Quit or reload Guild Wars?']);
      // Past the double-click interval, so a second request or a trailing click would have arrived.
      await page.waitForTimeout(800);
      expect(await sheet.dialogs(), name).toEqual(['Quit or reload Guild Wars?']);
      expect(await canvasPointer(page), name).toEqual([]);
      expect(await openWindows(fixture), name).toBeGreaterThan(0);
      expect(page.isClosed(), name).toBe(false);
    }
  } finally { await closeOffline(fixture); }
});

test('Shift-Tab moves focus inside the open Hub and never reaches the game', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await expect(searchOf(page)).toBeFocused();
    await clearCanvasKeys(page);
    await chord(fixture, 'Tab', ['shift']);
    await expect(searchOf(page)).not.toBeFocused();
    expect(await page.evaluate(() => document.getElementById('hub')?.contains(document.activeElement) ?? false)).toBe(true);
    expect(await canvasKeysFor(page, 'Tab')).toEqual([]);
  } finally { await closeOffline(fixture); }
});

// HUB-003: a press the Hub owns keeps its key-up and repeats out of the game.
test('the Escape that closes the Hub never reaches the game, held or tapped', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    for (const repeats of [0, 3]) {
      await page.evaluate(() => window.gwHub?.show());
      await expect(hub).toBeVisible();
      await clearCanvasKeys(page);
      for (let press = 0; press <= repeats; press++) await page.keyboard.down('Escape');
      await page.keyboard.up('Escape');
      await expect(hub).toBeHidden();
      expect(await canvasKeys(page)).toEqual([]);
    }
  } finally { await closeOffline(fixture); }
});

// KEY-23 (HUB-003): Command-Backspace is the game's while the Hub is closed. In the Hub
// it is Back, one level per physical press, and neither its repeats nor its release
// reach the game; a later key does.
test('Command-Backspace reaches chat unchanged with the Hub closed, and a held one in the Hub goes back one level only', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    const caption = hub.locator('.hub-caption');
    // (a) The Hub is closed and the game's chat field has text.
    await page.evaluate(() => {
      const field = document.getElementById('osk-input-text');
      if (!(field instanceof HTMLInputElement)) throw new Error('#osk-input-text is missing');
      const chat: string[] = [];
      Object.assign(window, { __hubContractChat: chat });
      for (const type of ['keydown', 'keyup'] as const) {
        field.addEventListener(type, event => { chat.push(`${type}:${event.code}${event.metaKey ? ':meta' : ''}${event.repeat ? ':repeat' : ''}`); });
      }
      field.value = 'hello there';
      field.focus();
      (window.Module as { oskActiveInput?: Element | null }).oskActiveInput = field;
    });
    const chat = () => page.evaluate(() => [...(window as typeof window & { __hubContractChat: string[] }).__hubContractChat]);
    await chord(fixture, 'Backspace', ['meta']);
    await expect.poll(chat).toEqual(['keydown:Backspace:meta', 'keyup:Backspace:meta']);
    await expect(hub).toBeHidden();
    // (b) Home › Commands, then Command-Backspace held with five auto-repeats.
    await page.evaluate(() => document.getElementById('canvas')?.focus());
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await searchOf(page).fill('commands');
    await expect(hub.locator('.hub-row[aria-selected="true"]')).toHaveAttribute('data-id', 'commands');
    await page.keyboard.press('Enter');
    await expect(caption).toHaveText('Commands');
    await clearCanvasKeys(page);
    await sendKey(fixture, 'keyDown', 'Backspace', ['meta']);
    await expect(caption).toHaveText('Home');
    for (let repeat = 0; repeat < 5; repeat++) await sendKey(fixture, 'keyDown', 'Backspace', ['meta', 'isautorepeat']);
    await sendKey(fixture, 'keyUp', 'Backspace', ['meta']);
    await page.waitForTimeout(200);
    await expect(hub).toBeVisible();
    await expect(caption).toHaveText('Home');
    await expect(searchOf(page)).toHaveValue('commands');
    await expect(searchOf(page)).toBeFocused();
    expect(await canvasKeys(page)).toEqual([]);
    // (c) After the Hub closes, a fresh W and a fresh Backspace belong to the game again.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(hub).toBeHidden();
    await expect.poll(() => isDomActiveElement(page.locator('#canvas'))).toBe(true);
    await clearCanvasKeys(page);
    await page.keyboard.press('w');
    await page.keyboard.press('Backspace');
    expect(await canvasKeys(page)).toEqual(['keydown:KeyW', 'keyup:KeyW', 'keydown:Backspace', 'keyup:Backspace']);
  } finally { await closeOffline(fixture); }
});

// CALC-33 (HUB-003, HUB-048): a held Backspace in search only deletes text, well past an empty query.
test('a held Backspace on a calculator query empties it and never reaches the game', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await searchOf(page).fill('10 ectos in p');
    await clearCanvasKeys(page);
    // About three seconds of auto-repeat: 13 characters, then some 80 repeats on an empty query.
    await sendKey(fixture, 'keyDown', 'Backspace');
    for (let repeat = 0; repeat < 90; repeat++) await sendKey(fixture, 'keyDown', 'Backspace', ['isautorepeat']);
    await sendKey(fixture, 'keyUp', 'Backspace');
    await expect(searchOf(page)).toHaveValue('');
    await page.waitForTimeout(200);
    await expect(hub).toBeVisible();
    await expect(hub.locator('.hub-caption')).toHaveText('Home');
    await expect(searchOf(page)).toBeFocused();
    expect(await canvasKeys(page)).toEqual([]);
  } finally { await closeOffline(fixture); }
});

// HUB-003: Escape that a view answers itself (Travel clearing its query) is never claimed
// by the surface controller, so its repeats and release rest on the owned press alone.
test('a held Escape that Travel answers, then the one that closes the Hub, never reach the game', async () => {
  const fixture = await launch({ travelPalette: true });
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    await installReadyTravel(page);
    await page.evaluate(() => document.getElementById('canvas')?.focus());
    await chord(fixture, 'T', ['meta']);
    await expect(hub.locator('.hub-caption')).toHaveText('Travel');
    const travel = page.getByRole('combobox', { name: 'Destination, phrase, or friend' });
    await expect.poll(() => isDomActiveElement(travel)).toBe(true);
    await page.keyboard.type('kam');
    await expect(travel).toHaveValue('kam');
    await clearCanvasKeys(page);
    // The first held Escape clears Travel's query and takes one step only.
    await hold(fixture, 'Escape', () => expect(travel).toHaveValue(''));
    await page.waitForTimeout(200);
    await expect(hub).toBeVisible();
    await expect(hub.locator('.hub-caption')).toHaveText('Travel');
    expect(await canvasKeys(page)).toEqual([]);
    // The next closes the Hub (Travel opened directly, D-4); the game has focus before its repeats and release.
    await hold(fixture, 'Escape', async () => {
      await expect(hub).toBeHidden();
      await expect.poll(() => isDomActiveElement(page.locator('#canvas'))).toBe(true);
    });
    await page.waitForTimeout(200);
    expect(await canvasKeys(page)).toEqual([]);
    expect(await trips(page)).toEqual([]);
    // A held direct shortcut does not toggle or reset Travel, and its release stays owned.
    await sendKey(fixture, 'keyDown', 'T', ['meta']);
    await expect(hub.locator('.hub-caption')).toHaveText('Travel');
    for (let repeat = 0; repeat < 3; repeat++) await sendKey(fixture, 'keyDown', 'T', ['meta', 'isautorepeat']);
    await sendKey(fixture, 'keyDown', '1');
    await expect(page.locator('#travel-search-input')).toHaveAttribute('aria-activedescendant', 'travel-favorite-0');
    // The digit selects only; travelling with another press must not hand the held digit to the canvas.
    expect(await trips(page)).toEqual([]);
    await page.getByRole('button', { name: 'Close Hub', exact: true }).click();
    await expect(hub).toBeHidden(); await expect.poll(() => isDomActiveElement(page.locator('#canvas'))).toBe(true);
    for (let repeat = 0; repeat < 3; repeat++) {
      await sendKey(fixture, 'keyDown', '1', ['isautorepeat']);
      await sendKey(fixture, 'keyDown', 'T', ['meta', 'isautorepeat']);
    }
    await sendKey(fixture, 'keyUp', '1'); await sendKey(fixture, 'keyUp', 'T', ['meta']);
    expect(await canvasKeys(page)).toEqual([]);
    // The same held digit on Travel entered from Home remains selection, with no history pop or text.
    await chord(fixture, 'R', ['meta']); await searchOf(page).fill('travel'); await chord(fixture, 'Enter');
    await hold(fixture, '1', async () => { await expect(hub.locator('.hub-caption')).toHaveText('Travel'); });
    await expect(page.locator('#travel-search-input')).toHaveValue('');
    await expect(page.locator('#travel-search-input')).toHaveAttribute('aria-activedescendant', 'travel-favorite-0');
    await page.getByRole('button', { name: 'Close Hub', exact: true }).click();
    expect(await trips(page)).toEqual([]); expect(await canvasKeys(page)).toEqual([]);
    await page.keyboard.press('w');
    expect(await canvasKeys(page)).toEqual(['keydown:KeyW', 'keyup:KeyW']);
  } finally { await closeOffline(fixture); }
});

// KEY-33, TRV-10 (HUB-003): Enter held through a trip, with native auto-repeat.
// The trip closes the Hub while Enter is down; its repeats and release then
// land on the game canvas and belong to the press the Hub owned.
test('a held Enter that travels runs one trip and never reaches the game, while a chat Enter keeps its release', async () => {
  const fixture = await launch({ travelPalette: true });
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    const canvas = page.locator('#canvas');
    await installReadyTravel(page);
    const closedOnCanvas = async () => {
      await expect(hub).toBeHidden();
      await expect.poll(() => isDomActiveElement(canvas)).toBe(true);
    };
    // (a) Command-R, `travel kam`, hold Enter.
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await searchOf(page).fill('travel kam');
    await expect(hub.locator('.hub-primary')).toContainText('Travel to Kamadan');
    await clearCanvasKeys(page);
    await hold(fixture, 'Enter', closedOnCanvas);
    await page.waitForTimeout(300);
    expect(await trips(page)).toEqual([449]);
    expect(await canvasKeys(page)).toEqual([]);
    // (b) Command-T, favourite 1 selects, hold Enter.
    await chord(fixture, 'T', ['meta']);
    await expect(hub.locator('.hub-caption')).toHaveText('Travel');
    await chord(fixture, '1');
    expect(await trips(page)).toEqual([449]);
    await hold(fixture, 'Enter', closedOnCanvas);
    await page.waitForTimeout(300);
    expect(await trips(page)).toEqual([449, 81]);
    expect(await canvasKeys(page)).toEqual([]);
    // A fresh key after the release belongs to the game.
    await page.keyboard.press('w');
    expect(await canvasKeys(page)).toEqual(['keydown:KeyW', 'keyup:KeyW']);
    // A press that began in the game's chat proxy is the game's own: its release is delivered.
    await page.evaluate(() => {
      const field = document.getElementById('osk-input-text');
      if (!(field instanceof HTMLInputElement)) throw new Error('#osk-input-text is missing');
      const chat: string[] = [];
      Object.assign(window, { __hubContractChat: chat });
      for (const type of ['keydown', 'keyup'] as const) {
        field.addEventListener(type, event => { chat.push(`${type}:${event.code}${event.repeat ? ':repeat' : ''}`); });
      }
      field.focus();
      (window.Module as { oskActiveInput?: Element | null }).oskActiveInput = field;
    });
    await hold(fixture, 'Enter', async () => {});
    await expect.poll(() => page.evaluate(() => (window as typeof window & { __hubContractChat: string[] }).__hubContractChat))
      .toContain('keyup:Enter');
    expect(await trips(page)).toEqual([449, 81]);
  } finally { await closeOffline(fixture); }
});

// KEY-33 (d), TRV-22 (HUB-003): at character selection input.ts buffers the
// first fresh canvas Enter and sends it again ~180 ms later. A held Enter the
// Hub owned must reach the canvas neither as a repeat nor as that synthetic
// Enter; a fresh physical Enter is still buffered exactly once.
test('a held Enter at character selection never becomes a fresh Enter', async () => {
  const fixture = await launch({ characterSwitchEnabled: true, xunlaiStorage: true });
  try {
    const { page } = fixture;
    const hub = hubOf(page);
    const canvas = page.locator('#canvas');
    await page.evaluate(() => {
      const characters = ['Fixture Monk', 'Toefte'].map((name, index) => ({
        name, characterKey: (index + 1).toString(16).padStart(16, '0'), primaryProfession: 3, secondaryProfession: 0,
        characterType: 'roleplaying' as const, campaign: 1, level: 20, mapId: 55,
      }));
      const requests: string[] = [];
      const listeners = new Set<() => void>();
      let switching = false;
      Object.assign(window, { __hubContractSwitches: requests });
      window.gwCharacterSwitchHost?.attach({
        characters: { status: 'ready', sequence: 1, selectedIndex: 0, characters },
        get action() { return switching ? ({ status: 'switching', stage: 'logout' } as const) : ({ status: 'idle' } as const); },
        context: 'outpost',
        request(characterKey) {
          requests.push(characterKey);
          switching = true;
          for (const listener of listeners) listener();
        },
        confirm() {}, cancelConfirmation() {}, reset() {},
        diagnostics: () => ({ version: 1, stage: 'unavailable', lastCode: 'play-path-unproved' }),
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      });
    });
    const switches = () => page.evaluate(() => [...(window as typeof window & { __hubContractSwitches: string[] }).__hubContractSwitches]);
    // The account token request is production's signal that character selection is next (8 s window).
    const expectCharacterSelection = () => page.evaluate(() => { new XMLHttpRequest().open('POST', '/webgate/my_account/token.xml'); });
    const closedOnCanvas = async () => {
      await expect(hub).toBeHidden();
      await expect.poll(() => isDomActiveElement(canvas)).toBe(true);
    };
    const enterReached = async () => (await canvasKeys(page)).filter(key => key.includes(':Enter'));

    // Enter on the current card is a no-op, even inside the character-selection window.
    await expectCharacterSelection(); await chord(fixture, 'E', ['meta']);
    await expect(page.locator('#character-switch-list button[aria-current=true]')).toBeFocused();
    await clearCanvasKeys(page);
    for (let press = 0; press < 4; press++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(hub).toBeVisible(); expect(await switches()).toEqual([]); expect(await canvasKeys(page)).toEqual([]);
    await hold(fixture, 'Escape', closedOnCanvas);
    expect(await canvasKeys(page)).toEqual([]);
    // Digit1 held on the current card is selection, not Play; closing must own its later repeats.
    await expectCharacterSelection(); await chord(fixture, 'E', ['meta']);
    await expect(hub).toBeVisible(); await clearCanvasKeys(page);
    await sendKey(fixture, 'keyDown', '1');
    await page.getByRole('button', { name: 'Close Hub', exact: true }).click();
    await closedOnCanvas();
    for (let repeat = 0; repeat < 3; repeat++) await sendKey(fixture, 'keyDown', '1', ['isautorepeat']);
    await sendKey(fixture, 'keyUp', '1');
    expect(await canvasKeys(page)).toEqual([]); expect(await switches()).toEqual([]);
    // Command-E, move to the other card, hold Enter: the switch closes the Hub while Enter is down.
    // A card is a button, which Enter activates through the keypress of a key-down that
    // carries text. sendInputEvent's key-down carries none, so this press and its
    // auto-repeats go through Chromium's DevTools input instead.
    await expectCharacterSelection();
    await chord(fixture, 'E', ['meta']);
    await expect(hub).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await clearCanvasKeys(page);
    await page.keyboard.down('Enter');
    await closedOnCanvas();
    for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    // Longer than the buffered Enter's delay.
    await page.waitForTimeout(420);
    expect(await switches()).toEqual(['0000000000000002']);
    expect(await enterReached()).toEqual([]);

    // `storage` on Home, hold Enter.
    await chord(fixture, 'R', ['meta']);
    await expect(hub).toBeVisible();
    await searchOf(page).fill('storage');
    await expect(hub.locator('.hub-primary')).toContainText('Xunlai Storage');
    await expectCharacterSelection();
    await clearCanvasKeys(page);
    await hold(fixture, 'Enter', () => expect(hub).toBeHidden());
    await page.waitForTimeout(420);
    expect(await enterReached()).toEqual([]);

    // A fresh physical Enter on the canvas inside the window is still buffered, once.
    await page.evaluate(() => document.getElementById('canvas')?.focus());
    await page.keyboard.press('Enter');
    await expect.poll(enterReached).toEqual(['keydown:Enter:synthetic', 'keyup:Enter:synthetic']);
    await page.waitForTimeout(420);
    expect(await enterReached()).toEqual(['keydown:Enter:synthetic', 'keyup:Enter:synthetic']);
    await clearCanvasKeys(page);
    await expectCharacterSelection();
    await chord(fixture, 'Enter');
    await expect.poll(enterReached).toEqual(['keydown:Enter:synthetic', 'keyup:Enter:synthetic']);
  } finally { await closeOffline(fixture); }
});

// HUB-037: native claiming keeps a disabled tool's chord out of game input.
test('a disabled tool shortcut never hands its letter to the game', async () => {
  const fixture = await launch({ xunlaiStorage: false });
  try {
    await chord(fixture, 'S', ['meta']);
    expect(await canvasKeysFor(fixture.page, 'KeyS')).toEqual([]);
  } finally { await closeOffline(fixture); }
});

// D-12 (KEY-35): never claim Tab while the game canvas has focus, even with a popout open.
test('Trade focuses search on its shortcut, keeps slash inside its controls, and leaves game chat and Tab with the canvas', async () => {
  const fixture = await launch({ tradeChat: true });
  try {
    const { page } = fixture;
    const trade = page.locator('#toolbox-trade .trade-window');
    // Game input starts before the asynchronous Tools installation. Send the
    // one shortcut only after its owner has installed the Trade host/listener.
    await expect(page.locator('#toolbox-trade')).toBeAttached();
    await chord(fixture, 'K', ['meta']);
    await expect(trade).toBeVisible();
    const search = trade.getByRole('searchbox', { name: 'Search offers or character names' });
    await expect(search).toBeFocused();
    await clearCanvasKeys(page); await page.keyboard.type('ecto seller');
    await expect(search).toHaveValue('ecto seller'); expect(await canvasKeys(page)).toEqual([]);
    await search.fill('');
    await trade.getByRole('button', { name: /Saved 0/u }).focus();
    await expect(trade.getByRole('button', { name: /Saved 0/u })).toBeFocused();
    await clearCanvasKeys(page);
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    expect(await canvasKeysFor(page, 'Slash')).toEqual([]);
    await page.evaluate(() => document.getElementById('canvas')?.focus());
    await clearCanvasKeys(page);
    await page.keyboard.press('/');
    await page.keyboard.type('w1');
    expect(await canvasKeysFor(page, 'Slash')).toEqual(['keydown:Slash', 'keyup:Slash']);
    expect(await isDomActiveElement(page.locator('#canvas'))).toBe(true);
    await expect(search).toHaveValue('');
    await clearCanvasKeys(page);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    expect(await canvasKeys(page)).toEqual(['keydown:Tab', 'keyup:Tab', 'keydown:Space', 'keyup:Space']);
    expect(await isDomActiveElement(page.locator('#canvas'))).toBe(true);
    await expect(trade).toBeVisible();
    await chord(fixture, 'R', ['meta']);
    await searchOf(page).fill('build library');
    await expect(page.locator('.hub-row[data-id="builds"]')).toHaveAttribute('aria-disabled', 'false');
    await chord(fixture, 'B', ['meta']); await searchOf(page).fill('native draft');
    await expect(page.locator('.hub-caption')).toHaveText('Build Library');
    await chord(fixture, 'K', ['meta']);
    await expect(trade).toBeVisible(); await expect(search).toBeFocused(); await expect(hubOf(page)).toBeHidden();
    // The page Trade hid comes back on its own shortcut; the Hub shortcut always opens Home.
    await chord(fixture, 'B', ['meta']);
    await expect(page.locator('.hub-caption')).toHaveText('Build Library');
    await expect(searchOf(page)).toHaveValue('native draft'); await expect(searchOf(page)).toBeFocused();
    await chord(fixture, 'K', ['meta']);
    await expect(trade).toBeVisible(); await expect(search).toBeFocused(); await expect(hubOf(page)).toBeHidden();
    await chord(fixture, 'R', ['meta']);
    await expect(page.locator('.hub-caption')).toHaveText('Home');
    await expect(searchOf(page)).toHaveValue(''); await expect(searchOf(page)).toBeFocused();
    await page.getByRole('button', { name: 'Close Hub', exact: true }).click();
  } finally { await closeOffline(fixture); }
});

test('native nested Escapes pop template browsing and Build Library before closing Hub (HUB-005)', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    await chord(fixture, 'R', ['meta']); await searchOf(page).fill('build library');
    await expect(page.locator('.hub-row[data-id="builds"]')).toHaveAttribute('aria-disabled', 'false');
    await chord(fixture, 'Enter');
    await expect(page.locator('.hub-caption')).toHaveText('Build Library');
    await page.locator('.hub-row[data-id="game-templates"]').click();
    await expect(page.locator('.hub-caption')).toHaveText('Guild Wars templates');
    await clearCanvasKeys(page);
    await chord(fixture, 'Escape'); await chord(fixture, 'Escape');
    await expect(page.locator('.hub-caption')).toHaveText('Home');
    await expect(searchOf(page)).toHaveValue('build library');
    await chord(fixture, 'Escape'); await chord(fixture, 'Escape');
    await expect(hubOf(page)).toBeHidden(); expect(await canvasKeys(page)).toEqual([]);
  } finally { await closeOffline(fixture); }
});

test('a native held Enter sends one invite and owns its repeats and release (HUB-239)', async () => {
  const fixture = await launch({ whispersEnabled: true });
  try {
    const { page } = fixture;
    await page.evaluate(async () => {
      const peoplePath = './hub-people.js', invitePath = './party-invite.js';
      const { createHubPeople } = await import(peoplePath) as typeof import('../../app/renderer/hub-people.js');
      const { createPartyInvite } = await import(invitePath) as typeof import('../../app/renderer/party-invite.js');
      const sent: string[] = []; Object.assign(window, { acceptanceInvites: sent });
      const party = createPartyInvite({ region: () => ({ status: 'ready', sequence: 1, mapId: 55, instanceType: 0, playRegion: 'pve', travelContext: 'world', characterKey: null, guildHall: false, hasGuildHall: false, unlockedMapWords: null }),
        subscribeRegion: () => () => {}, session: { available: true, subscribe: listener => { listener({ id: 1 }); return () => {}; } },
        chatReady: () => true, invite: async name => { sent.push(name); }, travel: null });
      createHubPeople(window.gwHub!, { whispers: null, travel: null }, party).setEnabled(true);
    });
    await chord(fixture, 'R', ['meta']); await searchOf(page).fill('invite Zed Delta');
    await expect(page.locator('.hub-primary')).toContainText('Invite Zed Delta');
    await clearCanvasKeys(page);
    await hold(fixture, 'Enter', async () => { await expect(hubOf(page)).toBeHidden(); await expect.poll(() => isDomActiveElement(page.locator('#canvas'))).toBe(true); });
    expect(await page.evaluate(() => (window as typeof window & { acceptanceInvites: string[] }).acceptanceInvites)).toEqual(['Zed Delta']);
    expect(await canvasKeys(page)).toEqual([]);
  } finally { await closeOffline(fixture); }
});

test('a native held Enter applies one team and owns its repeats and release (HUB-239)', async () => {
  const fixture = await launch();
  try {
    const { page } = fixture;
    // The player already carries this empty Monk build, so the hard mode is the only change left.
    const build = { id: buildId('native-build'), name: 'Native build', professions: ['Mo', null] as const, skills: skillBarOf(() => null), attributes: {}, tags: [], notes: '',
      favourite: false, lastUsed: null, parent: null, origin: null };
    const library = { version: 3 as const, builds: [build], tags: [], teams: [{ id: teamId('native-team'), name: 'Native team', mode: 'hard' as const, tags: [], favourite: false, lastUsed: null, notes: '',
      slots: teamSlotsOf(index => ({ hero: null, build: index === 0 ? build.id : null, behaviour: null })) }] };
    await page.evaluate(async library => {
      const toolsPath = './tools/tools-app.js';
      const { mountToolsApp } = await import(toolsPath) as import('../../app/shared/tools-bundle-contracts.js').EmbeddedToolsBundle<HTMLElement>;
      const host = document.createElement('section'); host.id = 'native-team-host'; document.body.append(host);
      const modes: boolean[] = []; Object.assign(window, { acceptanceModes: modes });
      const observation = (hardMode: boolean) => ({ status: 'ready' as const, partyObserved: true, party: { status: 'ready' as const, rosterObserved: true, inOutpost: true, playRegion: 'pve' as const, hardMode,
        unlockObserved: true, unlocked: [], slots: [{ index: 0, occupied: true, hero: null, agentId: 1, level: 20, professions: [3, 0] as const, behaviour: null, skills: Array(8).fill(0), attributes: [], disabled: 0 }] } });
      const unexpected = () => { throw new Error('The mode-only team must not send another game command'); };
      const nativeApi = window.gwNative;
      if (!('buildLibrary' in nativeApi)) throw new Error('Tools native API is missing');
      const app = mountToolsApp(host, { nativeApi,
        library: { file: { load: async () => ({ library, recovered: false }), save: async value => ({ status: 'saved', library: value }), list: async () => [] }, show: () => {}, findElite: () => 'unavailable' },
        hub: window.gwHub!, initiallyVisible: false, publishTemplate: null, templateFiles: null, publishUnavailable: null, applyUnavailable: null, observationUnavailable: null, development: false,
        commands: () => ({ cancelPending() {}, setHardMode(enabled: boolean) { modes.push(enabled); app.update(observation(enabled)); },
          setPlayerSecondary: unexpected, setPlayerSkills: unexpected, setPlayerAttributes: unexpected, addHero: unexpected, kickHero: unexpected,
          setHeroBehaviour: unexpected, setHeroSecondary: unexpected, setHeroSkills: unexpected, setHeroAttributes: unexpected }) });
      app.update(observation(false));
    }, library);
    await expect(page.locator('#native-team-host')).toHaveAttribute('data-ready', 'true');
    await chord(fixture, 'R', ['meta']); await searchOf(page).fill('team native team');
    await expect(page.locator('.hub-primary')).toContainText('Apply team Native team');
    await clearCanvasKeys(page);
    await hold(fixture, 'Enter', async () => { await expect(hubOf(page)).toBeHidden(); await expect.poll(() => isDomActiveElement(page.locator('#canvas'))).toBe(true); });
    expect(await page.evaluate(() => (window as typeof window & { acceptanceModes: boolean[] }).acceptanceModes)).toEqual([true]);
    expect(await canvasKeys(page)).toEqual([]);
  } finally { await closeOffline(fixture); }
});
