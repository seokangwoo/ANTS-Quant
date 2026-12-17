// Pure Web-Standard API router & market data engine (runs identically on Node.js Express and Cloudflare Pages Functions)

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ITEMS = 8000;

export const ALLOWED_RANGES = new Set([
  '1mo',
  '3mo',
  '6mo',
  '1y',
  '2y',
  '3y',
  '5y',
  '10y',
  'max',
]);
export const ALLOWED_INTERVALS = new Set(['60m', '1d', '1wk', '1mo']);
export const SYMBOL_REGEX = /^[A-Z0-9.^=_-]{1,24}$/i;

const NAVER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  Referer: 'https://finance.naver.com/',
  Accept: 'application/json, text/plain, */*',
};

const SEC_HEADERS = {
  'User-Agent': 'QuantitativeAnalysis research@quant-analysis.app',
  Accept: 'application/json',
};

function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

interface CacheItem<T> {
  expiresAt: number;
  data: T;
}

const MEMORY_CACHE = new Map<string, CacheItem<unknown>>();

function getCached<T>(key: string): T | null {
  const hit = MEMORY_CACHE.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    MEMORY_CACHE.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCached<T>(key: string, data: T): void {
  if (MEMORY_CACHE.size >= MAX_CACHE_ITEMS) {
    const firstKey = MEMORY_CACHE.keys().next().value;
    if (firstKey) MEMORY_CACHE.delete(firstKey);
  }
  MEMORY_CACHE.set(key, {expiresAt: Date.now() + CACHE_TTL_MS, data});
}

export interface NormalizedOHLCVBar {
  time: number;
  dateLabel: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SearchResultItem {
  symbol: string;
  displayCode: string;
  name: string;
  market: string;
  typeCode: string;
  category: 'stock' | 'index' | 'etf';
  currency: string;
  isDomestic: boolean;
}

export interface KrMarketStockItem {
  symbol: string;
  name: string;
  market: 'KOSPI' | 'KOSDAQ';
  stockEndType: 'stock' | 'etf';
  closePrice: number;
  changePct: number;
  volume: number;
  tradingValueEok: number;
  marketCapEok: number;
  tradeStop: boolean;
}

export interface UsMarketStockItem {
  symbol: string;
  displayCode: string;
  name: string;
  englishName: string;
  market: 'NASDAQ' | 'NYSE' | 'AMEX';
  stockEndType: 'stock' | 'etf';
  closePrice: number;
  changePct: number;
  volume: number;
  tradingValueMillionUsd: number;
  marketCapMillionUsd: number;
  tradeStop: boolean;
}

export type EpsGrowthStatus =
  | 'NORMAL'
  | 'TURNAROUND'
  | 'DEFICIT_TURN'
  | 'DEFICIT_CONT'
  | 'NO_DATA';

export interface KrValuationPercentileItem {
  perPct: number | null;
  perMult: number | null;
  pbrPct: number | null;
  pbrMult: number | null;
  annualCount: number;
  annualSpan: string;
  prevEps?: number | null;
  estEps?: number | null;
  epsGrowthPct?: number | null;
  epsStatus?: EpsGrowthStatus;
}

export function computeEpsGrowthFields(
  prevEps?: number | null,
  estEps?: number | null,
): {
  prevEps: number | null;
  estEps: number | null;
  epsGrowthPct: number | null;
  epsStatus: EpsGrowthStatus;
} {
  if (prevEps == null || estEps == null || !Number.isFinite(prevEps) || !Number.isFinite(estEps)) {
    return {
      prevEps: prevEps != null && Number.isFinite(prevEps) ? prevEps : null,
      estEps: estEps != null && Number.isFinite(estEps) ? estEps : null,
      epsGrowthPct: null,
      epsStatus: 'NO_DATA',
    };
  }
  if (prevEps <= 0 && estEps > 0) {
    return {prevEps, estEps, epsGrowthPct: null, epsStatus: 'TURNAROUND'};
  }
  if (prevEps > 0 && estEps <= 0) {
    return {prevEps, estEps, epsGrowthPct: null, epsStatus: 'DEFICIT_TURN'};
  }
  if (prevEps <= 0 && estEps <= 0) {
    return {prevEps, estEps, epsGrowthPct: null, epsStatus: 'DEFICIT_CONT'};
  }
  return {
    prevEps,
    estEps,
    epsGrowthPct: Number((((estEps - prevEps) / prevEps) * 100).toFixed(1)),
    epsStatus: 'NORMAL',
  };
}

export function extractEpsPairFromAnnualEntries(
  entries: ReadonlyArray<{periodKey: string; isConsensus: boolean; eps: number | null}>,
): {prevEps: number | null; estEps: number | null} {
  if (entries.length === 0) return {prevEps: null, estEps: null};
  const realizedIdx = entries.reduce((acc, e, idx) => (!e.isConsensus ? idx : acc), -1);
  const latestRealized = realizedIdx >= 0 ? entries[realizedIdx] : null;
  const prevEps =
    latestRealized && latestRealized.eps !== null && Number.isFinite(latestRealized.eps)
      ? latestRealized.eps
      : null;

  const firstConsensus = entries.find(
    (e, idx) =>
      e.isConsensus &&
      e.eps !== null &&
      Number.isFinite(e.eps) &&
      (realizedIdx < 0 ||
        idx > realizedIdx ||
        e.periodKey.slice(0, 4) > (latestRealized?.periodKey.slice(0, 4) ?? '')),
  );
  const estEps = firstConsensus?.eps ?? null;
  return {prevEps, estEps};
}

function readYahooRawNumber(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val && typeof val === 'object' && 'raw' in val) {
    const raw = (val as {raw?: unknown}).raw;
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  }
  return null;
}

export interface YahooSummaryEpsShape {
  earningsTrend?: {
    trend?: Array<{
      period?: string;
      earningsEstimate?: {
        avg?: unknown;
        yearAgoEps?: unknown;
      };
      epsActual?: unknown;
    }>;
  };
  defaultKeyStatistics?: {
    trailingEps?: unknown;
    forwardEps?: unknown;
  };
  financialData?: {
    forwardEps?: unknown;
  };
}

export function extractUsEpsPair(params: {
  annualEntries?: ReadonlyArray<{periodKey: string; isConsensus: boolean; eps: number | null}>;
  basicInfoMap?: Map<string, string>;
  yahooSummary?: YahooSummaryEpsShape | null;
}): {prevEps: number | null; estEps: number | null} {
  const fromAnnual = params.annualEntries
    ? extractEpsPairFromAnnualEntries(params.annualEntries)
    : {prevEps: null, estEps: null};
  if (fromAnnual.prevEps !== null && fromAnnual.estEps !== null) {
    return fromAnnual;
  }

  let prevEps = fromAnnual.prevEps;
  let estEps = fromAnnual.estEps;

  const yahoo = params.yahooSummary;
  if (yahoo) {
    const trends = yahoo.earningsTrend?.trend ?? [];
    const trend0y = trends.find((t) => t.period === '0y');
    const trendM1y = trends.find((t) => t.period === '-1y');
    const trendEst = readYahooRawNumber(trend0y?.earningsEstimate?.avg);
    const trendPrev =
      readYahooRawNumber(trendM1y?.earningsEstimate?.avg) ??
      readYahooRawNumber(trendM1y?.epsActual) ??
      readYahooRawNumber(trend0y?.earningsEstimate?.yearAgoEps);

    const trailingEps = readYahooRawNumber(yahoo.defaultKeyStatistics?.trailingEps);
    const forwardEps =
      readYahooRawNumber(yahoo.defaultKeyStatistics?.forwardEps) ??
      readYahooRawNumber(yahoo.financialData?.forwardEps);

    if (prevEps === null) prevEps = trendPrev ?? trailingEps;
    if (estEps === null) estEps = trendEst ?? forwardEps;
  }

  if (params.basicInfoMap) {
    const cnsEps =
      parseKoreanNumber(params.basicInfoMap.get('cnsEps')) ??
      parseKoreanNumber(params.basicInfoMap.get('forwardEps'));
    const snapEps = parseKoreanNumber(params.basicInfoMap.get('eps'));
    if (prevEps === null && snapEps !== null) prevEps = snapEps;
    if (estEps === null && cnsEps !== null) estEps = cnsEps;
  }

  return {prevEps, estEps};
}

const YAHOO_BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
};

const YAHOO_AUTH_TTL_MS = 25 * 60 * 1000;

interface YahooAuthCredentials {
  cookie: string;
  crumb: string;
  expiresAt: number;
}

let yahooAuthCache: YahooAuthCredentials | null = null;
let yahooAuthInFlight: Promise<YahooAuthCredentials | null> | null = null;

export function resetYahooAuthCache(): void {
  yahooAuthCache = null;
  yahooAuthInFlight = null;
}

function extractCookieHeaderFromResponse(resp: Response): string {
  const headersWithGetSetCookie = resp.headers as Headers & {
    getSetCookie?: () => string[];
  };
  let setCookies: string[] = [];
  if (typeof headersWithGetSetCookie.getSetCookie === 'function') {
    setCookies = headersWithGetSetCookie.getSetCookie();
  } else {
    const raw = resp.headers.get('set-cookie');
    if (raw) {
      setCookies = raw.split(/,(?=[^;,=\s]+=)/);
    }
  }
  return setCookies
    .map((entry) => entry.split(';')[0]?.trim() ?? '')
    .filter((kv) => kv.includes('='))
    .join('; ');
}

async function fetchFreshYahooAuth(): Promise<YahooAuthCredentials | null> {
  try {
    const fcResp = await fetch('https://fc.yahoo.com', {
      headers: YAHOO_BROWSER_HEADERS,
      redirect: 'manual',
      signal: timeoutSignal(5000),
    });
    const cookie = extractCookieHeaderFromResponse(fcResp);
    if (!cookie) return null;

    const crumbResp = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
      headers: {
        ...YAHOO_BROWSER_HEADERS,
        Cookie: cookie,
      },
      signal: timeoutSignal(5000),
    });
    if (!crumbResp.ok) return null;

    const crumb = (await crumbResp.text()).trim();
    if (!crumb || crumb.startsWith('<') || crumb.includes('Too Many Requests')) {
      return null;
    }

    const creds: YahooAuthCredentials = {
      cookie,
      crumb,
      expiresAt: Date.now() + YAHOO_AUTH_TTL_MS,
    };
    yahooAuthCache = creds;
    return creds;
  } catch {
    return null;
  }
}

async function getYahooAuth(forceRefresh = false): Promise<YahooAuthCredentials | null> {
  if (!forceRefresh && yahooAuthCache && yahooAuthCache.expiresAt > Date.now()) {
    return yahooAuthCache;
  }
  if (forceRefresh) {
    yahooAuthCache = null;
  }
  if (yahooAuthInFlight) {
    return yahooAuthInFlight;
  }
  const p = fetchFreshYahooAuth().finally(() => {
    if (yahooAuthInFlight === p) {
      yahooAuthInFlight = null;
    }
  });
  yahooAuthInFlight = p;
  return p;
}

export async function fetchYahooSummaryForEps(
  yahooTicker: string,
): Promise<YahooSummaryEpsShape | undefined> {
  if (!yahooTicker) return undefined;
  try {
    let auth = await getYahooAuth(false);
    if (!auth) return undefined;

    const requestSummary = (creds: YahooAuthCredentials) =>
      fetch(
        `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(yahooTicker)}?modules=earningsTrend,defaultKeyStatistics&crumb=${encodeURIComponent(creds.crumb)}`,
        {
          headers: {
            ...YAHOO_BROWSER_HEADERS,
            Cookie: creds.cookie,
          },
          signal: timeoutSignal(5000),
        },
      );

    let resp = await requestSummary(auth);
    if (resp.status === 401 || resp.status === 403) {
      const shouldForce = !yahooAuthCache || yahooAuthCache.crumb === auth.crumb;
      auth = await getYahooAuth(shouldForce);
      if (!auth) return undefined;
      resp = await requestSummary(auth);
    }

    if (!resp.ok) return undefined;
    const json = (await resp.json().catch(() => null)) as {
      quoteSummary?: {result?: Array<YahooSummaryEpsShape | null> | null} | null;
    } | null;
    const first = json?.quoteSummary?.result?.[0];
    return first ?? undefined;
  } catch {
    return undefined;
  }
}

function getEdgeCache(): Cache | null {
  try {
    if (typeof caches === 'undefined') return null;
    const cfCaches = caches as CacheStorage & {default?: Cache};
    return cfCaches.default ?? null;
  } catch {
    return null;
  }
}

async function getCachedOrEdge<T>(key: string, useEdgeCache: boolean): Promise<T | null> {
  const mem = getCached<T>(key);
  if (mem !== null) return mem;
  if (!useEdgeCache) return null;
  const edgeCache = getEdgeCache();
  if (!edgeCache) return null;
  try {
    const cacheUrl = `https://quant-cache.internal/v1/${encodeURIComponent(key)}`;
    const hit = await edgeCache.match(new Request(cacheUrl));
    if (!hit || !hit.ok) return null;
    const parsed = (await hit.json()) as T;
    setCached(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function setCachedAndEdge<T>(
  key: string,
  data: T,
  options?: {
    useEdgeCache?: boolean;
    ttlSeconds?: number;
    waitUntil?: (promise: Promise<unknown>) => void;
  },
): void {
  setCached(key, data);
  if (!options?.useEdgeCache) return;
  const edgeCache = getEdgeCache();
  if (!edgeCache) return;
  try {
    const ttl = options.ttlSeconds ?? 1800;
    const cacheUrl = `https://quant-cache.internal/v1/${encodeURIComponent(key)}`;
    const cacheResp = new Response(JSON.stringify(data), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttl}`,
      },
    });
    const putPromise = edgeCache.put(new Request(cacheUrl), cacheResp).catch(() => {});
    if (options.waitUntil) {
      options.waitUntil(putPromise);
    }
  } catch {
    // ignore edge cache write errors
  }
}

export interface ApiRuntimeOptions {
  /** Enable conservative subrequest chunking for Cloudflare Workers Free tier (50 subrequests limit) */
  subrequestSafe?: boolean;
  /** Optional Cloudflare Worker / Pages waitUntil hook for asynchronous Cache API writes */
  waitUntil?: (promise: Promise<unknown>) => void;
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), {status, headers});
}

export function parseKoreanNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[,원배%\s]/g, '')
    .replace(/,/g, '')
    .trim();
  if (!cleaned || cleaned === '-' || cleaned === 'N/A' || cleaned === 'null') {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function normalizeSymbolInput(raw: string): {
  queryId: string;
  isDomestic: boolean;
  isIndex: boolean;
  displayCode: string;
  currency: string;
} {
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();
  if (upper === '^KS11' || upper === 'KOSPI' || upper === 'KPI100' || upper === 'KPI200') {
    return {
      queryId: upper === '^KS11' ? 'KOSPI' : upper,
      isDomestic: true,
      isIndex: true,
      displayCode: upper === '^KS11' ? 'KOSPI' : upper,
      currency: 'KRW',
    };
  }
  if (upper === '^KQ11' || upper === 'KOSDAQ' || upper === 'KQ150') {
    return {
      queryId: upper === '^KQ11' ? 'KOSDAQ' : upper,
      isDomestic: true,
      isIndex: true,
      displayCode: upper === '^KQ11' ? 'KOSDAQ' : upper,
      currency: 'KRW',
    };
  }
  if (/^\d{6}\.(KS|KQ)$/i.test(trimmed)) {
    const code6 = trimmed.slice(0, 6);
    return {
      queryId: code6,
      isDomestic: true,
      isIndex: false,
      displayCode: code6,
      currency: 'KRW',
    };
  }
  if (/^\d{6}$/.test(trimmed)) {
    return {
      queryId: trimmed,
      isDomestic: true,
      isIndex: false,
      displayCode: trimmed,
      currency: 'KRW',
    };
  }
  if (trimmed.startsWith('.')) {
    return {
      queryId: upper,
      isDomestic: false,
      isIndex: true,
      displayCode: upper,
      currency: 'USD',
    };
  }
  // Preserve mixed-case foreign Reuters codes such as BRKb or BFb;
  // only uppercase if user entered an all-lowercase query (e.g. "nvda" or "aapl.o")
  const foreignId = trimmed === trimmed.toLowerCase() ? upper : trimmed;
  return {
    queryId: foreignId,
    isDomestic: false,
    isIndex: false,
    displayCode: foreignId,
    currency: 'USD',
  };
}

export function toYahooTicker(reutersCode: string): string {
  const rawBase = reutersCode.split('.')[0].trim();
  if (/^[A-Z]{1,5}[a-c]$/.test(rawBase)) {
    return `${rawBase.slice(0, -1)}-${rawBase.slice(-1).toUpperCase()}`;
  }
  return rawBase.replace(/_/g, '-').toUpperCase();
}

function computeDateWindow(range: string, interval: string): {start: string; end: string} {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const formatStamp = (d: Date, hhmm: string) =>
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${hhmm}`;

  const endD = new Date(now.getTime() + 2 * 86400 * 1000);
  const startD = new Date(now.getTime());

  const rangeDays: Record<string, number> = {
    '1mo': 35,
    '3mo': 95,
    '6mo': 190,
    '1y': 375,
    '2y': 740,
    '3y': 1105,
    '5y': 1840,
    '10y': 3665,
    max: 7300,
  };
  let days = rangeDays[range] ?? 740;
  if (interval === '60m') {
    days = Math.min(days, 180);
  }
  startD.setUTCDate(startD.getUTCDate() - days);

  return {
    start: formatStamp(startD, '0000'),
    end: formatStamp(endD, '2359'),
  };
}

function parseNaverTimestamp(raw: {
  localDate?: string;
  localDateTime?: string;
}): {time: number; dateLabel: string} | null {
  const dt = raw.localDateTime ?? raw.localDate;
  if (!dt || typeof dt !== 'string') return null;

  if (/^\d{14}$/.test(dt)) {
    const y = Number(dt.slice(0, 4));
    const m = Number(dt.slice(4, 6));
    const d = Number(dt.slice(6, 8));
    const hh = Number(dt.slice(8, 10));
    const mm = Number(dt.slice(10, 12));
    const time = Math.floor(Date.UTC(y, m - 1, d, hh, mm) / 1000);
    return {
      time,
      dateLabel: `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)} ${dt.slice(8, 10)}:${dt.slice(10, 12)}`,
    };
  }

  if (/^\d{8}$/.test(dt)) {
    const y = Number(dt.slice(0, 4));
    const m = Number(dt.slice(4, 6));
    const d = Number(dt.slice(6, 8));
    const time = Math.floor(Date.UTC(y, m - 1, d) / 1000);
    return {
      time,
      dateLabel: `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}`,
    };
  }
  return null;
}

async function fetchSiseJsonFallback(
  code: string,
  startYmd: string,
  endYmd: string,
  interval: string,
): Promise<NormalizedOHLCVBar[]> {
  const tf = interval === '1wk' ? 'week' : interval === '1mo' ? 'month' : 'day';
  const url = `https://api.finance.naver.com/siseJson.naver?symbol=${encodeURIComponent(code)}&requestType=1&startTime=${encodeURIComponent(startYmd)}&endTime=${encodeURIComponent(endYmd)}&timeframe=${encodeURIComponent(tf)}`;
  try {
    const resp = await fetch(url, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(6000),
    });
    if (!resp.ok) return [];
    const text = await resp.text();
    const jsonText = text.trim().replace(/'/g, '"');
    const rows = JSON.parse(jsonText) as Array<Array<string | number>>;
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const out: NormalizedOHLCVBar[] = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!Array.isArray(r) || r.length < 6) continue;
      const dStr = String(r[0]).trim();
      if (!/^\d{8}$/.test(dStr)) continue;
      const open = Number(r[1]);
      const high = Number(r[2]);
      const low = Number(r[3]);
      const close = Number(r[4]);
      const volume = Number(r[5]) || 0;
      if (!Number.isFinite(close) || close <= 0) continue;
      const y = Number(dStr.slice(0, 4));
      const m = Number(dStr.slice(4, 6));
      const d = Number(dStr.slice(6, 8));
      out.push({
        time: Math.floor(Date.UTC(y, m - 1, d) / 1000),
        dateLabel: `${dStr.slice(0, 4)}-${dStr.slice(4, 6)}-${dStr.slice(6, 8)}`,
        open: Number.isFinite(open) && open > 0 ? open : close,
        high: Number.isFinite(high) && high > 0 ? Math.max(high, open, close) : close,
        low: Number.isFinite(low) && low > 0 ? Math.min(low, open, close) : close,
        close,
        volume: Math.max(0, Math.round(volume)),
      });
    }
    return out;
  } catch {
    return [];
  }
}

interface OhlcvFetchOptions {
  subrequestSafe?: boolean;
  skipSupplement?: boolean;
  useEdgeCache?: boolean;
  waitUntil?: (promise: Promise<unknown>) => void;
}

async function fetchNaverOHLCV(
  rawSymbol: string,
  range: string,
  interval: string,
  opts: OhlcvFetchOptions = {},
): Promise<{
  symbol: string;
  displayCode: string;
  name: string;
  currency: string;
  market: string;
  range: string;
  interval: string;
  bars: NormalizedOHLCVBar[];
} | null> {
  const norm = normalizeSymbolInput(rawSymbol);
  const cacheKey = `ohlcv:${norm.queryId}|${range}|${interval}`;
  const useEdgeCache = Boolean(opts.useEdgeCache);
  const subrequestSafe = Boolean(opts.subrequestSafe);
  const skipSupplement = Boolean(opts.skipSupplement);
  const cached = await getCachedOrEdge<{
    symbol: string;
    displayCode: string;
    name: string;
    currency: string;
    market: string;
    range: string;
    interval: string;
    bars: NormalizedOHLCVBar[];
  }>(cacheKey, useEdgeCache);
  if (cached) return cached;

  const {start, end} = computeDateWindow(range, interval);
  const tfPath =
    interval === '60m'
      ? 'minute60'
      : interval === '1wk'
        ? 'week'
        : interval === '1mo'
          ? 'month'
          : 'day';

  const marketKind = norm.isDomestic ? 'domestic' : 'foreign';
  const entityKind = norm.isIndex ? 'index' : 'item';

  const candidateIds = norm.isDomestic
    ? [norm.queryId]
    : norm.queryId.includes('.')
      ? [norm.queryId]
      : subrequestSafe
        ? [norm.queryId, `${norm.queryId}.O`]
        : [
            norm.queryId,
            `${norm.queryId}.O`,
            `${norm.queryId}.N`,
            `${norm.queryId}.A`,
            ...(/^[A-Z]{2,5}[A-C]$/.test(norm.queryId)
              ? [`${norm.queryId.slice(0, -1)}${norm.queryId.slice(-1).toLowerCase()}`]
              : []),
          ];

  let fetchCount = 0;
  const maxFetches = subrequestSafe ? 2 : 10;

  for (const candId of candidateIds) {
    if (fetchCount >= maxFetches) break;
    fetchCount++;
    const url = `https://api.stock.naver.com/chart/${marketKind}/${entityKind}/${encodeURIComponent(candId)}/${tfPath}?startDateTime=${start}&endDateTime=${end}`;
    try {
      const resp = await fetch(url, {
        headers: NAVER_HEADERS,
        signal: timeoutSignal(7000),
      });
      if (!resp.ok) continue;
      const rawList = (await resp.json()) as Array<{
        localDate?: string;
        localDateTime?: string;
        openPrice?: number;
        highPrice?: number;
        lowPrice?: number;
        closePrice?: number;
        currentPrice?: number;
        accumulatedTradingVolume?: number;
      }>;
      if (!Array.isArray(rawList) || rawList.length === 0) continue;

      let bars: NormalizedOHLCVBar[] = [];
      for (const item of rawList) {
        const tsInfo = parseNaverTimestamp(item);
        const close = Number(item.closePrice ?? item.currentPrice);
        if (!tsInfo || !Number.isFinite(close) || close <= 0) continue;
        const openRaw = Number(item.openPrice);
        const highRaw = Number(item.highPrice);
        const lowRaw = Number(item.lowPrice);
        const volRaw = Number(item.accumulatedTradingVolume);
        const open = Number.isFinite(openRaw) && openRaw > 0 ? openRaw : close;
        const high = Math.max(
          open,
          close,
          Number.isFinite(highRaw) && highRaw > 0 ? highRaw : close,
        );
        const low = Math.min(
          open,
          close,
          Number.isFinite(lowRaw) && lowRaw > 0 ? lowRaw : close,
        );
        bars.push({
          time: tsInfo.time,
          dateLabel: tsInfo.dateLabel,
          open,
          high,
          low,
          close,
          volume: Number.isFinite(volRaw) && volRaw >= 0 ? Math.round(volRaw) : 0,
        });
      }

      if (
        !subrequestSafe &&
        norm.isDomestic &&
        !norm.isIndex &&
        interval !== '60m' &&
        (range === '5y' || range === '10y' || range === 'max') &&
        bars.length < 300
      ) {
        fetchCount++;
        const siseBars = await fetchSiseJsonFallback(
          candId,
          start.slice(0, 8),
          end.slice(0, 8),
          interval,
        );
        if (siseBars.length > bars.length) {
          bars = siseBars;
        }
      }

      if (bars.length === 0) continue;

      bars.sort((a, b) => a.time - b.time);

      // For foreign stocks on 'max' range, Naver stops around 2010; prepend earlier split-adjusted bars from Yahoo Finance
      if (
        !skipSupplement &&
        fetchCount < maxFetches &&
        !norm.isDomestic &&
        !norm.isIndex &&
        interval !== '60m' &&
        range === 'max' &&
        bars.length > 0
      ) {
        fetchCount++;
        try {
          const earliestNaverTime = bars[0].time;
          const yfTicker = toYahooTicker(candId);
          const yfInterval =
            interval === '1wk' ? '1wk' : interval === '1mo' ? '1mo' : '1d';
          const yfUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yfTicker)}?range=30y&interval=${yfInterval}`;
          const yfResp = await fetch(yfUrl, {
            headers: NAVER_HEADERS,
            signal: timeoutSignal(7000),
          });
          if (yfResp.ok) {
            const yfJson = (await yfResp.json()) as {
              chart?: {
                result?: Array<{
                  timestamp?: number[];
                  indicators?: {
                    quote?: Array<{
                      open?: Array<number | null>;
                      high?: Array<number | null>;
                      low?: Array<number | null>;
                      close?: Array<number | null>;
                      volume?: Array<number | null>;
                    }>;
                  };
                }>;
              };
            };
            const res0 = yfJson.chart?.result?.[0];
            const tsList = res0?.timestamp ?? [];
            const q0 = res0?.indicators?.quote?.[0];
            if (tsList.length > 0 && q0?.close) {
              const extraBars: NormalizedOHLCVBar[] = [];
              for (let i = 0; i < tsList.length; i++) {
                const rawTs = tsList[i];
                const c = q0.close[i];
                if (!rawTs || c === null || c === undefined || !Number.isFinite(c) || c <= 0) {
                  continue;
                }
                const d = new Date(rawTs * 1000);
                const y = d.getUTCFullYear();
                const m = d.getUTCMonth() + 1;
                const day = d.getUTCDate();
                const utcDaySec = Math.floor(Date.UTC(y, m - 1, day) / 1000);
                if (utcDaySec >= earliestNaverTime) continue;
                const oRaw = q0.open?.[i];
                const hRaw = q0.high?.[i];
                const lRaw = q0.low?.[i];
                const vRaw = q0.volume?.[i];
                const open =
                  oRaw !== null && oRaw !== undefined && Number.isFinite(oRaw) && oRaw > 0
                    ? Number(oRaw.toFixed(4))
                    : Number(c.toFixed(4));
                const close = Number(c.toFixed(4));
                const high = Math.max(
                  open,
                  close,
                  hRaw !== null && hRaw !== undefined && Number.isFinite(hRaw)
                    ? Number(hRaw.toFixed(4))
                    : close,
                );
                const low = Math.min(
                  open,
                  close,
                  lRaw !== null && lRaw !== undefined && Number.isFinite(lRaw) && lRaw > 0
                    ? Number(lRaw.toFixed(4))
                    : close,
                );
                extraBars.push({
                  time: utcDaySec,
                  dateLabel: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
                  open,
                  high,
                  low,
                  close,
                  volume:
                    vRaw !== null && vRaw !== undefined && Number.isFinite(vRaw) && vRaw >= 0
                      ? Math.round(vRaw)
                      : 0,
                });
              }
              if (extraBars.length > 0) {
                bars = [...extraBars, ...bars];
                bars.sort((a, b) => a.time - b.time);
              }
            }
          }
        } catch {
          // keep Naver bars if Yahoo supplement fails
        }
      }

      const deduped: NormalizedOHLCVBar[] = [];
      for (const b of bars) {
        if (deduped.length > 0 && deduped[deduped.length - 1].time === b.time) {
          deduped[deduped.length - 1] = b;
        } else {
          deduped.push(b);
        }
      }

      const result = {
        symbol: candId,
        displayCode: candId,
        name: candId,
        currency: norm.currency,
        market: norm.isDomestic ? 'KRX' : 'US/Global',
        range,
        interval,
        bars: deduped,
      };
      setCachedAndEdge(cacheKey, result, {
        useEdgeCache,
        ttlSeconds: range === 'max' ? 1800 : 600,
        waitUntil: opts.waitUntil,
      });
      return result;
    } catch {
      continue;
    }
  }

  if (!subrequestSafe && norm.isDomestic && !norm.isIndex && interval !== '60m') {
    const siseBars = await fetchSiseJsonFallback(
      norm.queryId,
      start.slice(0, 8),
      end.slice(0, 8),
      interval,
    );
    if (siseBars.length > 0) {
      const result = {
        symbol: norm.queryId,
        displayCode: norm.queryId,
        name: norm.queryId,
        currency: 'KRW',
        market: 'KRX',
        range,
        interval,
        bars: siseBars,
      };
      setCachedAndEdge(cacheKey, result, {
        useEdgeCache,
        ttlSeconds: range === 'max' ? 1800 : 600,
        waitUntil: opts.waitUntil,
      });
      return result;
    }
  }

  return null;
}

async function fetchNaverStockName(
  symbol: string,
  isDomestic: boolean,
): Promise<{name: string; market: string} | null> {
  try {
    if (isDomestic) {
      if (symbol === 'KOSPI' || symbol === 'KOSDAQ') {
        return {name: symbol === 'KOSPI' ? '코스피 지수' : '코스닥 지수', market: 'KRX'};
      }
      const resp = await fetch(
        `https://m.stock.naver.com/api/stock/${encodeURIComponent(symbol)}/basic`,
        {headers: NAVER_HEADERS, signal: timeoutSignal(4000)},
      );
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        stockName?: string;
        stockExchangeName?: string;
      };
      if (data.stockName) {
        return {
          name: data.stockName,
          market: data.stockExchangeName || 'KRX',
        };
      }
    } else {
      const resp = await fetch(
        `https://api.stock.naver.com/stock/${encodeURIComponent(symbol)}/basic`,
        {headers: NAVER_HEADERS, signal: timeoutSignal(4000)},
      );
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        stockName?: string;
        stockNameEng?: string;
        stockExchangeName?: string;
      };
      if (data.stockName || data.stockNameEng) {
        return {
          name: data.stockName || data.stockNameEng || symbol,
          market: data.stockExchangeName || 'US',
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchKrMarketList(
  forceRefresh: boolean,
  marketFilter: 'ALL' | 'KOSPI' | 'KOSDAQ' = 'ALL',
  maxPagesPerMarket = 35,
): Promise<{
  totalCount: number;
  updatedAt: string;
  items: KrMarketStockItem[];
}> {
  const cacheKey = `kr-market-list:${marketFilter}:${maxPagesPerMarket}`;
  if (!forceRefresh) {
    const cached = getCached<{
      totalCount: number;
      updatedAt: string;
      items: KrMarketStockItem[];
    }>(cacheKey);
    if (cached) return cached;
  }

  const fetchMarket = async (market: 'KOSPI' | 'KOSDAQ'): Promise<KrMarketStockItem[]> => {
    const pageSize = 100;
    const firstUrl = `https://m.stock.naver.com/api/stocks/marketValue/${market}?page=1&pageSize=${pageSize}`;
    const firstResp = await fetch(firstUrl, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(8000),
    });
    if (!firstResp.ok) return [];
    const firstJson = (await firstResp.json()) as {
      totalCount?: number;
      stocks?: Array<{
        itemCode?: string;
        stockName?: string;
        stockEndType?: string;
        closePriceRaw?: string;
        closePrice?: string;
        fluctuationsRatio?: string;
        accumulatedTradingVolumeRaw?: string;
        accumulatedTradingValueRaw?: string;
        marketValueRaw?: string;
        tradeStopType?: {name?: string; code?: string};
      }>;
    };

    const totalCount = Number(firstJson.totalCount) || 0;
    const totalPages = Math.min(maxPagesPerMarket, Math.max(1, Math.ceil(totalCount / pageSize)));
    const allRaw = [...(firstJson.stocks ?? [])];

    const pageNumbers: number[] = [];
    for (let p = 2; p <= totalPages; p++) pageNumbers.push(p);

    const concurrency = 8;
    let idx = 0;
    const workers = Array.from({length: Math.min(concurrency, pageNumbers.length)}, async () => {
      while (idx < pageNumbers.length) {
        const page = pageNumbers[idx++];
        try {
          const r = await fetch(
            `https://m.stock.naver.com/api/stocks/marketValue/${market}?page=${page}&pageSize=${pageSize}`,
            {headers: NAVER_HEADERS, signal: timeoutSignal(7000)},
          );
          if (!r.ok) continue;
          const j = (await r.json()) as {stocks?: typeof allRaw};
          if (Array.isArray(j.stocks)) allRaw.push(...j.stocks);
        } catch {
          // continue remaining pages
        }
      }
    });
    await Promise.all(workers);

    const out: KrMarketStockItem[] = [];
    const seen = new Set<string>();
    for (const s of allRaw) {
      if (
        (s.stockEndType !== 'stock' && s.stockEndType !== 'etf') ||
        !s.itemCode ||
        !s.stockName
      ) {
        continue;
      }
      if (seen.has(s.itemCode)) continue;
      seen.add(s.itemCode);

      const closePrice = parseKoreanNumber(s.closePriceRaw ?? s.closePrice) ?? 0;
      if (closePrice <= 0) continue;
      const changePct = parseKoreanNumber(s.fluctuationsRatio) ?? 0;
      const volume = parseKoreanNumber(s.accumulatedTradingVolumeRaw) ?? 0;
      const tradingValueWon = parseKoreanNumber(s.accumulatedTradingValueRaw) ?? 0;
      const marketCapWon = parseKoreanNumber(s.marketValueRaw) ?? 0;
      const tradeStop =
        s.tradeStopType?.name !== undefined &&
        s.tradeStopType.name !== 'TRADING' &&
        s.tradeStopType.code !== '1';

      out.push({
        symbol: s.itemCode,
        name: s.stockName,
        market,
        stockEndType: s.stockEndType === 'etf' ? 'etf' : 'stock',
        closePrice,
        changePct,
        volume,
        tradingValueEok: Math.round(tradingValueWon / 100_000_000),
        marketCapEok: Math.round(marketCapWon / 100_000_000),
        tradeStop,
      });
    }
    return out;
  };

  let items: KrMarketStockItem[];
  if (marketFilter === 'KOSPI') {
    items = await fetchMarket('KOSPI');
  } else if (marketFilter === 'KOSDAQ') {
    items = await fetchMarket('KOSDAQ');
  } else {
    const [kospi, kosdaq] = await Promise.all([fetchMarket('KOSPI'), fetchMarket('KOSDAQ')]);
    items = [...kospi, ...kosdaq];
  }
  items.sort((a, b) => b.marketCapEok - a.marketCapEok);
  const payload = {
    totalCount: items.length,
    updatedAt: new Date().toISOString(),
    items,
  };
  setCached(cacheKey, payload);
  return payload;
}

function mapYahooExchangeToUsMarket(rawEx?: string): 'NASDAQ' | 'NYSE' | 'AMEX' {
  const ex = (rawEx || '').toUpperCase();
  if (ex === 'NGM' || ex === 'NMS' || ex === 'NCM' || ex.includes('NAS')) return 'NASDAQ';
  if (ex === 'NYQ' || ex === 'NYS' || ex.includes('NYSE')) return 'NYSE';
  return 'AMEX';
}

const US_PAGES_PER_PART = 35;

async function fetchUsMarketList(
  forceRefresh: boolean,
  partParam: number | 'all' = 'all',
  subrequestSafe = false,
): Promise<{
  totalCount: number;
  totalStockPages: number;
  part: number | 'all';
  hasMoreParts: boolean;
  updatedAt: string;
  items: UsMarketStockItem[];
}> {
  const effectivePart: number | 'all' =
    partParam === 'all' && subrequestSafe ? 1 : partParam;
  const cacheKey = `us-market-list:${effectivePart}`;
  if (!forceRefresh) {
    const cached = getCached<{
      totalCount: number;
      totalStockPages: number;
      part: number | 'all';
      hasMoreParts: boolean;
      updatedAt: string;
      items: UsMarketStockItem[];
    }>(cacheKey);
    if (cached) return cached;
  }

  type RawUsStock = {
    reutersCode?: string;
    symbolCode?: string;
    stockName?: string;
    stockNameEng?: string;
    stockEndType?: string;
    stockExchangeType?: {name?: string};
    closePriceRaw?: string;
    closePrice?: string;
    fluctuationsRatioRaw?: string;
    fluctuationsRatio?: string;
    accumulatedTradingVolumeRaw?: string;
    accumulatedTradingValueRaw?: string;
    marketValueRaw?: string;
    tradeStopType?: {name?: string; code?: string};
  };

  const fetchUsStocksSegment = async (): Promise<{
    stocks: UsMarketStockItem[];
    totalStockPages: number;
    hasMoreParts: boolean;
  }> => {
    const pageSize = 100;
    const startPage =
      effectivePart === 'all' ? 1 : (effectivePart - 1) * US_PAGES_PER_PART + 1;
    const firstUrl = `https://api.stock.naver.com/stock/nation/USA/marketValue?page=${startPage}&pageSize=${pageSize}`;
    const firstResp = await fetch(firstUrl, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(9000),
    });
    if (!firstResp.ok) {
      return {stocks: [], totalStockPages: 0, hasMoreParts: false};
    }
    const firstJson = (await firstResp.json()) as {
      totalCount?: number;
      stocks?: RawUsStock[];
    };

    const totalCount = Number(firstJson.totalCount) || 0;
    const totalStockPages = Math.min(90, Math.max(1, Math.ceil(totalCount / pageSize)));
    const endPage =
      effectivePart === 'all'
        ? totalStockPages
        : Math.min(totalStockPages, startPage + US_PAGES_PER_PART - 1);
    const hasMoreParts = effectivePart !== 'all' && endPage < totalStockPages;

    const allRaw = [...(firstJson.stocks ?? [])];
    const pageNumbers: number[] = [];
    for (let p = startPage + 1; p <= endPage; p++) pageNumbers.push(p);

    const concurrency = 12;
    let idx = 0;
    const workers = Array.from({length: Math.min(concurrency, pageNumbers.length)}, async () => {
      while (idx < pageNumbers.length) {
        const page = pageNumbers[idx++];
        try {
          const r = await fetch(
            `https://api.stock.naver.com/stock/nation/USA/marketValue?page=${page}&pageSize=${pageSize}`,
            {headers: NAVER_HEADERS, signal: timeoutSignal(8000)},
          );
          if (!r.ok) continue;
          const j = (await r.json()) as {stocks?: RawUsStock[]};
          if (Array.isArray(j.stocks)) allRaw.push(...j.stocks);
        } catch {
          // continue remaining pages
        }
      }
    });
    await Promise.all(workers);

    const out: UsMarketStockItem[] = [];
    const seen = new Set<string>();
    for (const s of allRaw) {
      const sym = (s.reutersCode || s.symbolCode || '').trim();
      if (!sym || seen.has(sym)) continue;
      seen.add(sym);

      const closePrice = parseKoreanNumber(s.closePriceRaw ?? s.closePrice) ?? 0;
      if (closePrice <= 0) continue;

      const rawEx = (s.stockExchangeType?.name || '').toUpperCase();
      const market: 'NASDAQ' | 'NYSE' | 'AMEX' =
        rawEx === 'NASDAQ' ? 'NASDAQ' : rawEx === 'AMEX' ? 'AMEX' : 'NYSE';
      const changePct = parseKoreanNumber(s.fluctuationsRatioRaw ?? s.fluctuationsRatio) ?? 0;
      const volume = parseKoreanNumber(s.accumulatedTradingVolumeRaw) ?? 0;
      const tradingValueUsd = parseKoreanNumber(s.accumulatedTradingValueRaw) ?? 0;
      const marketCapUsd = parseKoreanNumber(s.marketValueRaw) ?? 0;
      const tradeStop =
        s.tradeStopType?.name !== undefined &&
        s.tradeStopType.name !== 'TRADING' &&
        s.tradeStopType.code !== '1';

      out.push({
        symbol: sym,
        displayCode: (s.symbolCode || sym.split('.')[0]).trim(),
        name: (s.stockName || s.stockNameEng || sym).trim(),
        englishName: (s.stockNameEng || s.stockName || sym).trim(),
        market,
        stockEndType: s.stockEndType === 'etf' ? 'etf' : 'stock',
        closePrice,
        changePct,
        volume,
        tradingValueMillionUsd: Math.round(tradingValueUsd / 1_000_000),
        marketCapMillionUsd: Math.round(marketCapUsd / 1_000_000),
        tradeStop,
      });
    }
    return {stocks: out, totalStockPages, hasMoreParts};
  };

  const fetchUsEtfs = async (): Promise<UsMarketStockItem[]> => {
    const [yahooJson, nasdaqJson] = await Promise.all([
      fetch(
        'https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds=top_etfs_us&count=250&offset=0',
        {headers: NAVER_HEADERS, signal: timeoutSignal(8000)},
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(
        'https://api.nasdaq.com/api/screener/etf?tableonly=true&limit=6500&offset=0&download=true',
        {headers: NAVER_HEADERS, signal: timeoutSignal(9000)},
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    const etfMap = new Map<string, UsMarketStockItem>();
    const yahooQuotes = (yahooJson?.finance?.result?.[0]?.quotes ?? []) as Array<{
      symbol?: string;
      shortName?: string;
      longName?: string;
      exchange?: string;
      netAssets?: number;
      regularMarketPrice?: number;
      regularMarketChangePercent?: number;
      regularMarketVolume?: number;
    }>;

    for (const q of yahooQuotes) {
      const sym = (q.symbol || '').trim().toUpperCase();
      if (!sym || !SYMBOL_REGEX.test(sym)) continue;
      const price =
        typeof q.regularMarketPrice === 'number' && q.regularMarketPrice > 0
          ? q.regularMarketPrice
          : 0;
      if (price <= 0) continue;
      const vol =
        typeof q.regularMarketVolume === 'number' && q.regularMarketVolume >= 0
          ? q.regularMarketVolume
          : 0;
      const aum = typeof q.netAssets === 'number' && q.netAssets > 0 ? q.netAssets : 0;
      const chgPct =
        typeof q.regularMarketChangePercent === 'number' ? q.regularMarketChangePercent : 0;
      const title = (q.shortName || q.longName || sym).trim();

      etfMap.set(sym, {
        symbol: sym,
        displayCode: sym,
        name: title,
        englishName: title,
        market: mapYahooExchangeToUsMarket(q.exchange),
        stockEndType: 'etf',
        closePrice: Number(price.toFixed(2)),
        changePct: Number(chgPct.toFixed(2)),
        volume: Math.round(vol),
        tradingValueMillionUsd: Math.round((price * vol) / 1_000_000),
        marketCapMillionUsd: Math.round(aum / 1_000_000),
        tradeStop: false,
      });
    }

    const nasdaqRows = (nasdaqJson?.data?.data?.rows ?? []) as Array<{
      symbol?: string;
      companyName?: string;
      lastSalePrice?: string;
      percentageChange?: string;
    }>;

    for (const row of nasdaqRows) {
      const sym = (row.symbol || '').trim().toUpperCase();
      if (!sym || !SYMBOL_REGEX.test(sym) || etfMap.has(sym)) continue;
      const price = parseKoreanNumber(String(row.lastSalePrice || '').replace('$', '')) ?? 0;
      if (price <= 0) continue;
      const chgPct = parseKoreanNumber(row.percentageChange) ?? 0;
      const title = (row.companyName || sym).trim();
      etfMap.set(sym, {
        symbol: sym,
        displayCode: sym,
        name: title,
        englishName: title,
        market: 'AMEX',
        stockEndType: 'etf',
        closePrice: Number(price.toFixed(2)),
        changePct: Number(chgPct.toFixed(2)),
        volume: 0,
        tradingValueMillionUsd: 0,
        marketCapMillionUsd: 0,
        tradeStop: false,
      });
    }

    return Array.from(etfMap.values());
  };

  const shouldIncludeEtfs = effectivePart === 'all' || effectivePart === 1;
  const [stockSegment, etfs] = await Promise.all([
    fetchUsStocksSegment(),
    shouldIncludeEtfs ? fetchUsEtfs() : Promise.resolve<UsMarketStockItem[]>([]),
  ]);

  const stockDisplaySet = new Set(
    stockSegment.stocks.map((s) => s.displayCode.toUpperCase()),
  );
  const uniqueEtfs = etfs.filter((e) => !stockDisplaySet.has(e.displayCode.toUpperCase()));

  const items = [...stockSegment.stocks, ...uniqueEtfs].sort(
    (a, b) => b.marketCapMillionUsd - a.marketCapMillionUsd,
  );
  const payload = {
    totalCount: items.length,
    totalStockPages: stockSegment.totalStockPages,
    part: effectivePart,
    hasMoreParts: stockSegment.hasMoreParts,
    updatedAt: new Date().toISOString(),
    items,
  };
  setCached(cacheKey, payload);
  return payload;
}

function periodKeyToEndDate(key: string): string {
  const digits = key.replace(/[^0-9]/g, '');
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  if (digits.length >= 6) {
    const y = Number(digits.slice(0, 4));
    const m = Number(digits.slice(4, 6));
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
  return '';
}

function parseWiseReportTable(
  cfJson: {YYMM?: string[]; DATA?: Array<{ACC_NM?: string; [k: string]: unknown}>} | null,
) {
  const map = new Map<
    string,
    {
      isConsensus: boolean;
      date: string;
      eps: number | null;
      bps: number | null;
      per: number | null;
      pbr: number | null;
      evEbitda: number | null;
      dps: number | null;
    }
  >();
  if (!cfJson || !Array.isArray(cfJson.YYMM) || !Array.isArray(cfJson.DATA)) {
    return map;
  }

  const colMeta = cfJson.YYMM.map((raw, idx) => {
    const clean = raw.replace(/<[^>]+>/g, ' ').trim();
    const match = clean.match(/(\d{4})\/(\d{2})/);
    if (!match) return null;
    const periodKey = `${match[1]}${match[2]}`;
    return {
      idx,
      dataKey: `DATA${idx + 1}`,
      periodKey,
      date: periodKeyToEndDate(periodKey),
      isConsensus: clean.includes('(E)'),
    };
  });

  const findRow = (startsWith: string) =>
    cfJson.DATA!.find((d) => (d.ACC_NM ?? '').trim().startsWith(startsWith));

  const epsRow = findRow('EPS＜당기＞') ?? findRow('EPS');
  const bpsRow = findRow('BPS＜당기＞') ?? findRow('BPS');
  const perRow = findRow('PER');
  const pbrRow = findRow('PBR');
  const evRow = findRow('EV/EBITDA');
  const dpsRow = findRow('현금DPS') ?? findRow('DPS');

  for (const col of colMeta) {
    if (!col) continue;
    const readVal = (row: typeof epsRow): number | null => {
      if (!row) return null;
      const v = row[col.dataKey];
      if (v === null || v === undefined) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    map.set(col.periodKey, {
      isConsensus: col.isConsensus,
      date: col.date,
      eps: readVal(epsRow),
      bps: readVal(bpsRow),
      per: readVal(perRow),
      pbr: readVal(pbrRow),
      evEbitda: readVal(evRow),
      dps: readVal(dpsRow),
    });
  }
  return map;
}

type WisePeriodRow = {
  isConsensus: boolean;
  date: string;
  revenue: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  roe: number | null;
  eps: number | null;
  bps: number | null;
  per: number | null;
  pbr: number | null;
  dividendYield: number | null;
  dps: number | null;
};

function parseWiseReportCF1001Html(html: string): Map<string, WisePeriodRow> {
  const map = new Map<string, WisePeriodRow>();
  if (!html || !html.includes('<tr')) return map;

  const trList: string[][] = [];
  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRegex.exec(html)) !== null) {
    const cells: string[] = [];
    const cellRegex = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(trMatch[1])) !== null) {
      cells.push(
        cellMatch[1]
          .replace(/&nbsp;/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      );
    }
    if (cells.length > 0) trList.push(cells);
  }

  let cols: Array<{idx: number; periodKey: string; date: string; isConsensus: boolean}> = [];
  for (const row of trList) {
    const found: typeof cols = [];
    row.forEach((cell, idx) => {
      const m = cell.match(/(\d{4})\/(\d{2})/);
      if (m) {
        const pk = `${m[1]}${m[2]}`;
        found.push({
          idx,
          periodKey: pk,
          date: periodKeyToEndDate(pk),
          isConsensus: cell.includes('(E)'),
        });
      }
    });
    if (found.length >= 4) {
      cols = found;
      break;
    }
  }
  if (cols.length === 0) return map;

  const findRow = (exactOrPrefix: string, fallbackPrefix?: string): string[] | undefined => {
    const exact = trList.find((r) => (r[0] ?? '').trim() === exactOrPrefix);
    if (exact) return exact;
    const pref = trList.find((r) => (r[0] ?? '').trim().startsWith(exactOrPrefix));
    if (pref) return pref;
    if (fallbackPrefix) {
      return trList.find((r) => (r[0] ?? '').trim().startsWith(fallbackPrefix));
    }
    return undefined;
  };

  const revRow = findRow('매출액');
  const opMainRow = findRow('영업이익');
  const opAnnRow = findRow('영업이익(발표기준)');
  const niDomRow = findRow('당기순이익(지배)', '지배주주순이익');
  const niRow = findRow('당기순이익');
  const roeRow = findRow('ROE(%)', 'ROE');
  const epsRow = findRow('EPS(원)', 'EPS');
  const bpsRow = findRow('BPS(원)', 'BPS');
  const perRow = findRow('PER(배)', 'PER');
  const pbrRow = findRow('PBR(배)', 'PBR');
  const dpsRow = findRow('현금DPS(원)', '현금DPS');
  const dyRow = findRow('현금배당수익률', '배당수익률');

  const sampleRow = epsRow ?? revRow ?? perRow;
  const shift = sampleRow && sampleRow.length === cols.length + 1 ? 1 : 0;

  for (let c = 0; c < cols.length; c++) {
    const col = cols[c];
    const cellIdx = shift === 1 ? c + 1 : col.idx;
    const read = (row?: string[]): number | null => {
      if (!row || cellIdx >= row.length) return null;
      return parseKoreanNumber(row[cellIdx]);
    };
    const opVal = read(opMainRow) ?? read(opAnnRow);
    const niVal = read(niDomRow) ?? read(niRow);
    map.set(col.periodKey, {
      isConsensus: col.isConsensus,
      date: col.date,
      revenue: read(revRow),
      operatingIncome: opVal,
      netIncome: niVal,
      roe: read(roeRow),
      eps: read(epsRow),
      bps: read(bpsRow),
      per: read(perRow),
      pbr: read(pbrRow),
      dividendYield: read(dyRow),
      dps: read(dpsRow),
    });
  }
  return map;
}

async function fetchDomesticFundamentals(code: string) {
  const [integResp, finAResp, finQResp, wiseHtmlResp, bandResp] = await Promise.all([
    fetch(`https://m.stock.naver.com/api/stock/${encodeURIComponent(code)}/integration`, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(7000),
    }).catch(() => null),
    fetch(`https://m.stock.naver.com/api/stock/${encodeURIComponent(code)}/finance/annual`, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(7000),
    }).catch(() => null),
    fetch(`https://m.stock.naver.com/api/stock/${encodeURIComponent(code)}/finance/quarter`, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(7000),
    }).catch(() => null),
    fetch(
      `https://navercomp.wisereport.co.kr/v2/company/c1040001.aspx?cmp_cd=${encodeURIComponent(code)}`,
      {headers: NAVER_HEADERS, signal: timeoutSignal(7000)},
    ).catch(() => null),
    fetch(
      `https://navercomp.wisereport.co.kr/v2/common/BandChart3.aspx?cmp_cd=${encodeURIComponent(code)}&gubun=0`,
      {headers: NAVER_HEADERS, signal: timeoutSignal(7000)},
    ).catch(() => null),
  ]);

  const integ = integResp && integResp.ok ? await integResp.json() : null;
  if (!integ) return null;

  const isEtfOrIndex =
    integ.stockEndType !== 'stock' || Boolean(integ.etfKeyIndicator);

  const infoMap = new Map<string, string>();
  for (const item of integ.totalInfos ?? []) {
    if (item?.code && item?.value !== undefined) {
      infoMap.set(String(item.code), String(item.value));
    }
  }

  const currentSnapshot = {
    price: parseKoreanNumber(infoMap.get('lastClosePrice')),
    per: parseKoreanNumber(infoMap.get('per')),
    eps: parseKoreanNumber(infoMap.get('eps')),
    forwardPer: parseKoreanNumber(infoMap.get('cnsPer')),
    forwardEps: parseKoreanNumber(infoMap.get('cnsEps')),
    pbr: parseKoreanNumber(infoMap.get('pbr')),
    bps: parseKoreanNumber(infoMap.get('bps')),
    dividendYield: parseKoreanNumber(infoMap.get('dividendYieldRatio')),
    dps: parseKoreanNumber(infoMap.get('dividend')),
    targetPrice: parseKoreanNumber(integ.consensusInfo?.priceTargetMean),
    recommMean: parseKoreanNumber(integ.consensusInfo?.recommMean),
  };

  if (isEtfOrIndex) {
    return {
      symbol: code,
      market: 'KR' as const,
      name: integ.stockName || code,
      currency: 'KRW',
      isEtfOrIndex: true,
      message: `${integ.stockName || code}는 ETF/ETN 또는 지수 상품이므로 PER·PBR 재무 밸류에이션 밴드를 제공하지 않습니다.`,
      currentSnapshot,
      officialMultiples: {per: [], pbr: []},
      monthlySeries: [],
      annual: [],
      quarterly: [],
    };
  }

  let wiseAnnual = new Map<
    string,
    ReturnType<typeof parseWiseReportTable> extends Map<string, infer V> ? V : never
  >();
  let wiseQuarter = new Map<
    string,
    ReturnType<typeof parseWiseReportTable> extends Map<string, infer V> ? V : never
  >();
  let wiseAnnualFull = new Map<string, WisePeriodRow>();

  if (wiseHtmlResp && wiseHtmlResp.ok) {
    const html = await wiseHtmlResp.text();
    const encMatch = html.match(/encparam\s*[:=]\s*['"]([^'"]+)['"]/i);
    if (encMatch?.[1]) {
      const enc = encodeURIComponent(encMatch[1]);
      const wiseHdr = {
        ...NAVER_HEADERS,
        Referer: `https://navercomp.wisereport.co.kr/v2/company/c1040001.aspx?cmp_cd=${code}`,
        'X-Requested-With': 'XMLHttpRequest',
      };
      const [cf1001Html, cfA, cfQ] = await Promise.all([
        fetch(
          `https://navercomp.wisereport.co.kr/v2/company/ajax/cF1001.aspx?cmp_cd=${encodeURIComponent(code)}&fin_typ=0&freq_typ=Y&encparam=${enc}`,
          {headers: wiseHdr, signal: timeoutSignal(7000)},
        )
          .then((r) => (r.ok ? r.text() : ''))
          .catch(() => ''),
        fetch(
          `https://navercomp.wisereport.co.kr/v2/company/cF4002.aspx?cmp_cd=${encodeURIComponent(code)}&frq=0&rpt=5&finGubun=MAIN&frqTyp=0&cn=&encparam=${enc}`,
          {headers: wiseHdr, signal: timeoutSignal(7000)},
        )
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(
          `https://navercomp.wisereport.co.kr/v2/company/cF4002.aspx?cmp_cd=${encodeURIComponent(code)}&frq=1&rpt=5&finGubun=MAIN&frqTyp=1&cn=&encparam=${enc}`,
          {headers: wiseHdr, signal: timeoutSignal(7000)},
        )
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      wiseAnnualFull = parseWiseReportCF1001Html(cf1001Html);
      wiseAnnual = parseWiseReportTable(cfA);
      wiseQuarter = parseWiseReportTable(cfQ);
    }
  }

  const parseNaverFinance = (
    finJson: {
      financeInfo?: {
        trTitleList?: Array<{key?: string; title?: string; isConsensus?: string}>;
        rowList?: Array<{
          title?: string;
          columns?: Record<string, {value?: string}>;
        }>;
      };
    } | null,
    wiseMap: typeof wiseAnnual,
    fullMap?: typeof wiseAnnualFull,
  ) => {
    const keysSet = new Set<string>();
    const finInfo = finJson?.financeInfo;
    for (const t of finInfo?.trTitleList ?? []) {
      if (t.key) keysSet.add(t.key.replace(/[^0-9]/g, '').slice(0, 6));
    }
    for (const k of wiseMap.keys()) keysSet.add(k);
    if (fullMap) {
      for (const k of fullMap.keys()) keysSet.add(k);
    }
    const sortedKeys = Array.from(keysSet)
      .filter((k) => k.length === 6)
      .sort();

    const getRowVal = (rowTitle: string, k: string): number | null => {
      const row = finInfo?.rowList?.find((r) => (r.title ?? '').trim() === rowTitle);
      if (!row?.columns) return null;
      return parseKoreanNumber(row.columns[k]?.value);
    };

    return sortedKeys.map((k) => {
      const meta = finInfo?.trTitleList?.find(
        (t) => t.key?.replace(/[^0-9]/g, '').slice(0, 6) === k,
      );
      const wise = wiseMap.get(k);
      const full = fullMap?.get(k);
      return {
        periodKey: `${k.slice(0, 4)}.${k.slice(4, 6)}`,
        date: periodKeyToEndDate(k),
        isConsensus:
          meta?.isConsensus === 'Y' ||
          Boolean(wise?.isConsensus) ||
          Boolean(full?.isConsensus),
        revenue: getRowVal('매출액', k) ?? full?.revenue ?? null,
        operatingIncome: getRowVal('영업이익', k) ?? full?.operatingIncome ?? null,
        netIncome:
          getRowVal('지배주주순이익', k) ??
          getRowVal('당기순이익', k) ??
          full?.netIncome ??
          null,
        roe: getRowVal('ROE', k) ?? full?.roe ?? null,
        eps: wise?.eps ?? full?.eps ?? getRowVal('EPS', k),
        bps: wise?.bps ?? full?.bps ?? getRowVal('BPS', k),
        per: wise?.per ?? full?.per ?? getRowVal('PER', k),
        pbr: wise?.pbr ?? full?.pbr ?? getRowVal('PBR', k),
        evEbitda: wise?.evEbitda ?? null,
        dividendYield:
          getRowVal('시가배당률', k) ??
          getRowVal('배당수익률', k) ??
          full?.dividendYield ??
          null,
        dps: wise?.dps ?? full?.dps ?? getRowVal('주당배당금', k),
      };
    });
  };

  const finA = finAResp && finAResp.ok ? await finAResp.json() : null;
  const finQ = finQResp && finQResp.ok ? await finQResp.json() : null;
  const annual = parseNaverFinance(finA, wiseAnnual, wiseAnnualFull);
  const quarterly = parseNaverFinance(finQ, wiseQuarter);

  let perMultiples: number[] = [];
  let pbrMultiples: number[] = [];
  const monthlySeries: Array<{
    date: string;
    timestamp: number;
    isFuture: boolean;
    price: number | null;
    impliedEps: number | null;
    impliedBps: number | null;
  }> = [];

  if (bandResp && bandResp.ok) {
    const bandJson = (await bandResp.json()) as {
      bandChart1?: {
        name?: Record<string, string>;
        price?: Array<{x: number; y: number | null}>;
        val1?: Array<{x: number; y: number | null}>;
        val2?: Array<{x: number; y: number | null}>;
        val3?: Array<{x: number; y: number | null}>;
        val4?: Array<{x: number; y: number | null}>;
      };
      bandChart2?: {
        name?: Record<string, string>;
        price?: Array<{x: number; y: number | null}>;
        val1?: Array<{x: number; y: number | null}>;
        val2?: Array<{x: number; y: number | null}>;
        val3?: Array<{x: number; y: number | null}>;
        val4?: Array<{x: number; y: number | null}>;
      };
    };

    const parseMults = (nameObj?: Record<string, string>) => {
      if (!nameObj) return [];
      return ['VAL4', 'VAL3', 'VAL2', 'VAL1']
        .map((k) => parseKoreanNumber(nameObj[k]))
        .filter((n): n is number => n !== null && n > 0)
        .sort((a, b) => a - b);
    };

    const b1 = bandJson.bandChart1;
    const b2 = bandJson.bandChart2;
    perMultiples = parseMults(b1?.name);
    pbrMultiples = parseMults(b2?.name);

    const resolveImplied = (chart: typeof b1, idx: number): number | null => {
      if (!chart?.name) return null;
      const keys = ['val1', 'val2', 'val3', 'val4'] as const;
      const nameKeys = ['VAL1', 'VAL2', 'VAL3', 'VAL4'] as const;
      const estimates: number[] = [];
      for (let k = 0; k < 4; k++) {
        const mult = parseKoreanNumber(chart.name[nameKeys[k]]);
        const pt = chart[keys[k]]?.[idx];
        if (mult && mult > 0 && pt && pt.y !== null && Number.isFinite(pt.y)) {
          estimates.push(pt.y / mult);
        }
      }
      if (estimates.length === 0) return null;
      return estimates.reduce((a, b) => a + b, 0) / estimates.length;
    };

    const len = Math.max(b1?.price?.length ?? 0, b2?.price?.length ?? 0);
    for (let i = 0; i < len; i++) {
      const pt1 = b1?.price?.[i];
      const pt2 = b2?.price?.[i];
      const ms = pt1?.x ?? pt2?.x;
      if (!ms || !Number.isFinite(ms)) continue;
      const d = new Date(ms);
      const ymd = d.toISOString().slice(0, 10);
      const price = pt1?.y ?? pt2?.y ?? null;
      const impliedEps = resolveImplied(b1, i);
      const impliedBps = resolveImplied(b2, i);
      monthlySeries.push({
        date: ymd,
        timestamp: Math.floor(ms / 1000),
        isFuture: price === null,
        price,
        impliedEps,
        impliedBps,
      });
    }
  }

  return {
    symbol: code,
    market: 'KR' as const,
    name: integ.stockName || code,
    currency: 'KRW',
    isEtfOrIndex: false,
    currentSnapshot,
    officialMultiples: {
      per: perMultiples,
      pbr: pbrMultiples,
    },
    monthlySeries,
    annual,
    quarterly,
  };
}

async function getWiseEncparam(
  forceRefresh = false,
  opts: {useEdgeCache?: boolean; waitUntil?: (promise: Promise<unknown>) => void} = {},
): Promise<string | null> {
  const cacheKey = 'wise:encparam';
  const useEdgeCache = Boolean(opts.useEdgeCache);
  if (!forceRefresh) {
    const cached = await getCachedOrEdge<string>(cacheKey, useEdgeCache);
    if (cached) return cached;
  }
  try {
    const resp = await fetch(
      'https://navercomp.wisereport.co.kr/v2/company/c1040001.aspx?cmp_cd=005930',
      {headers: NAVER_HEADERS, signal: timeoutSignal(7000)},
    );
    if (!resp.ok) return null;
    const html = await resp.text();
    const m = html.match(/encparam\s*[:=]\s*['"]([^'"]+)['"]/i);
    if (m?.[1]) {
      setCachedAndEdge(cacheKey, m[1], {
        useEdgeCache,
        ttlSeconds: 1800,
        waitUntil: opts.waitUntil,
      });
      return m[1];
    }
  } catch {
    // ignore
  }
  return null;
}

export function empiricalMidRankPercentile(values: number[], target: number): number | null {
  if (values.length === 0 || !Number.isFinite(target) || target <= 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  const lower = lo;
  lo = lower;
  hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  const upper = lo;
  const midRank = lower + 0.5 * (upper - lower);
  return Math.max(0, Math.min(100, (midRank / n) * 100));
}

function computeKrAnnualPercentileForSeries(
  bars: NormalizedOHLCVBar[],
  anchors: Array<{ts: number; val: number}>,
): {pct: number | null; mult: number | null} {
  if (bars.length === 0 || anchors.length === 0) return {pct: null, mult: null};

  const dailyCount = bars.length;
  const mapTsToBarIndex = (ts: number): number => {
    if (dailyCount <= 1) return 0;
    if (ts <= bars[0].time) {
      return (ts - bars[0].time) / 86400;
    }
    if (ts >= bars[dailyCount - 1].time) {
      return dailyCount - 1 + (ts - bars[dailyCount - 1].time) / 86400;
    }
    let lo = 0;
    let hi = dailyCount - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= ts) lo = mid;
      else hi = mid - 1;
    }
    const next = Math.min(dailyCount - 1, lo + 1);
    const span = bars[next].time - bars[lo].time;
    if (span <= 0) return lo;
    return lo + (ts - bars[lo].time) / span;
  };

  const indexed = anchors.map((a) => ({...a, barIdx: mapTsToBarIndex(a.ts)}));
  const firstTs = indexed[0].ts;

  const resolveAt = (barIdx: number, ts: number): number | null => {
    if (ts < firstTs - 370 * 86400) return null;
    if (indexed.length === 1) return indexed[0].val > 0 ? indexed[0].val : null;
    if (barIdx <= indexed[0].barIdx) return indexed[0].val > 0 ? indexed[0].val : null;
    const last = indexed[indexed.length - 1];
    if (barIdx >= last.barIdx) return last.val > 0 ? last.val : null;
    let lo = 0;
    let hi = indexed.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (indexed[mid].barIdx <= barIdx) lo = mid;
      else hi = mid;
    }
    const a0 = indexed[lo];
    const a1 = indexed[lo + 1];
    if (a0.val <= 0 || a1.val <= 0) return null;
    const span = a1.barIdx - a0.barIdx;
    if (span <= 1e-6) return a1.val;
    const w = Math.max(0, Math.min(1, (barIdx - a0.barIdx) / span));
    return a0.val * (1 - w) + a1.val * w;
  };

  const multiples: number[] = [];
  let latestMult: number | null = null;
  for (let i = 0; i < bars.length; i++) {
    const metric = resolveAt(i, bars[i].time);
    if (metric !== null && metric > 0 && bars[i].close > 0) {
      const m = bars[i].close / metric;
      if (Number.isFinite(m) && m > 0) {
        multiples.push(m);
        latestMult = m;
      }
    }
  }
  if (multiples.length === 0 || latestMult === null) {
    return {pct: null, mult: null};
  }
  return {
    pct: empiricalMidRankPercentile(multiples, latestMult),
    mult: latestMult,
  };
}

async function fetchFastKrValuationPercentile(
  code: string,
  encparam: string | null,
  opts: {
    subrequestSafe?: boolean;
    useEdgeCache?: boolean;
    waitUntil?: (promise: Promise<unknown>) => void;
  } = {},
): Promise<KrValuationPercentileItem> {
  const cacheKey = `kr-val-pct:${code}`;
  const useEdgeCache = Boolean(opts.useEdgeCache);
  const subrequestSafe = Boolean(opts.subrequestSafe);
  const cached = await getCachedOrEdge<KrValuationPercentileItem>(cacheKey, useEdgeCache);
  if (cached) return cached;

  const empty: KrValuationPercentileItem = {
    perPct: null,
    perMult: null,
    pbrPct: null,
    pbrMult: null,
    annualCount: 0,
    annualSpan: '',
    prevEps: null,
    estEps: null,
    epsGrowthPct: null,
    epsStatus: 'NO_DATA',
  };

  try {
    let symbolFetchCount = 0;
    const maxSymbolFetches = subrequestSafe ? 3 : 10;

    const [ohlcvMax, cfHtml] = await Promise.all([
      fetchNaverOHLCV(code, 'max', '1d', {
        subrequestSafe,
        skipSupplement: subrequestSafe,
        useEdgeCache,
        waitUntil: opts.waitUntil,
      }),
      encparam && symbolFetchCount < maxSymbolFetches
        ? (() => {
            symbolFetchCount++;
            return fetch(
              `https://navercomp.wisereport.co.kr/v2/company/ajax/cF1001.aspx?cmp_cd=${encodeURIComponent(code)}&fin_typ=0&freq_typ=Y&encparam=${encodeURIComponent(encparam)}`,
              {
                headers: {
                  ...NAVER_HEADERS,
                  Referer: `https://navercomp.wisereport.co.kr/v2/company/c1040001.aspx?cmp_cd=${code}`,
                  'X-Requested-With': 'XMLHttpRequest',
                },
                signal: timeoutSignal(6500),
              },
            )
              .then((r) => (r.ok ? r.text() : ''))
              .catch(() => '');
          })()
        : Promise.resolve(''),
    ]);

    // Reserve 1 slot for fetchNaverOHLCV above so total per symbol stays <= maxSymbolFetches
    symbolFetchCount += 1;

    const wiseMap = parseWiseReportCF1001Html(cfHtml);
    let annualEntries = Array.from(wiseMap.entries())
      .filter(([k]) => k.length === 6)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => ({
        periodKey: k,
        date: v.date,
        isConsensus: v.isConsensus,
        eps: v.eps,
        bps: v.bps,
      }));

    if (annualEntries.length === 0 && symbolFetchCount < maxSymbolFetches) {
      symbolFetchCount++;
      const finA = await fetch(
        `https://m.stock.naver.com/api/stock/${encodeURIComponent(code)}/finance/annual`,
        {headers: NAVER_HEADERS, signal: timeoutSignal(5000)},
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      const finInfo = finA?.financeInfo;
      if (finInfo?.trTitleList && finInfo?.rowList) {
        const epsRow = finInfo.rowList.find((r: {title?: string}) => (r.title ?? '').trim() === 'EPS');
        const bpsRow = finInfo.rowList.find((r: {title?: string}) => (r.title ?? '').trim() === 'BPS');
        annualEntries = (finInfo.trTitleList as Array<{key?: string; isConsensus?: string}>)
          .map((t) => {
            const k = (t.key ?? '').replace(/[^0-9]/g, '').slice(0, 6);
            return {
              periodKey: k,
              date: periodKeyToEndDate(k),
              isConsensus: t.isConsensus === 'Y',
              eps: parseKoreanNumber(epsRow?.columns?.[k]?.value),
              bps: parseKoreanNumber(bpsRow?.columns?.[k]?.value),
            };
          })
          .filter((r) => r.periodKey.length === 6 && r.date.length === 10)
          .sort((a, b) => a.periodKey.localeCompare(b.periodKey));
      }
    }

    const epsPair = extractEpsPairFromAnnualEntries(annualEntries);

    const rawBars = ohlcvMax?.bars ?? [];
    if (rawBars.length === 0 || annualEntries.length === 0) {
      const epsFields = computeEpsGrowthFields(epsPair.prevEps, epsPair.estEps);
      const fallback: KrValuationPercentileItem = {
        ...empty,
        ...epsFields,
      };
      setCachedAndEdge(cacheKey, fallback, {
        useEdgeCache,
        ttlSeconds: 900,
        waitUntil: opts.waitUntil,
      });
      return fallback;
    }

    const firstAnnualMs = Date.parse(`${annualEntries[0].date}T00:00:00Z`);
    const cutoff = Number.isFinite(firstAnnualMs) ? Math.floor(firstAnnualMs / 1000) - 365 * 86400 : 0;
    const slicedBars = cutoff > 0 ? rawBars.filter((b) => b.time >= cutoff) : rawBars;
    const bars = slicedBars.length >= 20 ? slicedBars : rawBars;

    const toAnchors = (field: 'eps' | 'bps') =>
      annualEntries
        .filter((a) => a[field] !== null && Number.isFinite(a[field]))
        .map((a) => ({
          ts: Math.floor(Date.parse(`${a.date}T00:00:00Z`) / 1000),
          val: a[field] as number,
        }))
        .filter((a) => Number.isFinite(a.ts));

    const perOut = computeKrAnnualPercentileForSeries(bars, toAnchors('eps'));
    const pbrOut = computeKrAnnualPercentileForSeries(bars, toAnchors('bps'));

    let snapPer: number | null = null;
    let snapPbr: number | null = null;
    let snapEps: number | null = null;
    let snapCnsEps: number | null = null;
    if (!subrequestSafe && (perOut.mult === null || pbrOut.mult === null)) {
      const integJson = await fetch(
        `https://m.stock.naver.com/api/stock/${encodeURIComponent(code)}/integration`,
        {headers: NAVER_HEADERS, signal: timeoutSignal(4500)},
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      const infoMap = new Map<string, string>();
      for (const item of integJson?.totalInfos ?? []) {
        if (item?.code && item?.value !== undefined) {
          infoMap.set(String(item.code), String(item.value));
        }
      }
      snapPer = parseKoreanNumber(infoMap.get('per'));
      snapPbr = parseKoreanNumber(infoMap.get('pbr'));
      snapEps = parseKoreanNumber(infoMap.get('eps'));
      snapCnsEps = parseKoreanNumber(infoMap.get('cnsEps'));
    }

    const epsFields = computeEpsGrowthFields(
      epsPair.prevEps ?? snapEps,
      epsPair.estEps ?? snapCnsEps,
    );

    const firstYr = annualEntries[0].periodKey.slice(0, 4);
    const lastEntry = annualEntries[annualEntries.length - 1];
    const annualSpan = `${firstYr}~${lastEntry.periodKey.slice(0, 4)}${lastEntry.isConsensus ? 'E' : ''}`;

    const result: KrValuationPercentileItem = {
      perPct: perOut.pct,
      perMult: perOut.mult ?? snapPer,
      pbrPct: pbrOut.pct,
      pbrMult: pbrOut.mult ?? snapPbr,
      annualCount: annualEntries.length,
      annualSpan,
      ...epsFields,
    };
    setCachedAndEdge(cacheKey, result, {
      useEdgeCache,
      ttlSeconds: 1800,
      waitUntil: opts.waitUntil,
    });
    return result;
  } catch {
    return empty;
  }
}

let secTickerMapCache: {expiresAt: number; map: Map<string, string>} | null = null;

async function getSecCikForTicker(
  reutersCode: string,
): Promise<{cik: string; yahooTicker: string} | null> {
  const rawBase = reutersCode.split('.')[0].trim();
  const yahooTicker = toYahooTicker(reutersCode);
  const upperBase = rawBase.toUpperCase();
  const now = Date.now();

  if (!secTickerMapCache || secTickerMapCache.expiresAt < now) {
    try {
      const resp = await fetch('https://www.sec.gov/files/company_tickers.json', {
        headers: SEC_HEADERS,
        signal: timeoutSignal(7000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as Record<string, {cik_str: number; ticker: string}>;
        const map = new Map<string, string>();
        for (const item of Object.values(json)) {
          if (item?.ticker && item?.cik_str) {
            map.set(item.ticker.toUpperCase(), String(item.cik_str).padStart(10, '0'));
          }
        }
        secTickerMapCache = {expiresAt: now + 12 * 3600 * 1000, map};
      }
    } catch {
      // fall through
    }
  }

  const cik =
    secTickerMapCache?.map.get(yahooTicker) ??
    secTickerMapCache?.map.get(upperBase) ??
    secTickerMapCache?.map.get(yahooTicker.replace(/-/g, '.')) ??
    null;
  return cik ? {cik, yahooTicker} : null;
}

interface SecFactEntry {
  val?: number;
  start?: string;
  end?: string;
  filed?: string;
  form?: string;
}

async function fetchSecAnnualRows(
  reutersCode: string,
  findCloseNear: (ymd: string) => number | null,
) {
  const meta = await getSecCikForTicker(reutersCode);
  if (!meta) return [];

  const [factsResp, splitsResp] = await Promise.all([
    fetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${meta.cik}.json`, {
      headers: SEC_HEADERS,
      signal: timeoutSignal(9000),
    }).catch(() => null),
    fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(meta.yahooTicker)}?range=30y&interval=1mo&events=splits`,
      {headers: NAVER_HEADERS, signal: timeoutSignal(7000)},
    ).catch(() => null),
  ]);

  if (!factsResp || !factsResp.ok) return [];
  const factsJson = (await factsResp.json()) as {
    facts?: {
      'us-gaap'?: Record<string, {units?: Record<string, SecFactEntry[]>}>;
      dei?: Record<string, {units?: Record<string, SecFactEntry[]>}>;
    };
  };

  const splits: Array<{date: string; ratio: number}> = [];
  if (splitsResp && splitsResp.ok) {
    try {
      const yJson = (await splitsResp.json()) as {
        chart?: {
          result?: Array<{
            events?: {splits?: Record<string, {date: number; numerator: number; denominator: number}>};
          }>;
        };
      };
      const spObj = yJson.chart?.result?.[0]?.events?.splits;
      if (spObj) {
        for (const s of Object.values(spObj)) {
          if (s.date && s.denominator > 0 && s.numerator > 0) {
            splits.push({
              date: new Date(s.date * 1000).toISOString().slice(0, 10),
              ratio: s.numerator / s.denominator,
            });
          }
        }
      }
    } catch {
      // ignore split parse failure
    }
  }

  const adjFactor = (filedDate?: string) => {
    if (!filedDate) return 1;
    return splits
      .filter((s) => s.date > filedDate)
      .reduce((acc, s) => acc * s.ratio, 1);
  };

  const usgaap = factsJson.facts?.['us-gaap'] ?? {};
  const dei = factsJson.facts?.dei ?? {};

  const pickAnnualFlow = (tags: string[], unit: string): Map<string, SecFactEntry> => {
    const map = new Map<string, SecFactEntry>();
    for (const tag of tags) {
      const tagMap = new Map<string, SecFactEntry>();
      const entries = usgaap[tag]?.units?.[unit] ?? [];
      for (const x of entries) {
        if (x.form !== '10-K' || !x.start || !x.end || typeof x.val !== 'number') continue;
        const durDays = (Date.parse(x.end) - Date.parse(x.start)) / 86400000;
        if (durDays < 300 || durDays > 400) continue;
        const prev = tagMap.get(x.end);
        if (!prev || (x.filed ?? '') > (prev.filed ?? '')) {
          tagMap.set(x.end, x);
        }
      }
      for (const [end, entry] of tagMap.entries()) {
        if (!map.has(end)) {
          map.set(end, entry);
        }
      }
    }
    return map;
  };

  const pickInstant = (sources: Array<SecFactEntry[] | undefined>): Map<string, SecFactEntry> => {
    const map = new Map<string, SecFactEntry>();
    for (const entries of sources) {
      if (!entries) continue;
      for (const x of entries) {
        if (x.form !== '10-K' || !x.end || typeof x.val !== 'number') continue;
        const prev = map.get(x.end);
        if (!prev || (x.filed ?? '') > (prev.filed ?? '')) {
          map.set(x.end, x);
        }
      }
    }
    return map;
  };

  const epsMap = pickAnnualFlow(
    ['EarningsPerShareDiluted', 'EarningsPerShareBasic'],
    'USD/shares',
  );
  const revMap = pickAnnualFlow(
    [
      'RevenueFromContractWithCustomerExcludingAssessedTax',
      'Revenues',
      'SalesRevenueNet',
    ],
    'USD',
  );
  const opMap = pickAnnualFlow(['OperatingIncomeLoss'], 'USD');
  const niMap = pickAnnualFlow(['NetIncomeLoss'], 'USD');
  const eqMap = pickInstant([
    usgaap.StockholdersEquity?.units?.USD,
    usgaap.StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest?.units?.USD,
  ]);
  const shTiers: SecFactEntry[][] = [
    (usgaap.CommonStockSharesOutstanding?.units?.shares ?? []).filter(
      (x) => x.form === '10-K' && x.end && typeof x.val === 'number' && x.val > 0,
    ),
    (dei.EntityCommonStockSharesOutstanding?.units?.shares ?? []).filter(
      (x) => x.form === '10-K' && x.end && typeof x.val === 'number' && x.val > 0,
    ),
    (usgaap.WeightedAverageNumberOfDilutedSharesOutstanding?.units?.shares ?? []).filter(
      (x) => x.form === '10-K' && x.end && typeof x.val === 'number' && x.val > 0,
    ),
  ];

  const allShVals = shTiers
    .flat()
    .map((s) => s.val as number)
    .filter((v) => v > 1_000_000)
    .sort((a, b) => a - b);
  const medianRawShares =
    allShVals.length > 0 ? allShVals[Math.floor(allShVals.length / 2)] : 0;

  const allEnds = Array.from(new Set([...epsMap.keys(), ...eqMap.keys()])).sort();

  return allEnds
    .map((end) => {
      const e = epsMap.get(end);
      const eq = eqMap.get(end);
      const rev = revMap.get(end);
      const op = opMap.get(end);
      const ni = niMap.get(end);

      const eps =
        e && typeof e.val === 'number'
          ? Number((e.val / adjFactor(e.filed)).toFixed(3))
          : null;

      const endMs = Date.parse(end);
      let bestSh: SecFactEntry | null = null;
      for (const tier of shTiers) {
        let tierBest: SecFactEntry | null = null;
        let tierDiff = Infinity;
        for (const s of tier) {
          if (!s.end) continue;
          const d = Math.abs(Date.parse(s.end) - endMs);
          if (
            d <= 45 * 86400000 &&
            (d < tierDiff || (d === tierDiff && (s.filed ?? '') > (tierBest?.filed ?? '')))
          ) {
            tierDiff = d;
            tierBest = s;
          }
        }
        if (tierBest) {
          bestSh = tierBest;
          break;
        }
      }

      let bps: number | null = null;
      if (
        eq &&
        typeof eq.val === 'number' &&
        bestSh &&
        typeof bestSh.val === 'number' &&
        bestSh.val > 0
      ) {
        let rawSh = bestSh.val;
        if (
          medianRawShares > 10_000_000 &&
          rawSh < medianRawShares / 100 &&
          rawSh * 1000 >= medianRawShares / 25 &&
          rawSh * 1000 <= medianRawShares * 25
        ) {
          rawSh *= 1000;
        }
        const adjSh = rawSh * adjFactor(bestSh.filed);
        bps = adjSh > 0 ? Number((eq.val / adjSh).toFixed(3)) : null;
      }

      if (eps === null && bps === null) return null;

      const nearClose = findCloseNear(end);
      const per =
        nearClose !== null && eps !== null && eps > 0
          ? Number((nearClose / eps).toFixed(2))
          : null;
      const pbr =
        nearClose !== null && bps !== null && bps > 0
          ? Number((nearClose / bps).toFixed(2))
          : null;
      const roe =
        ni && typeof ni.val === 'number' && eq && typeof eq.val === 'number' && eq.val > 0
          ? Number(((ni.val / eq.val) * 100).toFixed(2))
          : null;

      return {
        periodKey: end.replace(/-/g, '.'),
        date: end,
        isConsensus: false,
        revenue: rev && typeof rev.val === 'number' ? Math.round(rev.val / 1e6) : null,
        operatingIncome: op && typeof op.val === 'number' ? Math.round(op.val / 1e6) : null,
        netIncome: ni && typeof ni.val === 'number' ? Math.round(ni.val / 1e6) : null,
        roe,
        eps,
        bps,
        per,
        pbr,
        evEbitda: null,
        dividendYield: null,
        dps: null,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
}

async function fetchFastUsValuationPercentile(
  reutersCode: string,
  opts: {
    subrequestSafe?: boolean;
    useEdgeCache?: boolean;
    waitUntil?: (promise: Promise<unknown>) => void;
  } = {},
): Promise<KrValuationPercentileItem> {
  const useEdgeCache = Boolean(opts.useEdgeCache);
  const subrequestSafe = Boolean(opts.subrequestSafe);
  const cacheKey = `us-val-pct:${subrequestSafe ? 'safe' : 'full'}:${reutersCode}`;
  const cached = await getCachedOrEdge<KrValuationPercentileItem>(cacheKey, useEdgeCache);
  if (cached) return cached;

  const empty: KrValuationPercentileItem = {
    perPct: null,
    perMult: null,
    pbrPct: null,
    pbrMult: null,
    annualCount: 0,
    annualSpan: '',
    prevEps: null,
    estEps: null,
    epsGrowthPct: null,
    epsStatus: 'NO_DATA',
  };

  try {
    const encCode = encodeURIComponent(reutersCode);
    const [ohlcvSettled, secSettled, finASettled, basicSettled, yahooSettled] =
      await Promise.allSettled([
        fetchNaverOHLCV(reutersCode, 'max', '1d', {
          subrequestSafe,
          skipSupplement: subrequestSafe,
          useEdgeCache,
          waitUntil: opts.waitUntil,
        }),
        subrequestSafe
          ? Promise.resolve([])
          : fetchSecAnnualRows(reutersCode, () => null),
        fetch(`https://api.stock.naver.com/stock/${encCode}/finance/annual`, {
          headers: NAVER_HEADERS,
          signal: timeoutSignal(5500),
        }),
        fetch(`https://api.stock.naver.com/stock/${encCode}/basic`, {
          headers: NAVER_HEADERS,
          signal: timeoutSignal(4500),
        }),
        !subrequestSafe
          ? fetchYahooSummaryForEps(toYahooTicker(reutersCode))
          : Promise.resolve(undefined),
      ]);

    const ohlcvMax = ohlcvSettled.status === 'fulfilled' ? ohlcvSettled.value : null;
    const secRows = secSettled.status === 'fulfilled' ? secSettled.value : [];
    const finAResp = finASettled.status === 'fulfilled' ? finASettled.value : null;
    const basicResp = basicSettled.status === 'fulfilled' ? basicSettled.value : null;
    const yahooSummary = yahooSettled.status === 'fulfilled' ? yahooSettled.value : undefined;

    const rawBars = ohlcvMax?.bars ?? [];
    const basicJson = basicResp && basicResp.ok ? await basicResp.json().catch(() => null) : null;
    const infoMap = new Map<string, string>();
    for (const item of basicJson?.stockItemTotalInfos ?? []) {
      if (item?.code && item?.value !== undefined) {
        infoMap.set(String(item.code), String(item.value));
      }
    }
    const snapPer = parseKoreanNumber(infoMap.get('per'));
    const snapPbr = parseKoreanNumber(infoMap.get('pbr'));
    const snapEps = parseKoreanNumber(infoMap.get('eps'));
    const snapBps = parseKoreanNumber(infoMap.get('bps'));

    const finAJson =
      finAResp && finAResp.ok
        ? ((await finAResp.json()) as {
            trTitleList?: Array<{key?: string; isConsensus?: string}>;
            rowList?: Array<{title?: string; columns?: Record<string, {value?: string}>}>;
          } | null)
        : null;

    const findNearClose = (ymd: string): number | null => {
      if (rawBars.length === 0 || !ymd) return null;
      const targetSec = Math.floor(Date.parse(`${ymd}T00:00:00Z`) / 1000);
      if (!Number.isFinite(targetSec)) return null;
      let lo = 0;
      let hi = rawBars.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rawBars[mid].time < targetSec) lo = mid + 1;
        else hi = mid;
      }
      const candA = rawBars[lo];
      const candB = lo > 0 ? rawBars[lo - 1] : candA;
      const best =
        Math.abs(candB.time - targetSec) < Math.abs(candA.time - targetSec) ? candB : candA;
      return Math.abs(best.time - targetSec) <= 45 * 86400 ? best.close : null;
    };

    const annualByYear = new Map<
      string,
      {periodKey: string; date: string; isConsensus: boolean; eps: number | null; bps: number | null}
    >();

    if (finAJson?.trTitleList) {
      const getVal = (rowTitle: string, key: string): number | null => {
        const row = finAJson.rowList?.find((r) => (r.title ?? '').trim() === rowTitle);
        return row?.columns ? parseKoreanNumber(row.columns[key]?.value) : null;
      };
      for (const col of finAJson.trTitleList) {
        const key = String(col.key ?? '');
        const date = periodKeyToEndDate(key);
        const yr = date.slice(0, 4);
        if (!yr) continue;
        const per = getVal('PER', key);
        const pbr = getVal('PBR', key);
        const isCns = col.isConsensus === 'Y';
        const latestBarClose = rawBars.length > 0 ? rawBars[rawBars.length - 1].close : null;
        const nearClose = isCns
          ? (parseKoreanNumber(basicJson?.closePrice) ?? latestBarClose ?? findNearClose(date))
          : (findNearClose(date) ?? parseKoreanNumber(basicJson?.closePrice));
        const eps =
          getVal('EPS', key) ??
          (per && per > 0 && nearClose ? Number((nearClose / per).toFixed(2)) : null);
        const bps =
          getVal('BPS', key) ??
          (pbr && pbr > 0 && nearClose ? Number((nearClose / pbr).toFixed(2)) : null);
        if (eps !== null || bps !== null) {
          annualByYear.set(yr, {
            periodKey: key,
            date,
            isConsensus: col.isConsensus === 'Y',
            eps,
            bps,
          });
        }
      }
    }

    for (const s of secRows) {
      const yr = s.date.slice(0, 4);
      if (!yr) continue;
      const prev = annualByYear.get(yr);
      annualByYear.set(yr, {
        periodKey: s.periodKey,
        date: s.date,
        isConsensus: false,
        eps: s.eps ?? prev?.eps ?? null,
        bps: s.bps ?? prev?.bps ?? null,
      });
    }

    const annualEntries = Array.from(annualByYear.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    const usEpsPair = extractUsEpsPair({
      annualEntries,
      basicInfoMap: infoMap,
      yahooSummary,
    });
    const epsFields = computeEpsGrowthFields(usEpsPair.prevEps, usEpsPair.estEps);

    if (rawBars.length === 0 || annualEntries.length === 0) {
      const fallback: KrValuationPercentileItem = {
        ...empty,
        perMult: snapPer,
        pbrMult: snapPbr,
        ...epsFields,
      };
      setCachedAndEdge(cacheKey, fallback, {
        useEdgeCache,
        ttlSeconds: 900,
        waitUntil: opts.waitUntil,
      });
      return fallback;
    }

    const firstAnnualMs = Date.parse(`${annualEntries[0].date}T00:00:00Z`);
    const cutoff = Number.isFinite(firstAnnualMs) ? Math.floor(firstAnnualMs / 1000) - 365 * 86400 : 0;
    const slicedBars = cutoff > 0 ? rawBars.filter((b) => b.time >= cutoff) : rawBars;
    const bars = slicedBars.length >= 20 ? slicedBars : rawBars;

    const toAnchors = (field: 'eps' | 'bps') => {
      const list = annualEntries
        .filter((a) => a[field] !== null && Number.isFinite(a[field]))
        .map((a) => ({
          ts: Math.floor(Date.parse(`${a.date}T00:00:00Z`) / 1000),
          val: a[field] as number,
        }))
        .filter((a) => Number.isFinite(a.ts));
      const snapVal = field === 'eps' ? snapEps : snapBps;
      if (bars.length > 0 && snapVal !== null && snapVal > 0 && list.length > 0) {
        const lastBar = bars[bars.length - 1];
        if (lastBar.time > list[list.length - 1].ts) {
          list.push({ts: lastBar.time, val: snapVal});
        }
      }
      return list;
    };

    const perOut = computeKrAnnualPercentileForSeries(bars, toAnchors('eps'));
    const pbrOut = computeKrAnnualPercentileForSeries(bars, toAnchors('bps'));
    const firstYr = annualEntries[0].periodKey.slice(0, 4);
    const lastEntry = annualEntries[annualEntries.length - 1];
    const annualSpan = `${firstYr}~${lastEntry.periodKey.slice(0, 4)}${lastEntry.isConsensus ? 'E' : ''}`;

    const result: KrValuationPercentileItem = {
      perPct: perOut.pct,
      perMult: perOut.mult ?? snapPer,
      pbrPct: pbrOut.pct,
      pbrMult: pbrOut.mult ?? snapPbr,
      annualCount: annualEntries.length,
      annualSpan,
      ...epsFields,
    };
    setCachedAndEdge(cacheKey, result, {
      useEdgeCache,
      ttlSeconds: 1800,
      waitUntil: opts.waitUntil,
    });
    return result;
  } catch {
    return empty;
  }
}

async function fetchForeignFundamentals(reutersCode: string) {
  const encCode = encodeURIComponent(reutersCode);
  const [basicResp, finAResp, finQResp, consResp, chartResp] = await Promise.all([
    fetch(`https://api.stock.naver.com/stock/${encCode}/basic`, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(7000),
    }).catch(() => null),
    fetch(`https://api.stock.naver.com/stock/${encCode}/finance/annual`, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(7000),
    }).catch(() => null),
    fetch(`https://api.stock.naver.com/stock/${encCode}/finance/quarter`, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(7000),
    }).catch(() => null),
    fetch(`https://api.stock.naver.com/stock/${encCode}/consensus`, {
      headers: NAVER_HEADERS,
      signal: timeoutSignal(7000),
    }).catch(() => null),
    fetchNaverOHLCV(reutersCode, 'max', '1d').catch(() => null),
  ]);

  const basic = basicResp && basicResp.ok ? await basicResp.json() : null;
  if (!basic) return null;

  const isEtfOrIndex = basic.stockEndType !== 'stock';
  const infoMap = new Map<string, string>();
  for (const item of basic.stockItemTotalInfos ?? []) {
    if (item?.code && item?.value !== undefined) {
      infoMap.set(String(item.code), String(item.value));
    }
  }

  const cons = consResp && consResp.ok ? await consResp.json() : null;
  const closePrice = parseKoreanNumber(basic.closePrice);

  const currentSnapshot = {
    price: closePrice ?? parseKoreanNumber(infoMap.get('basePrice')),
    per: parseKoreanNumber(infoMap.get('per')),
    eps: parseKoreanNumber(infoMap.get('eps')),
    forwardPer: null,
    forwardEps: null,
    pbr: parseKoreanNumber(infoMap.get('pbr')),
    bps: parseKoreanNumber(infoMap.get('bps')),
    dividendYield: parseKoreanNumber(infoMap.get('dividendYieldRatio')),
    dps: parseKoreanNumber(infoMap.get('dividend')),
    targetPrice: parseKoreanNumber(cons?.priceTargetMean),
    recommMean: parseKoreanNumber(cons?.recommMean),
  };

  if (isEtfOrIndex) {
    return {
      symbol: reutersCode,
      market: 'US' as const,
      name: basic.stockName || basic.stockNameEng || reutersCode,
      currency: 'USD',
      isEtfOrIndex: true,
      message: `${basic.stockName || reutersCode}는 ETF 또는 지수 상품이므로 개별 기업 PER·PBR 밴드를 제공하지 않습니다.`,
      currentSnapshot,
      officialMultiples: {per: [], pbr: []},
      monthlySeries: [],
      annual: [],
      quarterly: [],
    };
  }

  const bars = chartResp?.bars ?? [];
  const findCloseNear = (ymd: string): number | null => {
    if (bars.length === 0 || !ymd) return null;
    const targetSec = Math.floor(Date.parse(`${ymd}T00:00:00Z`) / 1000);
    if (!Number.isFinite(targetSec)) return null;
    let bestBar = bars[0];
    let bestDiff = Math.abs(bars[0].time - targetSec);
    for (const b of bars) {
      const diff = Math.abs(b.time - targetSec);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestBar = b;
      }
    }
    return bestDiff <= 45 * 86400 ? bestBar.close : null;
  };

  const parseForeignFin = (
    finJson: {
      trTitleList?: Array<{key?: string; isConsensus?: string}>;
      rowList?: Array<{
        title?: string;
        columns?: Record<string, {value?: string}>;
      }>;
    } | null,
  ) => {
    if (!finJson?.trTitleList) return [];
    const sortedCols = [...finJson.trTitleList].sort((a, b) =>
      String(a.key ?? '').localeCompare(String(b.key ?? '')),
    );
    const getVal = (rowTitle: string, key: string): number | null => {
      const row = finJson.rowList?.find((r) => (r.title ?? '').trim() === rowTitle);
      return row?.columns ? parseKoreanNumber(row.columns[key]?.value) : null;
    };

    return sortedCols.map((col) => {
      const key = String(col.key ?? '');
      const date = periodKeyToEndDate(key);
      const per = getVal('PER', key);
      const pbr = getVal('PBR', key);
      const nearClose = findCloseNear(date) ?? currentSnapshot.price;
      const eps =
        getVal('EPS', key) ??
        (per && per > 0 && nearClose ? Number((nearClose / per).toFixed(2)) : null);
      const bps =
        getVal('BPS', key) ??
        (pbr && pbr > 0 && nearClose ? Number((nearClose / pbr).toFixed(2)) : null);
      return {
        periodKey: key,
        date,
        isConsensus: col.isConsensus === 'Y',
        revenue: getVal('매출액', key),
        operatingIncome: getVal('EBIT', key) ?? getVal('영업이익', key),
        netIncome: getVal('당기순이익', key),
        roe: getVal('ROE', key),
        eps,
        bps,
        per,
        pbr,
        evEbitda: null,
        dividendYield: getVal('배당수익률', key),
        dps: null,
      };
    });
  };

  const [finA, finQ, secAnnual] = await Promise.all([
    finAResp && finAResp.ok ? finAResp.json() : Promise.resolve(null),
    finQResp && finQResp.ok ? finQResp.json() : Promise.resolve(null),
    fetchSecAnnualRows(reutersCode, findCloseNear).catch(() => []),
  ]);

  const naverAnnual = parseForeignFin(finA);
  const quarterly = parseForeignFin(finQ);

  const annualByYear = new Map<string, (typeof naverAnnual)[number]>();
  for (const row of naverAnnual) {
    const yr = row.date.slice(0, 4);
    if (yr) annualByYear.set(yr, row);
  }
  for (const secRow of secAnnual) {
    const yr = secRow.date.slice(0, 4);
    if (!yr) continue;
    const navRow = annualByYear.get(yr);
    if (navRow) {
      annualByYear.set(yr, {
        ...navRow,
        date: secRow.date,
        periodKey: secRow.periodKey,
        eps: secRow.eps ?? navRow.eps,
        bps: secRow.bps ?? navRow.bps,
        per: secRow.per ?? navRow.per,
        pbr: secRow.pbr ?? navRow.pbr,
        revenue: secRow.revenue ?? navRow.revenue,
        operatingIncome: secRow.operatingIncome ?? navRow.operatingIncome,
        netIncome: secRow.netIncome ?? navRow.netIncome,
        roe: secRow.roe ?? navRow.roe,
      });
    } else {
      annualByYear.set(yr, secRow);
    }
  }
  const annual = Array.from(annualByYear.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  );

  const monthlyMap = new Map<
    string,
    {
      date: string;
      timestamp: number;
      isFuture: boolean;
      price: number | null;
      impliedEps: number | null;
      impliedBps: number | null;
    }
  >();

  for (const a of annual) {
    if (!a.date) continue;
    monthlyMap.set(a.date, {
      date: a.date,
      timestamp: Math.floor(Date.parse(`${a.date}T00:00:00Z`) / 1000),
      isFuture: a.isConsensus,
      price: findCloseNear(a.date),
      impliedEps: a.eps,
      impliedBps: a.bps,
    });
  }

  if (bars.length > 0 && (currentSnapshot.eps !== null || currentSnapshot.bps !== null)) {
    const lastBar = bars[bars.length - 1];
    const ymd = lastBar.dateLabel.slice(0, 10);
    monthlyMap.set(ymd, {
      date: ymd,
      timestamp: lastBar.time,
      isFuture: false,
      price: lastBar.close,
      impliedEps: currentSnapshot.eps,
      impliedBps: currentSnapshot.bps,
    });
  }

  const monthlySeries = Array.from(monthlyMap.values()).sort(
    (a, b) => a.timestamp - b.timestamp,
  );

  return {
    symbol: reutersCode,
    market: 'US' as const,
    name: basic.stockName || basic.stockNameEng || reutersCode,
    currency: 'USD',
    isEtfOrIndex: false,
    currentSnapshot,
    officialMultiples: {per: [], pbr: []},
    monthlySeries,
    annual,
    quarterly,
  };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await request.text();
    if (!text) return {};
    const parsed = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function handleApiRequest(
  request: Request,
  options: ApiRuntimeOptions = {},
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();
  const subrequestSafe = Boolean(options.subrequestSafe);

  // 0. Health check
  if (pathname === '/api/health' && method === 'GET') {
    return jsonResponse({ok: true});
  }

  // 0b. Static Market Snapshot Proxy (dedicated orphan 'snapshots' branch via raw.githubusercontent + jsDelivr fallback)
  if (pathname === '/api/snapshot' && method === 'GET') {
    const rawMarket = (url.searchParams.get('market') ?? '').trim().toLowerCase();
    if (rawMarket !== 'kr' && rawMarket !== 'us') {
      return jsonResponse(
        {error: "유효하지 않은 market 파라미터입니다. 'kr' 또는 'us'를 입력하세요."},
        400,
      );
    }

    const forceRefresh = url.searchParams.get('refresh') === '1';
    const fileName = `snapshot_${rawMarket}.json`;
    const primaryUrl = `https://raw.githubusercontent.com/seokangwoo/ANTS-Quant/snapshots/${fileName}`;
    const fallbackUrl = `https://cdn.jsdelivr.net/gh/seokangwoo/ANTS-Quant@snapshots/${fileName}`;

    const fetchInit: RequestInit = {
      redirect: 'follow',
      headers: {
        'User-Agent': 'ANTS-Quant-Snapshot-Proxy/1.0',
        Accept: 'application/json',
      },
      ...(forceRefresh ? {cache: 'no-store' as RequestCache} : {}),
      signal: timeoutSignal(12000),
    };

    const toSnapshotResponse = (upstreamResp: Response) =>
      new Response(upstreamResp.body ?? '', {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=180',
        },
      });

    let lastStatus: number | null = null;
    try {
      const primaryResp = await fetch(primaryUrl, fetchInit);
      if (primaryResp.ok) {
        return toSnapshotResponse(primaryResp);
      }
      if (primaryResp.status === 404) {
        return jsonResponse({error: '스냅샷이 아직 생성되지 않았습니다.'}, 404);
      }
      lastStatus = primaryResp.status;
    } catch {
      // Primary network error -> fall back to jsDelivr CDN
    }

    try {
      const fallbackResp = await fetch(fallbackUrl, fetchInit);
      if (fallbackResp.ok) {
        return toSnapshotResponse(fallbackResp);
      }
      if (fallbackResp.status === 404) {
        return jsonResponse({error: '스냅샷이 아직 생성되지 않았습니다.'}, 404);
      }
      lastStatus = fallbackResp.status;
    } catch {
      return jsonResponse({error: '스냅샷 저장소 연결에 실패했습니다.'}, 502);
    }

    return jsonResponse(
      {error: `스냅샷 업스트림 응답 오류 (${lastStatus ?? 502})`},
      502,
    );
  }

  // 1. Naver Finance Search Autocomplete
  if (pathname === '/api/search' && method === 'GET') {
    const rawQ = (url.searchParams.get('q') ?? '').trim().slice(0, 40);
    if (!rawQ) {
      return jsonResponse({
        results: [
          {symbol: '005930', displayCode: '005930', name: '삼성전자', market: '코스피', typeCode: 'KOSPI', category: 'stock', currency: 'KRW', isDomestic: true},
          {symbol: '000660', displayCode: '000660', name: 'SK하이닉스', market: '코스피', typeCode: 'KOSPI', category: 'stock', currency: 'KRW', isDomestic: true},
          {symbol: '035420', displayCode: '035420', name: 'NAVER', market: '코스피', typeCode: 'KOSPI', category: 'stock', currency: 'KRW', isDomestic: true},
          {symbol: 'NVDA.O', displayCode: 'NVDA.O', name: '엔비디아 (NVIDIA)', market: 'NASDAQ', typeCode: 'NASDAQ', category: 'stock', currency: 'USD', isDomestic: false},
          {symbol: 'TSLA.O', displayCode: 'TSLA.O', name: '테슬라 (Tesla)', market: 'NASDAQ', typeCode: 'NASDAQ', category: 'stock', currency: 'USD', isDomestic: false},
          {symbol: 'AAPL.O', displayCode: 'AAPL.O', name: '애플 (Apple)', market: 'NASDAQ', typeCode: 'NASDAQ', category: 'stock', currency: 'USD', isDomestic: false},
          {symbol: 'SPY', displayCode: 'SPY', name: 'SPDR S&P 500 ETF', market: 'AMEX', typeCode: 'AMEX', category: 'etf', currency: 'USD', isDomestic: false},
        ],
      });
    }

    const cacheKey = `search:${rawQ.toLowerCase()}`;
    const cached = getCached<{results: SearchResultItem[]}>(cacheKey);
    if (cached) return jsonResponse(cached);

    try {
      const apiUrl = `https://ac.stock.naver.com/ac?q=${encodeURIComponent(rawQ)}&target=stock,index,etf`;
      const resp = await fetch(apiUrl, {
        headers: NAVER_HEADERS,
        signal: timeoutSignal(4500),
      });
      if (!resp.ok) {
        return jsonResponse({error: '네이버 종목 검색 API 응답 오류', results: []}, 502);
      }
      const data = (await resp.json()) as {
        items?: Array<{
          code?: string;
          reutersCode?: string;
          name?: string;
          typeCode?: string;
          typeName?: string;
          nationCode?: string;
          category?: string;
          url?: string;
        }>;
      };

      const CURRENCY_BY_NATION: Record<string, string> = {
        KOR: 'KRW',
        USA: 'USD',
        HKG: 'HKD',
        JPN: 'JPY',
        CHN: 'CNY',
        GBR: 'GBP',
        VNM: 'VND',
        TWN: 'TWD',
      };

      const results: SearchResultItem[] = [];
      for (const item of data.items ?? []) {
        if (item.typeCode === 'FUTURES') continue;
        const isDomestic =
          item.nationCode === 'KOR' ||
          item.typeName === '국내지수' ||
          (typeof item.url === 'string' && item.url.startsWith('/domestic'));
        const symbol = isDomestic
          ? (item.code || item.reutersCode || '').trim()
          : (item.reutersCode || item.code || '').trim();
        if (!symbol || !SYMBOL_REGEX.test(symbol)) continue;

        const currency = isDomestic
          ? 'KRW'
          : (item.nationCode && CURRENCY_BY_NATION[item.nationCode]) || 'USD';

        results.push({
          symbol,
          displayCode: item.code || symbol,
          name: item.name || symbol,
          market: item.typeName || item.typeCode || (isDomestic ? 'KRX' : 'US'),
          typeCode: item.typeCode || '',
          category:
            item.category === 'index'
              ? 'index'
              : item.category === 'etf'
                ? 'etf'
                : 'stock',
          currency,
          isDomestic,
        });
      }
      const payload = {results: results.slice(0, 15)};
      setCached(cacheKey, payload);
      return jsonResponse(payload);
    } catch {
      return jsonResponse({error: '네이버 종목 검색 연결 실패', results: []}, 502);
    }
  }

  // 2. Real Naver Finance OHLCV (with siseJson & Yahoo max fallback)
  if (pathname === '/api/ohlcv' && method === 'GET') {
    const rawSymbol = (url.searchParams.get('symbol') ?? '005930').trim();
    const rawRange = (url.searchParams.get('range') ?? '2y').trim().toLowerCase();
    const rawInterval = (url.searchParams.get('interval') ?? '1d').trim().toLowerCase();

    if (!SYMBOL_REGEX.test(rawSymbol)) {
      return jsonResponse({error: '유효하지 않은 종목 코드 형식입니다.'}, 400);
    }
    const range = ALLOWED_RANGES.has(rawRange) ? rawRange : '2y';
    const interval = ALLOWED_INTERVALS.has(rawInterval) ? rawInterval : '1d';

    const norm = normalizeSymbolInput(rawSymbol);
    const data = await fetchNaverOHLCV(norm.queryId, range, interval, {
      subrequestSafe,
      skipSupplement: false,
      useEdgeCache: subrequestSafe,
      waitUntil: options.waitUntil,
    });
    if (!data) {
      return jsonResponse(
        {error: `${rawSymbol} 시세 데이터를 네이버 금융에서 불러오지 못했습니다.`},
        404,
      );
    }

    const meta = await fetchNaverStockName(data.symbol, norm.isDomestic);
    return jsonResponse({
      ...data,
      name: meta?.name ?? data.name,
      market: meta?.market ?? data.market,
    });
  }

  // 3. Full KOSPI + KOSDAQ Market Stock List (supports ?market=KOSPI|KOSDAQ for CF Free subrequest safety)
  if (pathname === '/api/kr-market-list' && method === 'GET') {
    const refresh = url.searchParams.get('refresh') === '1';
    const rawMkt = (url.searchParams.get('market') ?? 'ALL').toUpperCase();
    const marketFilter: 'ALL' | 'KOSPI' | 'KOSDAQ' =
      rawMkt === 'KOSPI' ? 'KOSPI' : rawMkt === 'KOSDAQ' ? 'KOSDAQ' : 'ALL';
    const maxPagesPerMarket =
      subrequestSafe && marketFilter === 'ALL' ? 23 : 35;
    try {
      const payload = await fetchKrMarketList(refresh, marketFilter, maxPagesPerMarket);
      return jsonResponse(payload);
    } catch {
      return jsonResponse(
        {error: '코스피·코스닥 전체 종목 목록을 불러오지 못했습니다.'},
        502,
      );
    }
  }

  // 3b. Full US Market Stock (NASDAQ + NYSE + AMEX) & ETF List (supports ?part=1|2|3 for CF Free subrequest safety)
  if (pathname === '/api/us-market-list' && method === 'GET') {
    const refresh = url.searchParams.get('refresh') === '1';
    const rawPart = url.searchParams.get('part');
    let partParam: number | 'all' = 'all';
    if (rawPart && rawPart !== 'all') {
      const parsed = Number(rawPart);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 10) {
        partParam = parsed;
      }
    }
    try {
      const payload = await fetchUsMarketList(refresh, partParam, subrequestSafe);
      return jsonResponse(payload);
    } catch {
      return jsonResponse(
        {error: '미국시장 전체 종목·ETF 목록을 불러오지 못했습니다.'},
        502,
      );
    }
  }

  // 4. Batch OHLCV Worker Pool
  if (pathname === '/api/batch-ohlcv' && method === 'POST') {
    const body = await readJsonBody(request);
    if (!body || !Array.isArray(body.symbols)) {
      return jsonResponse({error: 'symbols 배열이 필요합니다.'}, 400);
    }
    const maxSymbols = subrequestSafe ? 15 : 200;
    const cleanSymbols = body.symbols
      .filter((s): s is string => typeof s === 'string' && SYMBOL_REGEX.test(s.trim()))
      .map((s) => s.trim())
      .slice(0, maxSymbols);

    if (cleanSymbols.length === 0) {
      return jsonResponse({error: '유효한 종목 코드가 없습니다.'}, 400);
    }

    const range =
      typeof body.range === 'string' && ALLOWED_RANGES.has(body.range)
        ? body.range
        : '2y';
    const interval =
      typeof body.interval === 'string' && ALLOWED_INTERVALS.has(body.interval)
        ? body.interval
        : '1d';

    const results: Record<string, NormalizedOHLCVBar[]> = {};
    const CONCURRENCY = subrequestSafe ? 4 : 24;
    let cursor = 0;

    const workers = Array.from(
      {length: Math.min(CONCURRENCY, cleanSymbols.length)},
      async () => {
        while (cursor < cleanSymbols.length) {
          const sym = cleanSymbols[cursor++];
          const ohlcv = await fetchNaverOHLCV(sym, range, interval, {
            subrequestSafe,
            skipSupplement: subrequestSafe,
            useEdgeCache: subrequestSafe,
            waitUntil: options.waitUntil,
          });
          if (ohlcv && ohlcv.bars.length > 0) {
            results[sym] = ohlcv.bars;
          }
        }
      },
    );
    await Promise.all(workers);

    return jsonResponse({
      count: Object.keys(results).length,
      range,
      interval,
      results,
    });
  }

  // 4b. Batch KR Annual Valuation Percentiles
  if (pathname === '/api/batch-kr-valuation' && method === 'POST') {
    const body = await readJsonBody(request);
    if (!body || !Array.isArray(body.symbols)) {
      return jsonResponse({error: 'symbols 배열이 필요합니다.'}, 400);
    }
    const maxSymbols = subrequestSafe ? 15 : 200;
    const cleanSymbols = body.symbols
      .filter((s): s is string => typeof s === 'string' && /^\d{6}$/.test(s.trim()))
      .map((s) => s.trim())
      .slice(0, maxSymbols);

    if (cleanSymbols.length === 0) {
      return jsonResponse({error: '유효한 국내 종목 코드가 없습니다.'}, 400);
    }

    const encparam = await getWiseEncparam(false, {
      useEdgeCache: subrequestSafe,
      waitUntil: options.waitUntil,
    });
    const results: Record<string, KrValuationPercentileItem> = {};
    const CONCURRENCY = subrequestSafe ? 4 : 16;
    let cursor = 0;

    const workers = Array.from(
      {length: Math.min(CONCURRENCY, cleanSymbols.length)},
      async () => {
        while (cursor < cleanSymbols.length) {
          const sym = cleanSymbols[cursor++];
          results[sym] = await fetchFastKrValuationPercentile(sym, encparam, {
            subrequestSafe,
            useEdgeCache: subrequestSafe,
            waitUntil: options.waitUntil,
          });
        }
      },
    );
    await Promise.all(workers);

    return jsonResponse({
      count: Object.keys(results).length,
      results,
    });
  }

  // 4c. Batch US Annual Valuation Percentiles
  if (pathname === '/api/batch-us-valuation' && method === 'POST') {
    const body = await readJsonBody(request);
    if (!body || !Array.isArray(body.symbols)) {
      return jsonResponse({error: 'symbols 배열이 필요합니다.'}, 400);
    }
    const maxSymbols = subrequestSafe ? 15 : 200;
    const cleanSymbols = body.symbols
      .filter((s): s is string => typeof s === 'string' && SYMBOL_REGEX.test(s.trim()))
      .map((s) => s.trim())
      .slice(0, maxSymbols);

    if (cleanSymbols.length === 0) {
      return jsonResponse({error: '유효한 미국 종목 코드가 없습니다.'}, 400);
    }

    const results: Record<string, KrValuationPercentileItem> = {};
    const CONCURRENCY = subrequestSafe ? 4 : 6;
    let cursor = 0;

    const workers = Array.from(
      {length: Math.min(CONCURRENCY, cleanSymbols.length)},
      async () => {
        while (cursor < cleanSymbols.length) {
          const sym = cleanSymbols[cursor++];
          results[sym] = await fetchFastUsValuationPercentile(sym, {
            subrequestSafe,
            useEdgeCache: subrequestSafe,
            waitUntil: options.waitUntil,
          });
        }
      },
    );
    await Promise.all(workers);

    return jsonResponse({
      count: Object.keys(results).length,
      results,
    });
  }

  // 5. Real Naver Finance + WiseReport + SEC EDGAR Fundamentals & BandChart3
  if (pathname === '/api/fundamentals' && method === 'GET') {
    const rawSymbol = (url.searchParams.get('symbol') ?? '005930').trim();
    if (!SYMBOL_REGEX.test(rawSymbol)) {
      return jsonResponse({error: '유효하지 않은 종목 코드 형식입니다.'}, 400);
    }

    const norm = normalizeSymbolInput(rawSymbol);
    const cacheKey = `fund:${norm.queryId}`;
    const cached = getCached<unknown>(cacheKey);
    if (cached) return jsonResponse(cached);

    try {
      if (norm.isIndex) {
        return jsonResponse({
          symbol: norm.queryId,
          market: norm.isDomestic ? 'KR' : 'US',
          name: norm.queryId,
          currency: norm.currency,
          isEtfOrIndex: true,
          message: '주가지수는 개별 기업의 PER·PBR 재무 밸류에이션 밴드를 제공하지 않습니다.',
          currentSnapshot: {
            price: null,
            per: null,
            eps: null,
            forwardPer: null,
            forwardEps: null,
            pbr: null,
            bps: null,
            dividendYield: null,
            dps: null,
            targetPrice: null,
            recommMean: null,
          },
          officialMultiples: {per: [], pbr: []},
          monthlySeries: [],
          annual: [],
          quarterly: [],
        });
      }

      if (norm.isDomestic) {
        const data = await fetchDomesticFundamentals(norm.queryId);
        if (!data) {
          return jsonResponse({error: '국내 재무/밸류에이션 데이터를 찾을 수 없습니다.'}, 404);
        }
        setCached(cacheKey, data);
        return jsonResponse(data);
      }

      const candidates = norm.queryId.includes('.')
        ? [norm.queryId]
        : [`${norm.queryId}.O`, `${norm.queryId}.N`, norm.queryId];
      for (const cand of candidates) {
        const data = await fetchForeignFundamentals(cand);
        if (data) {
          setCached(cacheKey, data);
          return jsonResponse(data);
        }
      }
      return jsonResponse({error: '해외 재무/밸류에이션 데이터를 찾을 수 없습니다.'}, 404);
    } catch {
      return jsonResponse(
        {error: '재무/밸류에이션 데이터를 조회하는 중 오류가 발생했습니다.'},
        502,
      );
    }
  }

  return jsonResponse({error: '지원하지 않는 API 엔드포인트입니다.'}, 404);
}
