/** The narrow host boundary used by the Trade Chat Vue surface. */
import {
  parseTradeSavedState,
  type TradeEvent,
  type TradeSearchRequest,
  type TradeSearchResult,
  type TradeSavedState,
  type TradeSnapshot,
  type TradeSource,
  type TraderPriceHistoryRequest,
  type TraderPriceHistoryResult,
  type TraderQuoteSnapshot,
} from "../../../shared/trade-chat";
import type { GwNativeApi } from "../../../shared/contracts";
import type { TradeLinks } from "../../../shared/tools-bundle-contracts";

export type TradeHost = TradeLinks & Readonly<{
  subscribe(source: TradeSource): Promise<TradeSnapshot>;
  unsubscribe(): Promise<void>;
  search(request: TradeSearchRequest): Promise<TradeSearchResult>;
  retry(source: TradeSource): Promise<void>;
  onEvent(callback: (event: TradeEvent) => void): () => void;
  copy(text: string): Promise<void>;
  openSource(source: TradeSource): Promise<void>;
  getSaved(): Promise<TradeSavedState>;
  setSaved(value: TradeSavedState): Promise<TradeSavedState>;
  getTraderQuotes(): Promise<TraderQuoteSnapshot>;
  getTraderPriceHistory(
    request: TraderPriceHistoryRequest,
  ): Promise<TraderPriceHistoryResult>;
}>;

type NativeTradeHostApi = Readonly<{
  trade: GwNativeApi["trade"];
  clipboard: Pick<GwNativeApi["clipboard"], "writeText">;
  app: Pick<GwNativeApi["app"], "openExternal">;
}>;

export function createNativeTradeHost(api: NativeTradeHostApi, { links, onLinksChange }: TradeLinks): TradeHost {
  return Object.freeze({
    subscribe: (source) => api.trade.subscribe(source),
    unsubscribe: () => api.trade.unsubscribe(),
    search: (request) => api.trade.search(request),
    retry: (source) => api.trade.retry(source),
    onEvent: (callback) => api.trade.onEvent(callback),
    copy: (text) => api.clipboard.writeText(text),
    openSource: (source) => api.app.openExternal(
      source === "kamadan" ? "kamadanTrade" : "preSearingTrade",
    ),
    getSaved: () => api.trade.getSaved(),
    // Vue state can contain proxies, which Electron cannot structured-clone.
    setSaved: (value) => api.trade.setSaved(parseTradeSavedState(value)),
    getTraderQuotes: () => api.trade.getTraderQuotes(),
    getTraderPriceHistory: (request) => api.trade.getTraderPriceHistory(request),
    links,
    onLinksChange,
  });
}
