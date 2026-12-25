import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { describe, expect, it, vi } from "vitest";
import TradeChatApp from "./TradeChatApp.vue";
import { createDemoTradeHost } from "./demo-trade-host";
import { type TradeHost } from "./trade-host";
import type {
  TradeEvent,
  TradeMessage,
  TradeSavedState,
} from "../../../shared/trade-chat";

async function ledger(host: TradeHost = createDemoTradeHost()) {
  const wrapper = mount(TradeChatApp, {
    attachTo: document.body,
    props: {
      host,
      mode: "standalone",
      visible: true,
    },
  });
  await flushPromises();
  return wrapper;
}

describe("TradeChatApp", () => {
  it("offers no Whisper while the host says Whispers is off", async () => {
    const wrapper = await ledger();
    expect(wrapper.get(".inspector-whisper").attributes("disabled")).toBeDefined();
    expect(wrapper.get("#trade-whisper-reason").text()).toBe("Whispers is off");
    wrapper.unmount();
  });

  it("asks Whispers' link for the seller and follows its switch", async () => {
    let available = true;
    let changed = () => {};
    let answer: "opened" | "unavailable" = "opened";
    const open = vi.fn(() => answer);
    const wrapper = await ledger(createDemoTradeHost({
      links: { get whispers() { return available ? { open } : null; } },
      onLinksChange(listener) { changed = listener; return () => { changed = () => {}; }; },
    }));
    const whisper = wrapper.get(".inspector-whisper");
    const seller = whisper.text().replace(/^Whisper /u, "").replace(/↵$/u, "");
    await whisper.trigger("click");
    expect(open).toHaveBeenLastCalledWith(seller);
    expect(wrapper.find(".trade-notice").exists()).toBe(false);

    answer = "unavailable";
    await whisper.trigger("click");
    expect(wrapper.get(".trade-notice").text()).toBe("Whispers is unavailable. Wait for Guild Wars chat, then try again.");

    available = false;
    changed();
    await nextTick();
    expect(wrapper.get(".inspector-whisper").attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });

  it("keeps clipboard refusals on the copy action in the error tone", async () => {
    const demo = createDemoTradeHost();
    const copy = vi.fn().mockRejectedValue(new Error("clipboard refused"));
    const wrapper = await ledger({ ...demo, copy });
    vi.useFakeTimers();
    try {
      await wrapper.get(".offer-actions > summary").trigger("click");
      await wrapper.get(".offer-copy-name").trigger("click");
      await flushPromises();
      expect(copy).toHaveBeenCalledExactlyOnceWith("Tyria Cartographer");
      expect(wrapper.get(".offer-actions").attributes("open")).toBeDefined();
      expect(wrapper.get(".offer-copy-name").text()).toBe("Clipboard access was refused. Select the text and copy it manually.");
      expect(wrapper.get(".offer-copy-name").attributes("data-tone")).toBe("error");
      expect(wrapper.find(".trade-notice").exists()).toBe(false);
      await vi.advanceTimersByTimeAsync(3_001);
      expect(wrapper.get(".offer-copy-name").attributes("data-tone")).toBe("error");
      expect(wrapper.get(".offer-copy-name").text()).toContain("Clipboard access was refused.");
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });
  it("a delayed copy names its original author instead of reporting on another offer's action", async () => {
    const demo = createDemoTradeHost();
    let complete: (() => void) | undefined;
    const pending = new Promise<void>(resolve => { complete = resolve; });
    const wrapper = await ledger({ ...demo, copy: () => pending });
    await wrapper.get(".offer-actions > summary").trigger("click");
    await wrapper.get(".offer-copy-name").trigger("click");
    await wrapper.get('.trade-row[aria-label^="Acolyte Mira:"] .offer-cell').trigger("click");
    await wrapper.get(".offer-actions > summary").trigger("click");
    complete!();
    await flushPromises();
    expect(wrapper.get(".offer-copy-name").text()).toBe("Copy name");
    expect(wrapper.get(".trade-notice").text()).toBe("Copied character name: Tyria Cartographer.");
    wrapper.unmount();
  });

  it("restores completed results and the selected offer without searching on show", async () => {
    const demo = createDemoTradeHost();
    const search = vi.fn(demo.search);
    const host: TradeHost = { ...demo, search };
    const wrapper = await ledger(host);
    await wrapper.get("input[type=search]").setValue("Tyria Cartographer");
    await wrapper.get(".trade-search").trigger("submit");
    await flushPromises();
    const rows = wrapper.findAll(".trade-row");
    await rows[1]!.get(".offer-cell").trigger("click");
    const selection = wrapper.get('.trade-row[data-selected]').text();
    const offers = rows.map(row => row.text());
    await wrapper.setProps({ visible: false });
    await flushPromises();
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll(".trade-row").map(row => row.text())).toEqual(offers);
    expect(wrapper.get('.trade-row[data-selected]').text()).toBe(selection);
    wrapper.unmount();
  });

  it("waits for a live subscription before searching and retries without reconnecting", async () => {
    const demo = createDemoTradeHost();
    const events: { publish?: (event: TradeEvent) => void } = {};
    const search = vi.fn(demo.search).mockRejectedValueOnce(new Error("temporary failure"));
    const retry = vi.fn(demo.retry);
    const subscribe = vi.fn(async (source: "kamadan" | "pre-searing") => ({
      source, status: "connecting" as const, messages: [],
    }));
    const wrapper = await ledger({
      ...demo, search, retry, subscribe,
      onEvent(callback) { events.publish = callback; return () => { delete events.publish; }; },
    });
    await wrapper.get("input[type=search]").setValue("Polar Bear");
    await wrapper.get(".trade-search").trigger("submit");
    await flushPromises();
    expect(search).not.toHaveBeenCalled();
    // HUB-119: a search waiting through a reconnect says so and offers Retry.
    events.publish?.({ type: "status", source: "kamadan", status: "reconnecting" });
    await nextTick();
    expect(wrapper.get(".trade-state").text()).toContain("Waiting for Kamadan to reconnect");
    expect(wrapper.get(".trade-state button").text()).toBe("Retry");
    events.publish?.({ type: "status", source: "kamadan", status: "live" });
    await flushPromises();
    expect(wrapper.text()).toContain("Search could not finish");
    await wrapper.get(".trade-state button").trigger("click");
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(2);
    expect(retry).not.toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("Quiet Ember");
    wrapper.unmount();
  });

  it("resumes an interrupted search only after the returning feed is live", async () => {
    const demo = createDemoTradeHost();
    const events: { publish?: (event: TradeEvent) => void } = {};
    let rejectSearch: ((reason: Error) => void) | undefined;
    const search = vi.fn(demo.search).mockImplementationOnce(() => new Promise((_, reject) => { rejectSearch = reject; }));
    const subscribe = vi.fn(demo.subscribe).mockImplementationOnce(demo.subscribe)
      .mockImplementation(async source => ({ source, status: "connecting", messages: [] }));
    const wrapper = await ledger({
      ...demo, search, subscribe,
      onEvent(callback) { events.publish = callback; return () => { delete events.publish; }; },
    });
    await wrapper.get("input[type=search]").setValue("Polar Bear");
    await wrapper.get(".trade-search").trigger("submit");
    await wrapper.setProps({ visible: false });
    rejectSearch?.(new Error("feed closed"));
    await flushPromises();
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(1);
    events.publish?.({ type: "status", source: "kamadan", status: "live" });
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("Quiet Ember");
    expect(wrapper.text()).not.toContain("Search could not finish");
    wrapper.unmount();
  });

  it("queues a Hub query before showing and searches the submitted query in a new market", async () => {
    const demo = createDemoTradeHost();
    const events: { publish?: (event: TradeEvent) => void } = {};
    const search = vi.fn(demo.search);
    const wrapper = mount(TradeChatApp, {
      props: {
        host: {
          ...demo, search,
          async subscribe(source) { return { source, status: "connecting", messages: [] }; },
          onEvent(callback) { events.publish = callback; return () => { delete events.publish; }; },
        } satisfies TradeHost,
        mode: "embedded", visible: false,
      },
    });
    wrapper.vm.search("Polar Bear");
    await flushPromises();
    expect(search).not.toHaveBeenCalled();
    await wrapper.setProps({ visible: true });
    events.publish?.({ type: "status", source: "kamadan", status: "live" });
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(1);
    await wrapper.get("input[type=search]").setValue("unsubmitted edit");
    await wrapper.get(".source-segment button:last-child").trigger("click");
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(1);
    events.publish?.({ type: "status", source: "pre-searing", status: "live" });
    await flushPromises();
    expect(search).toHaveBeenLastCalledWith({ source: "pre-searing", query: "Polar Bear", scope: "all" });
    wrapper.unmount();
  });

  it("opens trader prices and returns without losing the listing state", async () => {
    const wrapper = await ledger();
    await wrapper.get("input[type=search]").setValue("arms");
    await wrapper.get(".trade-search").trigger("submit");
    await flushPromises();
    const selected = wrapper.get(".trade-row[data-selected]").attributes("data-selected");

    await wrapper.get(".trader-prices-trigger").trigger("click");
    await flushPromises();

    expect(wrapper.get(".trader-prices").isVisible()).toBe(true);
    expect(wrapper.get(".trader-category-tabs").text()).toContain("Runes");
    expect(wrapper.get(".trader-catalogue").text()).toContain("Glob of Ectoplasm");
    expect(wrapper.get(".trader-price-detail").text()).toContain("20k");
    expect(wrapper.findAll(".price-series").length).toBe(2);

    await wrapper.get(".trader-back").trigger("click");
    await nextTick();
    expect(wrapper.get(".trade-ledger").isVisible()).toBe(true);
    expect(wrapper.get(".trade-search input[type=search]").element).toHaveProperty("value", "arms");
    expect(wrapper.get(".trade-row[data-selected]").attributes("data-selected")).toBe(selected);
    wrapper.unmount();
  });

  it("searches trader items across categories and exposes rune professions", async () => {
    const wrapper = await ledger();
    await wrapper.get(".trader-prices-trigger").trigger("click");
    await flushPromises();
    await wrapper.get(".trader-item-search input").setValue("vigor");
    expect(wrapper.get(".trader-catalogue").text()).toContain("Rune of Superior Vigor");
    await wrapper.get(".trader-category-tabs button:nth-child(3)").trigger("click");
    expect(wrapper.findAll(".trader-professions button")).toHaveLength(11);
    wrapper.unmount();
  });

  it("debounces rapid trader navigation to the final history request", async () => {
    let calls = 0;
    const demo = createDemoTradeHost();
    const host: TradeHost = Object.freeze({
      ...demo,
      async getTraderPriceHistory(request) {
        calls += 1;
        return demo.getTraderPriceHistory(request);
      },
    });
    const wrapper = await ledger(host);
    await wrapper.get(".trader-prices-trigger").trigger("click");
    await flushPromises();
    expect(calls).toBe(1);

    vi.useFakeTimers();
    const rows = wrapper.findAll(".trader-item-row");
    await rows[1]!.trigger("click");
    await rows[2]!.trigger("click");
    await rows[1]!.trigger("click");
    await vi.advanceTimersByTimeAsync(149);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(calls).toBe(2);
    vi.useRealTimers();
    wrapper.unmount();
  });

  it("explains a history rate limit and retries without an empty chart state", async () => {
    let calls = 0;
    const demo = createDemoTradeHost();
    const host: TradeHost = Object.freeze({
      ...demo,
      async getTraderPriceHistory(request) {
        calls += 1;
        if (calls === 1) return { status: "error", problem: "rate-limited" };
        return demo.getTraderPriceHistory(request);
      },
    });
    const wrapper = await ledger(host);
    await wrapper.get(".trader-prices-trigger").trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Kamadan is receiving too many requests");
    expect(wrapper.text()).not.toContain("No price history");
    await wrapper.get(".trader-history-error button").trigger("click");
    await flushPromises();
    expect(wrapper.find(".trader-history-error").exists()).toBe(false);
    expect(wrapper.findAll(".price-series")).toHaveLength(2);
    wrapper.unmount();
  });

  it("switches isolated sources and applies intent filters", async () => {
    const wrapper = await ledger();
    expect(wrapper.text()).toContain("Tyria Cartographer");
    await wrapper.get(".source-segment button:last-child").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Vanguard Althea");
    expect(wrapper.text()).not.toContain("Tyria Cartographer");

    await wrapper.get(".intent-segment button:nth-child(2)").trigger("click");
    expect(wrapper.findAll(".trade-row").map((row) => row.text())).toEqual([
      expect.stringContaining("Northlands Scout"),
      expect.stringContaining("Ascalon Merchant"),
    ]);
    wrapper.unmount();
  });

  it("submits search and returns to the live feed", async () => {
    const wrapper = await ledger();
    await wrapper.get("input[type=search]").setValue("Polar Bear");
    await wrapper.get(".trade-search").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Quiet Ember");
    expect(wrapper.text()).not.toContain("Silver Wayfarer");
    await wrapper.get("input[type=search]").setValue("");
    expect(wrapper.text()).toContain("Silver Wayfarer");
    expect(wrapper.text()).toContain("Latest messages");
    wrapper.unmount();
  });

  // HUB-226: the matched words are marked, the inspector gives a relative age, and rows kept through a reconnect look stale.
  it("marks matches, gives the offer's age, and marks rows stale while the feed reconnects", async () => {
    const demo = createDemoTradeHost();
    const events: { publish?: (event: TradeEvent) => void } = {};
    const wrapper = await ledger({ ...demo, onEvent(callback) { events.publish = callback; return () => { delete events.publish; }; } });
    await wrapper.get("input[type=search]").setValue("polar bear");
    await wrapper.get(".trade-search").trigger("submit");
    await flushPromises();
    expect(wrapper.findAll(".trade-row mark").map((mark) => mark.text())).toEqual(["Polar", "Bear"]);
    expect(wrapper.get(".trade-row .offer-cell").text()).toBe("WTS unded Polar Bear 100a | Envoy Axe 20a | q12 Eblade 6a");
    expect(wrapper.get(".trade-inspector time").text()).toMatch(/^6m ago · /u);
    expect(wrapper.find(".trade-ledger[data-stale]").exists()).toBe(false);
    events.publish?.({ type: "status", source: "kamadan", status: "reconnecting" });
    await nextTick();
    expect(wrapper.find(".trade-ledger[data-stale]").exists()).toBe(true);
    wrapper.unmount();
  });

  it("shows every matching listing instead of grouping by player", async () => {
    const wrapper = await ledger();
    await wrapper.get("input[type=search]").setValue("Tyria Cartographer");
    await wrapper.get(".trade-search").trigger("submit");
    await flushPromises();

    expect(wrapper.text()).toContain("Tyria Cartographer");
    expect(wrapper.text()).not.toContain("Silver Wayfarer");
    expect(wrapper.findAll(".trade-row")).toHaveLength(2);
    expect(wrapper.findAll(".trade-row")[0]!.text()).toContain("WTS arms 29e each");
    expect(wrapper.findAll(".trade-row")[1]!.text()).toContain("Earlier trade listing");
    expect(wrapper.get(".trade-summary").text()).toContain("2 offers");
    wrapper.unmount();
  });

  it("opens exact player listings once and returns to the preserved ledger", async () => {
    const demo = createDemoTradeHost();
    const search = vi.fn(demo.search);
    const wrapper = await ledger({ ...demo, search });
    await wrapper.get(".inspector-listings").trigger("click", { detail: 2 });
    await flushPromises();
    expect(search).not.toHaveBeenCalled();
    await wrapper.get(".offer-actions > summary").trigger("click");
    const listings = wrapper.findAll(".offer-menu-item").find(button => button.text().startsWith("Show listings"))!;
    await listings.trigger("click", { detail: 2 });
    await flushPromises();
    expect(search).not.toHaveBeenCalled();
    expect(wrapper.get(".offer-actions").attributes("open")).toBeDefined();
    await wrapper.get(".offer-actions > summary").trigger("click");
    const list = wrapper.get(".trade-list");
    Object.defineProperty(list.element, "scrollTop", {
      configurable: true,
      writable: true,
      value: 64,
    });
    const originalSelection = wrapper.findAll(".trade-row")[0]!.attributes("data-selected");

    await wrapper.findAll(".character-cell")[0]!.trigger("click");
    await flushPromises();

    expect(wrapper.get(".player-summary").text()).toContain("Tyria Cartographer");
    expect(wrapper.findAll(".trade-row")).toHaveLength(2);
    expect(wrapper.findAll(".trade-row").every(
      (row) => row.text().includes("Tyria Cartographer"),
    )).toBe(true);

    await wrapper.get(".player-summary .ui-link").trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".trade-row")).toHaveLength(7);
    expect(wrapper.findAll(".trade-row")[0]!.attributes("data-selected")).toBe(originalSelection);
    expect((wrapper.get(".trade-list").element as HTMLElement).scrollTop).toBe(64);
    wrapper.unmount();
  });

  // HUB-117: `/` starts a Guild Wars chat command; only inside Trade is it Trade's search key.
  it("takes `/` for its search only from inside Trade", async () => {
    const wrapper = await ledger();
    const search = wrapper.get("input[type=search]").element;
    const fromGame = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    const canvas = document.createElement("canvas");
    canvas.tabIndex = 0;
    document.body.append(canvas);
    canvas.focus();
    canvas.dispatchEvent(fromGame);
    expect(fromGame.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(canvas);
    canvas.remove();
    const row = wrapper.get(".trade-row").element as HTMLElement;
    row.focus();
    const fromRow = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    row.dispatchEvent(fromRow);
    expect(fromRow.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(search);
    wrapper.unmount();
  });

  // D-10: typing narrows the loaded rows; only ↵ asks the feed.
  it("filters loaded rows while typing and searches the feed only on submit", async () => {
    const demo = createDemoTradeHost();
    const search = vi.fn(demo.search);
    const wrapper = await ledger({ ...demo, search });
    const input = wrapper.get("input[type=search]");
    expect(wrapper.get(".trade-search kbd").attributes("aria-hidden")).toBe("true");
    for (const text of ["p", "po", "polar", "polar ", "polar bear"]) await input.setValue(text);
    expect(search).not.toHaveBeenCalled();
    expect(wrapper.findAll(".trade-row").map((row) => row.attributes("aria-label"))).toEqual([
      "Quiet Ember: WTS unded Polar Bear 100a | Envoy Axe 20a | q12 Eblade 6a",
    ]);
    await wrapper.get(".trade-search").trigger("submit");
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith({ source: "kamadan", query: "polar bear", scope: "all" });
    wrapper.unmount();
  });

  it("reveals 25 more rows near the bottom and silently merges new messages at the top", async () => {
    const messages = Array.from({ length: 60 }, (_, index): TradeMessage => ({
      source: "kamadan",
      timestamp: Date.now() - index * 1_000,
      sender: `Trader ${index + 1}`,
      message: index % 2 ? "WTB testing materials" : "WTS testing materials",
    }));
    const events: { publish: ((event: TradeEvent) => void) | null } = { publish: null };
    const host: TradeHost = {
      ...createDemoTradeHost(),
      async subscribe(source) {
        return { source, status: "live", messages };
      },
      async unsubscribe() {},
      async search(request) {
        return {
          ...request,
          messages,
        };
      },
      async retry() {},
      onEvent(callback) {
        events.publish = callback;
        return () => { events.publish = null; };
      },
      async copy() {},
      async openSource() {},
      async getSaved() { return { offers: [], players: [] }; },
      async setSaved(value) { return value; },
    };
    const wrapper = mount(TradeChatApp, {
      attachTo: document.body,
      props: { host, mode: "standalone", visible: true },
    });
    await flushPromises();
    expect(wrapper.findAll(".trade-row")).toHaveLength(25);

    const list = wrapper.get(".trade-list");
    Object.defineProperties(list.element, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 1_200 },
      scrollTop: { configurable: true, writable: true, value: 720 },
    });
    await list.trigger("scroll");
    expect(wrapper.findAll(".trade-row")).toHaveLength(50);

    const arrivalBase = Date.now() + 1_000;
    for (let index = 0; index < 150; index += 1) {
      events.publish?.({
        type: "message",
        source: "kamadan",
        message: {
          source: "kamadan",
          timestamp: arrivalBase + index,
          sender: `Newest Trader ${index}`,
          message: "WTS a newly arrived offer",
        },
      });
    }
    await flushPromises();
    expect(wrapper.find(".pending-messages").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("new message");

    (list.element as HTMLElement).scrollTop = 0;
    await list.trigger("scroll");
    expect(wrapper.find(".pending-messages").exists()).toBe(false);
    expect(wrapper.get(".trade-row").text()).toContain("Newest Trader 149");
    expect(wrapper.get(".trade-summary").text()).toContain("100 offers");
    wrapper.unmount();
  });

  it("saves offers and players, highlights them, and exposes both drawer lists", async () => {
    const wrapper = await ledger();
    await wrapper.get(".offer-menu [role=menuitemcheckbox]:nth-child(3)").trigger("click");
    await flushPromises();
    expect(wrapper.get(".trade-row").attributes("data-saved-offer")).toBe("");

    await wrapper.get(".offer-menu [role=menuitemcheckbox]:nth-child(4)").trigger("click");
    await flushPromises();
    expect(wrapper.get(".trade-row").attributes("data-saved-player")).toBe("");

    await wrapper.get(".saved-trigger").trigger("click");
    expect(wrapper.get(".trade-saved-drawer").text()).toContain("Tyria Cartographer");
    await wrapper.get(".saved-tabs button:last-child").trigger("click");
    expect(wrapper.get(".trade-saved-drawer").text()).toContain("2 current offers");
    wrapper.unmount();
  });

  it("restores confirmed saved state when persistence fails", async () => {
    const demo = createDemoTradeHost();
    const host: TradeHost = {
      ...demo,
      async setSaved() { throw new Error("disk unavailable"); },
    };
    const wrapper = mount(TradeChatApp, {
      attachTo: document.body,
      props: { host, mode: "standalone", visible: true },
    });
    await flushPromises();

    await wrapper.get(".row-quick-action").trigger("click");
    await flushPromises();

    expect(wrapper.get(".trade-notice").text()).toBe("Saved items could not be updated. Try again.");
    expect(wrapper.get(".trade-notice").attributes("data-tone")).toBe("error");
    expect(wrapper.get(".trade-row").attributes("data-saved-offer")).toBeUndefined();
    wrapper.unmount();
  });

  it("serializes rapid saved actions without losing either change", async () => {
    const demo = createDemoTradeHost();
    const writes: Array<{
      value: TradeSavedState;
      resolve: (value: TradeSavedState) => void;
    }> = [];
    const setSaved = vi.fn((value: TradeSavedState) => new Promise<TradeSavedState>((resolve) => {
      writes.push({ value, resolve });
    }));
    const wrapper = mount(TradeChatApp, {
      attachTo: document.body,
      props: {
        host: { ...demo, setSaved },
        mode: "standalone",
        visible: true,
      },
    });
    await flushPromises();

    await wrapper.get(".offer-menu [role=menuitemcheckbox]:nth-child(3)").trigger("click");
    await wrapper.get(".offer-menu [role=menuitemcheckbox]:nth-child(4)").trigger("click");
    await flushPromises();
    expect(setSaved).toHaveBeenCalledTimes(1);
    writes[0]!.resolve(writes[0]!.value);
    await flushPromises();
    expect(setSaved).toHaveBeenCalledTimes(2);
    expect(writes[1]!.value.offers).toHaveLength(1);
    expect(writes[1]!.value.players).toHaveLength(1);
    writes[1]!.resolve(writes[1]!.value);
    await flushPromises();
    expect(wrapper.get(".trade-row").attributes("data-saved-offer")).toBe("");
    expect(wrapper.get(".trade-row").attributes("data-saved-player")).toBe("");
    wrapper.unmount();
  });

  it("never shows an offer the intent filter hides", async () => {
    const wrapper = await ledger();
    expect(wrapper.get(".trade-inspector").text()).toContain("WTS arms");
    await wrapper.get(".intent-segment button:last-child").trigger("click");
    await flushPromises();
    expect(wrapper.get(".trade-inspector").text()).toContain("Choose an offer");
    expect(wrapper.get(".trade-inspector").text()).not.toContain("WTS arms");
    wrapper.unmount();
  });

  it("keeps a saved offer selected while switching its source", async () => {
    const demo = createDemoTradeHost();
    const savedOffer = {
      source: "pre-searing" as const,
      timestamp: 99,
      sender: "Archived Trader",
      message: "WTS an archived Charr kit",
      savedAt: Date.now(),
    };
    const wrapper = mount(TradeChatApp, {
      attachTo: document.body,
      props: {
        host: {
          ...demo,
          async getSaved() { return { offers: [savedOffer], players: [] }; },
        },
        mode: "standalone",
        visible: true,
      },
    });
    await flushPromises();
    await wrapper.get(".saved-trigger").trigger("click");
    await wrapper.get(".saved-card-main").trigger("click");
    await flushPromises();
    expect(wrapper.get(".ui-panel-title").text()).toBe("Pre-Searing Trade");
    expect(wrapper.get(".trade-inspector").text()).toContain("archived Charr kit");
    wrapper.unmount();
  });
});
