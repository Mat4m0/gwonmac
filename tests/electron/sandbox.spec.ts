import { expect, test, type ElectronApplication } from "@playwright/test";
import { closeOffline, launchOffline } from "./fixtures.mjs";

/** Main passes the host's macOS Double-click speed through; null when never set. */
const hostDoubleClickMs = (app: ElectronApplication) =>
  app.evaluate(({ systemPreferences }) => {
    const seconds = systemPreferences.getUserDefault(
      "com.apple.mouse.doubleClickThreshold",
      "double",
    );
    return Number.isFinite(seconds) && seconds > 0
      ? Math.round(seconds * 1000)
      : null;
  });

test.describe("sandbox boundary", { tag: "@journey" }, () => {
  test("exposes only the frozen application capabilities", async () => {
    const fixture = await launchOffline("gw-sandbox-e2e-");
    try {
      const boundary = await fixture.page.evaluate(() => ({
        protocol: globalThis.location.protocol,
        search: globalThis.location.search,
        init: { ...window.gwNative.init },
        enhancementSelectionFrozen: Object.isFrozen(
          window.gwNative.init.enhancementSelection,
        ),
        enhancementPresent: globalThis.document.getElementById("enhancement") !== null,
        keys: Object.keys(window.gwNative).sort(),
        nativeFrozen: Object.isFrozen(window.gwNative),
        namespacesFrozen: Object.values(window.gwNative).every(Object.isFrozen),
        diagnosticsKeys: Object.keys(window.gwNative.diagnostics).sort(),
        requireType: typeof window.require,
        processType: typeof window.process,
      }));
      expect(boundary).toEqual({
        protocol: "gw:",
        // Launch configuration is not in the URL any more; renderer-trust
        // accepts no query string at all.
        search: "",
        // The game cursor ships on, so a default launch asks for it here.
        init: {
          development: true,
          enhancementProgram: "none",
          enhancementSelection: {
            nativeCursor: true,
            tools: false,
          },
          diagnosticProfile: "standard",
          templateFsTrace: false,
          texturePackGeneration: null,
          doubleClickMs: await hostDoubleClickMs(fixture.app),
        },
        enhancementSelectionFrozen: true,
        enhancementPresent: false,
        // The whole exposed surface, as a human-reviewed list: adding a
        // capability must be a deliberate edit here. What each one *does* is
        // executed against the built preload in
        // tests/release/preload-behaviour.test.ts, whose coverage gate fails
        // if a member is added there without a call — the two files change
        // together.
        keys: [
          "accounts",
          "app",
          "client",
          "clipboard",
          "commands",
          "credentials",
          "diagnostics",
          "dns",
          "features",
          "hubSettings",
          "init",
          "inputTrace",
          "profileTemplates",
          "settings",
          "snapshot",
          "sockets",
          "steam",
          "templates",
          "wasmBridgeMarkers",
        ],
        nativeFrozen: true,
        namespacesFrozen: true,
        diagnosticsKeys: [
          "clockSync",
          "current",
          "recordClockOffset",
          "recordGraphics",
          "recordRendererFrames",
          "recordRendererMetrics",
          "recordRendererMilestone",
          "submitVisualCapture",
        ],
        requireType: "undefined",
        processType: "undefined",
      });
      expect(
        await fixture.app.evaluate(({ app }) =>
          app.commandLine.hasSwitch("use-mock-keychain"),
        ),
      ).toBe(false);
      const snapshotResponse = await fixture.page.evaluate(async () => {
        const response = await window.fetch("Gw.snapshot", {
          headers: { Range: "bytes=0-0" },
        });
        return {
          status: response.status,
          cacheControl: response.headers.get("cache-control"),
        };
      });
      expect(snapshotResponse).toEqual({
        status: 503,
        cacheControl: "no-store",
      });
      const companionResponse = await fixture.page.evaluate(async () => {
        const response = await window.fetch("companion-kernel.wasm");
        return {
          status: response.status,
          cacheControl: response.headers.get("cache-control"),
        };
      });
      expect(companionResponse).toEqual({
        status: 200,
        cacheControl: "no-store",
      });

      await fixture.page.evaluate(() => {
        globalThis.location.assign("gw://app/account/login");
      });
      await fixture.page.waitForTimeout(100);
      expect(new URL(fixture.page.url()).pathname).toBe("/");

      const oversizedSocketError = await fixture.page.evaluate(async () => {
        try {
          await window.gwNative.sockets.send(
            1,
            new Uint8Array(4 * 1024 * 1024 + 1),
          );
          return null;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      expect(oversizedSocketError).toContain("invalid socket payload");
    } finally {
      await closeOffline(fixture);
    }
  });

  // This used to be fourteen regular expressions over app/main/window.ts,
  // the game-window IPC module and app/main/protocol.ts in the release suite — a test that
  // proved those files contained certain characters. Eleven of them are asked
  // of the running application here instead: the preferences Chromium actually
  // applied, the guard actually attached, the policy actually served, and a
  // permission actually refused.
  //
  // The three that are not here have no honest form at this boundary and are
  // named in tests/policy/source-main-process-security-guards.test.ts.
  test("the security posture holds on the real window, not only in the source", async () => {
    const fixture = await launchOffline("gw-security-posture-e2e-");
    try {
      const applied = await fixture.app.evaluate(({ BrowserWindow }) => {
        const [win] = BrowserWindow.getAllWindows();
        if (!win) throw new Error("the application window is gone");
        // Electron 43 implements `webContents.getLastWebPreferences()` — it is
        // how the preferences Chromium actually applied are read back — but
        // omits it from its own declarations.
        const contents = win.webContents as typeof win.webContents & {
          getLastWebPreferences(): Electron.WebPreferences | null;
        };
        const preferences = contents.getLastWebPreferences();
        if (!preferences) throw new Error("the window reported no preferences");
        return {
          nodeIntegration: preferences.nodeIntegration,
          contextIsolation: preferences.contextIsolation,
          sandbox: preferences.sandbox,
          webSecurity: preferences.webSecurity,
          webviewTag: preferences.webviewTag,
          allowRunningInsecureContent: preferences.allowRunningInsecureContent,
          experimentalFeatures: preferences.experimentalFeatures,
          // Defence in depth behind `webviewTag: false`: even a build that
          // turned the tag back on would not get a guest attached.
          webviewGuards: win.webContents.listenerCount("will-attach-webview"),
        };
      });
      expect(applied).toEqual({
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        allowRunningInsecureContent: false,
        experimentalFeatures: false,
        webviewGuards: 1,
      });

      // The policy the renderer is actually served, read out of the response
      // its own protocol handler produced.
      const csp = await fixture.page.evaluate(async () => {
        const response = await window.fetch(globalThis.location.href);
        return response.headers.get("content-security-policy");
      });
      for (const directive of [
        "frame-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'none'",
        "object-src 'none'",
        "base-uri 'none'",
      ]) {
        expect(csp).toContain(directive);
      }

      // The permission handler answers `false` to everything that is not
      // pointer lock for this window's own canonical document. The granting
      // half is executed against a real lock in tests/electron/input.spec.ts,
      // *allows pointer lock only for the owned game canvas*; what a launcher
      // page can show is the refusal.
      const notifications = await fixture.page.evaluate(() =>
        window.Notification.requestPermission(),
      );
      expect(notifications).toBe("denied");
    } finally {
      await closeOffline(fixture);
    }
  });

  test("automation alone does not select a developer Enhancement program", async () => {
    const fixture = await launchOffline("gw-enhancement-developer-e2e-", {
      GW_ENHANCEMENT_AUTOMATION: "1",
    });
    try {
      expect(new URL(fixture.page.url()).search).toBe("");
      expect(
        await fixture.page.evaluate(() => ({ ...window.gwNative.init })),
      ).toEqual({
        development: true,
        enhancementProgram: "none",
        enhancementSelection: {
          nativeCursor: true,
          tools: false,
        },
        diagnosticProfile: "standard",
        templateFsTrace: false,
        texturePackGeneration: null,
        doubleClickMs: await hostDoubleClickMs(fixture.app),
      });
      await expect(fixture.page.locator("#enhancement")).toHaveCount(0);
    } finally {
      await closeOffline(fixture);
    }
  });

  test("an enhancement program is ignored without the live-smoke posture", async () => {
    const fixture = await launchOffline("gw-enhancement-stray-program-e2e-", {
      GW_ENHANCEMENT_PROGRAM: "xunlai-storage",
    });
    try {
      expect(await fixture.page.evaluate(() => window.gwNative.init.enhancementProgram))
        .toBe("none");
      await expect(fixture.page.locator("#developer-program-banner")).toBeHidden();
      await expect(fixture.page).toHaveTitle("Guild Wars Reforged");
    } finally {
      await closeOffline(fixture);
    }
  });

  test("a live-test program is unmistakable while preserving player launch selection", async () => {
    const fixture = await launchOffline("gw-enhancement-live-program-e2e-", {
      GW_LIVE_SMOKE: "1",
      GW_ENHANCEMENT_PROGRAM: "xunlai-storage",
    });
    try {
      expect(await fixture.page.evaluate(() => ({ ...window.gwNative.init })))
        .toMatchObject({
          enhancementProgram: "xunlai-storage",
          // Program capability projection is independent of the player's
          // persisted launch selection; the profile test pins it to features-270.
          enhancementSelection: { nativeCursor: true, tools: false },
        });
      await expect(fixture.page.locator("#developer-program-banner")).toHaveCount(0);
      await expect(fixture.page).toHaveTitle(
        "[Live test: Xunlai Storage] Guild Wars Reforged",
      );
    } finally {
      await closeOffline(fixture);
    }
  });

  test("passes an explicit template filesystem trace request to the renderer", async () => {
    const fixture = await launchOffline("gw-template-fs-trace-e2e-", {
      GW_TEMPLATE_FS_TRACE: "1",
    });
    try {
      expect(new URL(fixture.page.url()).search).toBe("");
      expect(
        await fixture.page.evaluate(() => ({ ...window.gwNative.init })),
      ).toEqual({
        development: true,
        enhancementProgram: "none",
        enhancementSelection: {
          nativeCursor: true,
          tools: false,
        },
        diagnosticProfile: "standard",
        templateFsTrace: true,
        texturePackGeneration: null,
        doubleClickMs: await hostDoubleClickMs(fixture.app),
      });
      await expect(fixture.page.locator("#enhancement")).toHaveCount(0);
    } finally {
      await closeOffline(fixture);
    }
  });
});
