import fs from 'node:fs/promises';
import path from 'node:path';
import {handleApiRequest} from '../src/api/marketApi';
import {DEFAULT_BACKTEST_CONFIG} from '../src/utils/backtestEngine';
import {DEFAULT_REGRESSION_CONFIG, type OHLCVBar} from '../src/utils/regressionEngine';
import {
  buildScannedRow,
  chunkItems,
  normalizeKrMarketItems,
  normalizeUsMarketItems,
  runChunksWithConcurrency,
  type MarketCandidate,
  type MarketRegion,
  type MarketSnapshotPayload,
  type RawKrMarketItem,
  type RawUsMarketItem,
  type ScannedRow,
  type ValuationPercentileItem,
} from '../src/utils/scannerUtils';

interface CliArgs {
  market: MarketRegion;
  outPath: string;
  limit: number | null;
}

function parseCliArgs(argv: string[]): CliArgs {
  let rawMarket = 'kr';
  let outPath = '';
  let limit: number | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--market=')) {
      rawMarket = arg.slice('--market='.length);
    } else if (arg === '--market' && argv[i + 1]) {
      rawMarket = argv[++i];
    } else if (arg.startsWith('--out=')) {
      outPath = arg.slice('--out='.length);
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg.startsWith('--limit=')) {
      const parsed = Number(arg.slice('--limit='.length));
      if (Number.isInteger(parsed) && parsed > 0) limit = parsed;
    } else if (arg === '--limit' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed > 0) limit = parsed;
    }
  }

  const upper = rawMarket.trim().toUpperCase();
  if (upper !== 'KR' && upper !== 'US') {
    throw new Error(`Unsupported --market value "${rawMarket}". Expected "kr" or "us".`);
  }

  const market: MarketRegion = upper;
  const resolvedOut = outPath.trim() || `snapshot_${market.toLowerCase()}.json`;
  return {market, outPath: resolvedOut, limit};
}

async function callApiJson<T>(
  urlPath: string,
  init?: RequestInit,
  retryDelaysMs: number[] = [],
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      const req = new Request(`http://localhost${urlPath}`, init);
      const resp = await handleApiRequest(req, {subrequestSafe: false});
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`API ${urlPath} failed with ${resp.status}: ${text.slice(0, 200)}`);
      }
      return (await resp.json()) as T;
    } catch (err) {
      lastError = err;
      if (attempt < retryDelaysMs.length) {
        await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function fetchCandidates(market: MarketRegion): Promise<MarketCandidate[]> {
  if (market === 'KR') {
    const [kospiData, kosdaqData] = await Promise.all([
      callApiJson<{items?: RawKrMarketItem[]}>('/api/kr-market-list?market=KOSPI&refresh=1'),
      callApiJson<{items?: RawKrMarketItem[]}>('/api/kr-market-list?market=KOSDAQ&refresh=1'),
    ]);
    return normalizeKrMarketItems([
      ...(kospiData.items ?? []),
      ...(kosdaqData.items ?? []),
    ]);
  }

  const usData = await callApiJson<{items?: RawUsMarketItem[]}>(
    '/api/us-market-list?part=all&refresh=1',
  );
  return normalizeUsMarketItems(usData.items ?? []);
}

async function generateSnapshot(args: CliArgs): Promise<MarketSnapshotPayload> {
  const range = '2y';
  const interval = '1d';
  const startedAt = Date.now();

  console.log(`[snapshot:${args.market}] Fetching market candidate list...`);
  const allCandidates = await fetchCandidates(args.market);
  const candidates =
    args.limit !== null ? allCandidates.slice(0, args.limit) : allCandidates;

  if (candidates.length === 0) {
    throw new Error(`[snapshot:${args.market}] Market candidate list is empty.`);
  }

  console.log(
    `[snapshot:${args.market}] Collected ${candidates.length} candidates (total universe: ${allCandidates.length}). Starting batch scan...`,
  );

  const chunkSize = args.market === 'KR' ? 120 : 80;
  const chunks = chunkItems(candidates, chunkSize);
  const rowsByChunk: ScannedRow[][] = new Array(chunks.length);
  let completed = 0;

  await runChunksWithConcurrency(
    chunks,
    async (chunk, idx) => {
      const allSymbols = chunk.map((c) => c.symbol);
      const stockSymbols = chunk
        .filter((c) => c.stockEndType !== 'etf')
        .map((c) => c.symbol);

      let ohlcvPayload: {results: Record<string, OHLCVBar[]>};
      try {
        ohlcvPayload = await callApiJson<{results: Record<string, OHLCVBar[]>}>(
          '/api/batch-ohlcv',
          {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({symbols: allSymbols, range, interval}),
          },
          [800, 1600],
        );
      } catch (err) {
        console.warn(
          `[snapshot:${args.market}] Skipping chunk ${idx + 1}/${chunks.length} after OHLCV retries:`,
          err instanceof Error ? err.message : err,
        );
        rowsByChunk[idx] = [];
        completed += chunk.length;
        return [];
      }

      let valMap: Record<string, ValuationPercentileItem> = {};
      if (stockSymbols.length > 0) {
        const valEndpoint =
          args.market === 'US' ? '/api/batch-us-valuation' : '/api/batch-kr-valuation';
        try {
          const valPayload = await callApiJson<{
            results?: Record<string, ValuationPercentileItem>;
          }>(valEndpoint, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({symbols: stockSymbols}),
          });
          valMap = valPayload.results ?? {};
        } catch (err) {
          console.warn(
            `[snapshot:${args.market}] Valuation batch warning on chunk ${idx + 1}/${chunks.length}:`,
            err instanceof Error ? err.message : err,
          );
        }
      }

      const chunkRows: ScannedRow[] = [];
      for (const stock of chunk) {
        const row = buildScannedRow(
          stock,
          ohlcvPayload.results[stock.symbol],
          valMap[stock.symbol],
          DEFAULT_REGRESSION_CONFIG,
          DEFAULT_BACKTEST_CONFIG,
          interval,
        );
        if (row) chunkRows.push(row);
      }

      rowsByChunk[idx] = chunkRows;
      completed += chunk.length;
      if ((idx + 1) % 5 === 0 || idx === chunks.length - 1) {
        console.log(
          `[snapshot:${args.market}] Progress ${completed}/${candidates.length} (chunk ${idx + 1}/${chunks.length})`,
        );
      }
      return chunkRows;
    },
    {
      concurrency: args.market === 'KR' ? 2 : 1,
      delayBetweenChunksMs: args.market === 'KR' ? 50 : 120,
    },
  );

  const rows = rowsByChunk.flat().filter(Boolean);
  if (rows.length === 0) {
    throw new Error(`[snapshot:${args.market}] Zero valid scanned rows produced.`);
  }

  const payload: MarketSnapshotPayload = {
    market: args.market,
    generatedAt: new Date().toISOString(),
    range,
    interval,
    totalCandidates: candidates.length,
    count: rows.length,
    rows,
  };

  const absOut = path.resolve(process.cwd(), args.outPath);
  await fs.mkdir(path.dirname(absOut), {recursive: true});
  await fs.writeFile(absOut, JSON.stringify(payload), 'utf8');

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[snapshot:${args.market}] Wrote ${rows.length} rows to ${args.outPath} in ${elapsedSec}s.`,
  );

  return payload;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  await generateSnapshot(args);
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
