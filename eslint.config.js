import eslint from "@eslint/js";
import pluginVue from "eslint-plugin-vue";
import tseslint from "typescript-eslint";
import vueParser from "vue-eslint-parser";

// Each boundary is one regular expression, so every spelling that
// resolves across it is rejected rather than only the shortest one:
// `../paths.js`, `../../main/paths.js` and `../../../app/main/paths.js` all
// name the same file. `no-restricted-imports` sees static imports and
// `export ... from`; `no-restricted-syntax` covers every other way to name a
// module, and it keys on the specifier rather than on the call shape.

// Leaving app/main/core: anything that climbs out of it, unless the leading
// `../` run lands in app/shared — plus any spelling that names app/main from
// further away. Enumerating the shapes of an upward specifier (a bare file, two
// levels up) missed `../services/registry.js`, which leaves core just as surely;
// "climbs out and is not app/shared" is the property, and it is shorter.
// The exemption is `../../shared/` and deeper: from anywhere in app/main/core
// the real app/shared is at least two levels up, so a single-level `../shared/`
// is app/main/shared — upward, and rejected. Two is the minimum true depth, not
// the exact one: a pattern sees the specifier and not the importing file, so
// from a hypothetical app/main/core/sub/ the same `../../shared/` would name
// app/main/shared and pass. app/main/core has no subdirectory today; expressing
// the exact depth needs a second config block per level, which is more
// structure than the hole is worth until one exists.
// The five client lifecycle modules that left app/main/core for app/client keep the
// one spelling each that core may use to reach them, as it could while they were siblings.
const OUT_OF_CORE = String.raw`^(?!(?:\.\./){2,}shared/)(?!\.\./\.\./client/(?:chunk-store|patch-client|published-client|client-compatibility|derived-wasm)\.js$)\.\./|(?:^|/)(?:\.\.|app)/main/`;
// Leaving app/client/certification: the same property as OUT_OF_CORE with one
// more exemption, because the chain reads the WASM codec that stayed behind in
// app/main/core. Both exemptions name one spelling — `../../main/core/` and
// `../../shared/` — and every other spelling of the same targets is rejected,
// exactly as OUT_OF_CORE already rejects `../../../app/shared/`. One spelling
// per allowed target is what keeps the boundary a single regular expression.
// The client lifecycle modules that used to sit in core are reached as `../<name>.js`.
const OUT_OF_CERTIFICATION = String.raw`^(?!(?:\.\./){2,}shared/)(?!\.\./\.\./main/core/)(?!\.\./(?:chunk-store|patch-client|published-client|client-compatibility|derived-wasm)\.js$)\.\./|^(?!\.\./\.\./main/core/).*(?:^|/)(?:\.\.|app)/main/`;
// The two Electron callers, named as siblings. They are exempt from the
// Electron ban because they are the outside of the chain; importing one from
// the inside would put Electron back on the utilityProcess graph, and the
// upward ban above cannot see a sibling.
const CERTIFICATION_ELECTRON_CALLERS = String.raw`(?:^|/)(?:enhancement-policy|local-client-verifier-host)(?:\.js)?$`;
// app/client was part of app/main before the move, so it stays out of the renderer's reach.
const INTO_MAIN = String.raw`(?:^|/)(?:\.\.|app)/(?:main|client)/`;
// The mirror of INTO_MAIN for app/client: the renderer, the Vue UIs, the
// preloads, and a feature's renderer half (its renderer/ folder, companion.ts,
// and the parts registries, the files the feature block below lints).
// `shared/ui/` does not match: only `../ui/` or `app/ui/` names app/ui.
const INTO_PRESENTATION = String.raw`(?:^|/)(?:\.\.|app)/(?:renderer|ui|preload)/|(?:^|/)features/(?:[^/]+/renderer/|[^/]+/companion(?:\.js)?$|(?:companion|window)-parts(?:\.js)?$)`;
// Entering a feature from the shared renderer. Inside a feature folder only
// three things are reachable: the manifest (feature.ts), the one game-host
// entry (renderer/host.ts), and shared/, the contracts the feature's two
// processes both read. Everything else is the feature's own: companion.ts
// (reached through app/features/companion-parts.ts), the other renderer
// modules, and the main-process half (main.ts, main/). An allowlist, so a new
// kind of file is private until this line names it; a `..` after shared/ is
// rejected so the exemption cannot be spelled as an escape. The files beside
// the feature folders (define.ts, companion-parts.ts) do not match.
const INTO_FEATURE_INTERNALS = String.raw`(?:^|/)features/[^/]+/(?!(?:feature|renderer/host)(?:\.js)?$|shared/(?!.*\.\.))`;
// Leaving website: any escape into the host application's app/ other than
// app/shared. Naming main/renderer/preload alone let app/tools-cli/** through while
// the message claimed only app/shared was reachable. The first alternative is
// anchored to a `../` run so a package whose own path contains `/src/` is not
// caught; the second keeps the original spellings rejected.
const INTO_APP = String.raw`^(?:\.\./)+app/(?!shared/|ui/)|(?:^|/)(?:\.\.|app)/(?:main|client|renderer|preload|tools-cli|features)/`;
// Leaving the Tools UI bundle: the same, except that a Feature's views (its ui/ folder) build
// into this bundle, so app/ui/tools may import them. A `..` after ui/ is rejected so the
// exemption cannot be spelled as an escape.
const INTO_APP_FROM_TOOLS_UI = String.raw`^(?:\.\./)+app/(?!shared/|ui/|features/[^/]+/ui/(?!.*\.\.))|(?:^|/)(?:\.\.|app)/(?:main|client|renderer|preload|tools-cli)/|(?:^|/)(?:\.\.|app)/features/(?![^/]+/ui/(?!.*\.\.))`;
// Leaving a Feature's views (app/features/*/ui/): they build into the Tools bundle, so they
// never reach the main process, the client, the preload, the maintainer commands or Node.js.
const OUT_OF_FEATURE_UI = String.raw`(?:^|/)(?:\.\.|app)/(?:main|client|preload|tools-cli)/|^node:|^electron(?:/|$)|^(?:fs|path|os|child_process|crypto|url|worker_threads)(?:/|$)`;
const ELECTRON = String.raw`^electron(/|$)`;

/**
 * esquery reads `/.../` inside an attribute value, so its slashes need escaping.
 * @param {string} pattern
 */
const selectorRegex = (pattern) => `/${pattern.replaceAll("/", "\\/")}/`;

// Every non-static way to name a module, keyed on the specifier rather than on
// the shape of the expression around it. Keying on the callee caught
// `require("electron")` and `createRequire(url)("electron")` but not
// `const load = createRequire(url); load("electron")`, and keying on
// `source.value` missed the template-literal spelling of `import()` entirely —
// one quote character defeated the boundary. An argument value cannot be
// renamed. Applied to every boundary, so the four are provably symmetric.
/**
 * @param {string} pattern
 * @param {string} message
 */
const crossings = (pattern, message) => {
  const regex = selectorRegex(pattern);
  return [
    `ImportExpression[source.value=${regex}]`,
    `ImportExpression[source.type="TemplateLiteral"][source.quasis.0.value.raw=${regex}]`,
    `CallExpression[arguments.0.value=${regex}]`,
    `CallExpression[arguments.0.type="TemplateLiteral"][arguments.0.quasis.0.value.raw=${regex}]`,
  ].map((selector) => ({ selector, message }));
};

const NO_ELECTRON =
  "app/main/core/** must stay Electron-free. Keep Electron behind app/main/*.ts.";
const NO_ELECTRON_IN_CERTIFICATION =
  "app/client/certification/** must stay Electron-free apart from enhancement-policy.ts and local-client-verifier-host.ts. The proof runs in a utilityProcess, which has no Electron module.";
const NO_UPWARD_FROM_CERTIFICATION =
  "app/client/certification/** must not import upward out of app/client/certification, other than `../../main/core/`, the former core modules beside it and `../../shared/`. Invert the dependency.";
const NO_CERTIFICATION_ELECTRON_CALLERS =
  "app/client/certification/** must not import enhancement-policy.ts or local-client-verifier-host.ts; they are the chain's Electron callers, and the utilityProcess graph must not reach them.";
const NO_UPWARD =
  "app/main/core/** must not import upward out of app/main/core. Invert the dependency.";
const NO_PRESENTATION_FROM_CLIENT =
  "app/client/** must not import from app/renderer/**, app/ui/**, app/preload/** or a feature's renderer half. Share the contract through app/shared/**.";
const NO_MAIN_FROM_RENDERER =
  "app/renderer/** must not import from app/main/** or app/client/**. Cross the boundary through the preload bridge or app/shared/**.";
const APP_SHARED_ONLY = "website/** may only reach into app/shared/**.";
const TOOLS_UI_REACH = "app/ui/tools/** may only reach into app/shared/** and a Feature's views (app/features/<id>/ui/).";
const TOOLS_UI_NO_BROWSER_STORAGE =
  "Tools UI code keeps player data in settings or a Feature's own store, not in localStorage (docs/feature-contract.md).";
const NO_NODE_FROM_FEATURE_UI =
  "app/features/*/ui/** builds into the Tools bundle: no app/main, app/client, app/preload, app/tools-cli, Electron or Node.js.";
const NO_FEATURE_INTERNALS =
  "app/renderer/** reaches a feature only through app/features/companion-parts.ts, its manifest (feature.ts), its renderer/host.ts, or its shared/ folder. Move the code into the feature, or export it from its host.";

// Any `goto` whose URL spells `?hub`, in a literal or a template, however the call wraps it.
const HUB_GOTO = {
  selector: String.raw`CallExpression[callee.property.name="goto"] :matches(Literal[value=/\?hub/], TemplateElement[value.raw=/\?hub/])`,
  message: "Open the Hub fixture with openHub(page, query) from tests/hub-page.ts. page.goto returns before the Hub can take input.",
};
const HUB_RELOAD = {
  selector: `CallExpression[callee.property.name="reload"]`,
  message: "Reload the Hub fixture with reloadHub(page) from tests/hub-page.ts. page.reload returns before the Hub can take input.",
};

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: [
      "build/**",
      "out/**",
      "node_modules/**",
      "**/node_modules/**",
      ".claude/**",
      ".pnpm-store/**",
      "**/dist/**",
      "dist-release/**",
      ".vite/**",
      "**/.nuxt/**",
      "**/.output/**",
      "playwright-report/**",
      "test-results/**",
      "tools/**",
      "*.py",
    ],
  },
  {
    // Architectural boundaries that already hold are pinned so they keep
    // holding. app/main/core/** has no Electron dependency and no upward
    // imports into app/main/*.ts.
    files: ["app/main/core/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { regex: ELECTRON, message: NO_ELECTRON },
            { regex: OUT_OF_CORE, message: NO_UPWARD },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...crossings(ELECTRON, NO_ELECTRON),
        ...crossings(OUT_OF_CORE, NO_UPWARD),
      ],
    },
  },
  {
    // The client lifecycle runs in the main process and never reaches into
    // presentation code. It sits before the certification block on purpose:
    // that block replaces both rules for its own files, and its upward ban
    // already rejects every one of these targets. Its two Electron callers,
    // which it ignores, keep this rule.
    files: ["app/client/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: INTO_PRESENTATION, message: NO_PRESENTATION_FROM_CLIENT }] },
      ],
      "no-restricted-syntax": ["error", ...crossings(INTO_PRESENTATION, NO_PRESENTATION_FROM_CLIENT)],
    },
  },
  {
    // The certification chain moved out of app/main/core/**, where being
    // Electron-free was a property of the directory. The verifier is forked
    // with `utilityProcess`, which runs plain Node and resolves no `electron`
    // module, so the whole graph its entry point reaches has to stay free of
    // one — and that graph is every file here but the two named below, which
    // are the Electron callers the chain is driven from.
    //
    // Banning the `electron` specifier alone would only ban the shortest route:
    // app/main/*.ts is full of Electron, so the upward ban core enforced by
    // being a directory has to be spelled out here, and the two exempt siblings
    // have to be unreachable from the inside. Those three together are what
    // makes "Electron-free" a property of the graph rather than of one line.
    files: ["app/client/certification/**/*.ts"],
    ignores: [
      "app/client/certification/enhancement-policy.ts",
      "app/client/certification/local-client-verifier-host.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { regex: ELECTRON, message: NO_ELECTRON_IN_CERTIFICATION },
            { regex: OUT_OF_CERTIFICATION, message: NO_UPWARD_FROM_CERTIFICATION },
            {
              regex: CERTIFICATION_ELECTRON_CALLERS,
              message: NO_CERTIFICATION_ELECTRON_CALLERS,
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...crossings(ELECTRON, NO_ELECTRON_IN_CERTIFICATION),
        ...crossings(OUT_OF_CERTIFICATION, NO_UPWARD_FROM_CERTIFICATION),
        ...crossings(
          CERTIFICATION_ELECTRON_CALLERS,
          NO_CERTIFICATION_ELECTRON_CALLERS,
        ),
      ],
    },
  },
  {
    // A feature's renderer half never reaches into the main process.
    files: ["app/features/*/companion.ts", "app/features/companion-parts.ts", "app/features/window-parts.ts", "app/features/hub-page-parts.ts", "app/features/*/renderer/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: INTO_MAIN, message: NO_MAIN_FROM_RENDERER }] },
      ],
      "no-restricted-syntax": ["error", ...crossings(INTO_MAIN, NO_MAIN_FROM_RENDERER)],
    },
  },
  {
    // The renderer owns presentation and the game host; it never reaches
    // into the main process, and it never imports a feature's own files.
    // Every renderer source extension, not only .js:
    // app/renderer/gw-native.d.ts is a real tracked file.
    files: ["app/renderer/**/*.{js,mjs,cjs,ts}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { regex: INTO_MAIN, message: NO_MAIN_FROM_RENDERER },
            { regex: INTO_FEATURE_INTERNALS, message: NO_FEATURE_INTERNALS },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...crossings(INTO_MAIN, NO_MAIN_FROM_RENDERER),
        ...crossings(INTO_FEATURE_INTERNALS, NO_FEATURE_INTERNALS),
      ],
    },
  },
  // Use `flat/essential` only: the rules that catch errors. `flat/recommended`
  // adds 96 attribute-line-break opinions, and nothing else in this repository
  // enforces formatting, so adopting them would be churn rather than coverage.
  ...pluginVue.configs["flat/essential"],
  {
    // The .vue SFCs are most of the website (9 files against 4 .ts), so
    // leaving them unparsed left the website boundary below unenforced exactly
    // where the code is. vue-eslint-parser reads the SFC; its inner parser
    // reads `<script setup lang="ts">`.
    files: ["**/*.vue"],
    languageOptions: {
      parser: vueParser,
      parserOptions: { parser: tseslint.parser, ecmaVersion: "latest", sourceType: "module" },
    },
    rules: {
      // Nuxt auto-imports (`useSeoMeta`, `useHead`, …) have no import statement,
      // so ESLint sees every one as undefined. `pnpm test:website` runs
      // `nuxt typecheck`, which resolves them properly and is the real oracle —
      // this would be a second, worse one. Same reasoning typescript-eslint
      // gives for disabling no-undef on TypeScript sources.
      "no-undef": "off",
      // Pages and layouts are named by their route, which is a Nuxt convention.
      "vue/multi-word-component-names": "off",
    },
  },
  {
    // The website may read canonical contracts, never main-process code.
    files: ["website/**/*.{js,mjs,ts,vue}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: INTO_APP, message: APP_SHARED_ONLY }] },
      ],
      "no-restricted-syntax": ["error", ...crossings(INTO_APP, APP_SHARED_ONLY)],
    },
  },
  {
    // The Tools UI reads canonical contracts and draws the Features' views from their folders.
    files: ["app/ui/tools/**/*.{js,mjs,ts,vue}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: INTO_APP_FROM_TOOLS_UI, message: TOOLS_UI_REACH }] },
      ],
      "no-restricted-syntax": ["error", ...crossings(INTO_APP_FROM_TOOLS_UI, TOOLS_UI_REACH)],
    },
  },
  {
    // Player data goes through settings or a Feature's own store, where Copy settings and every
    // game window see it. Browser storage stays with fixtures, the workbench and the one
    // per-viewer filter choice.
    files: ["app/ui/tools/src/**/*.{ts,vue}"],
    ignores: [
      "app/ui/tools/src/**/*.test.ts",
      "app/ui/tools/src/*fixture*.ts",
      "app/ui/tools/src/standalone.ts",
      "app/ui/tools/src/catalogue-preferences.ts",
    ],
    rules: {
      "no-restricted-globals": ["error", { name: "localStorage", message: TOOLS_UI_NO_BROWSER_STORAGE }],
      "no-restricted-properties": ["error", { object: "window", property: "localStorage", message: TOOLS_UI_NO_BROWSER_STORAGE }],
    },
  },
  {
    // A Feature's views build into the Tools bundle beside app/ui/tools.
    files: ["app/features/*/ui/**/*.{ts,vue}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: OUT_OF_FEATURE_UI, message: NO_NODE_FROM_FEATURE_UI }] },
      ],
      "no-restricted-syntax": ["error", ...crossings(OUT_OF_FEATURE_UI, NO_NODE_FROM_FEATURE_UI)],
    },
  },
  {
    // `page.goto` returns at the load event, before the Hub fixture has mounted the Hub, so a
    // key pressed at once can reach no Hub. The Hub specs open and reload the page through
    // tests/hub-page.ts, which waits until the Hub can take input. Other workbench pages reload
    // freely, so only the Hub specs lose `reload`.
    files: ["app/ui/tools/tests/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...crossings(INTO_APP_FROM_TOOLS_UI, TOOLS_UI_REACH), HUB_GOTO],
    },
  },
  {
    files: ["app/ui/tools/tests/hub*.spec.ts", "app/ui/tools/tests/trade-popout.spec.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...crossings(INTO_APP_FROM_TOOLS_UI, TOOLS_UI_REACH), HUB_GOTO, HUB_RELOAD],
    },
  },
  {
    // forge.config.ts used to be excluded from linting entirely.
    files: ["forge.config.ts"],
    languageOptions: {
      globals: { process: "readonly" },
    },
  },
  {
    files: ["app/main/**/*.ts", "app/client/**/*.ts", "app/shared/**/*.ts", "app/tools-cli/**/*.ts", "app/features/**/*.ts"],
    // A feature's renderer half belongs to tsconfig.renderer.json, which the service does not reach;
    // its views (ui/) belong to the Tools program.
    ignores: ["app/features/*/companion.ts", "app/features/companion-parts.ts", "app/features/window-parts.ts", "app/features/hub-page-parts.ts", "app/features/*/renderer/**/*.ts", "app/features/*/ui/**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // The converted renderer, held to the same two rules as app/main,
    // app/shared and app/tools-cli — `consistent-type-imports` most of all, since a
    // renderer module that imports a contract for its type alone must emit no
    // runtime import: build/renderer is served over gw://app and nothing there
    // resolves app/shared. No `projectService` here: the renderer's program is
    // tsconfig.renderer.json, which the service does not reach from the root
    // tsconfig.json, and neither rule needs type information.
    // app/preload is bundled the same way and held to the same two rules.
    files: ["app/renderer/**/*.ts", "app/preload/**/*.ts", "app/features/*/companion.ts", "app/features/companion-parts.ts", "app/features/window-parts.ts", "app/features/hub-page-parts.ts", "app/features/*/renderer/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // This one shared behavior is intentionally browser-only: both the native
    // Settings surface and the Tools Vue app import it. The main-process
    // project excludes it because that program has no DOM library, and these
    // rules do not need type information.
    files: ["app/shared/ui/resize.ts", "app/shared/ui/frame.ts", "app/shared/ui/elite-map-pointer.ts", "app/shared/ui/elite-marker-paint.ts", "app/shared/ui/hub-view.ts", "app/shared/ui/focusable.ts", "app/shared/ui/keyboard-nav.ts", "app/shared/ui/overlay-drag.ts"],
    languageOptions: {
      parserOptions: { projectService: false },
    },
  },
  {
    // The five page singletons index.html loads with a `<script>` tag, listed
    // rather than globbed because being a classic script is a property of these
    // files and not of a directory. A classic script is exactly a file with no
    // top-level `import` or `export`: one of either makes it an ES module, and
    // `harness.ts`'s `var Module` then stops being the global binding the
    // generated glue redeclares (AGENTS.md, "Load-bearing constraints"). So the
    // two rules that would forbid what that costs are relaxed here, and only
    // here:
    //   - `no-var`, which typescript-eslint turns on for every `.ts`, is what
    //     the redeclaration needs;
    //   - `import()` type annotations are the only way left to name a contract,
    //     since `import type` is still a top-level import statement. `prefer`
    //     stays on, so a *value* import is still required to be a type import
    //     where one belongs.
    files: [
      "app/renderer/commands.ts",
      "app/renderer/diagnostics.ts",
      "app/renderer/harness.ts",
      "app/renderer/loading.ts",
      "app/renderer/settings.ts",
    ],
    rules: {
      "no-var": "off",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { disallowTypeAnnotations: false },
      ],
    },
  },
  {
    files: ["tests/**/*.{js,mjs}", "scripts/**/*.mjs", "website/scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        TextEncoder: "readonly",
        // Browser globals: these files write `page.evaluate` bodies, whose
        // source lives here but whose execution is in the page.
        window: "readonly",
        document: "readonly",
        getComputedStyle: "readonly",
        performance: "readonly",
        WebAssembly: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
      },
    },
  },
);
