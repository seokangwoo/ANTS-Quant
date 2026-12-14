import type {OHLCVBar} from './regressionEngine';

export function parseOHLCVCsv(csvText: string): {
  bars: OHLCVBar[];
  error?: string;
} {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length < 2) {
    return {bars: [], error: 'CSV 파일에 헤더와 최소 2개 이상의 데이터 행이 필요합니다.'};
  }

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const headers = lines[0]
    .split(delimiter)
    .map((h) => h.trim().toLowerCase().replace(/^["']|["']$/g, ''));

  const findCol = (names: string[]) =>
    headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));

  const dateIdx = findCol(['date', 'time', 'timestamp', '날짜', '일자']);
  const openIdx = findCol(['open', '시가']);
  const highIdx = findCol(['high', '고가']);
  const lowIdx = findCol(['low', '저가']);
  const closeIdx = findCol(['close', 'adj close', '종가']);
  const volIdx = findCol(['volume', 'vol', '거래량']);

  if (dateIdx < 0 || closeIdx < 0) {
    return {
      bars: [],
      error: 'CSV에 Date(날짜)와 Close(종가) 컬럼이 필요합니다.',
    };
  }

  const parsed: OHLCVBar[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]
      .split(delimiter)
      .map((c) => c.trim().replace(/^["']|["']$/g, ''));
    const rawDate = cols[dateIdx];
    const close = Number((cols[closeIdx] ?? '').replace(/,/g, ''));
    if (!rawDate || !Number.isFinite(close) || close <= 0) continue;

    let timeSec = 0;
    let dateLabel = rawDate;
    if (/^\d{8}$/.test(rawDate)) {
      const y = Number(rawDate.slice(0, 4));
      const m = Number(rawDate.slice(4, 6));
      const d = Number(rawDate.slice(6, 8));
      timeSec = Math.floor(Date.UTC(y, m - 1, d) / 1000);
      dateLabel = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
    } else if (/^\d{4}-\d{2}-\d{2}/.test(rawDate)) {
      const parsedMs = Date.parse(rawDate.includes('T') ? rawDate : `${rawDate.slice(0, 10)}T00:00:00Z`);
      if (!Number.isFinite(parsedMs)) continue;
      timeSec = Math.floor(parsedMs / 1000);
      dateLabel = rawDate.length >= 16 ? rawDate.slice(0, 16).replace('T', ' ') : rawDate.slice(0, 10);
    } else if (/^\d{10,13}$/.test(rawDate)) {
      const num = Number(rawDate);
      timeSec = rawDate.length === 13 ? Math.floor(num / 1000) : num;
      const d = new Date(timeSec * 1000);
      dateLabel = d.toISOString().slice(0, 10);
    } else {
      const ms = Date.parse(rawDate);
      if (!Number.isFinite(ms)) continue;
      timeSec = Math.floor(ms / 1000);
      dateLabel = new Date(ms).toISOString().slice(0, 10);
    }

    const openRaw = openIdx >= 0 ? Number((cols[openIdx] ?? '').replace(/,/g, '')) : close;
    const highRaw = highIdx >= 0 ? Number((cols[highIdx] ?? '').replace(/,/g, '')) : close;
    const lowRaw = lowIdx >= 0 ? Number((cols[lowIdx] ?? '').replace(/,/g, '')) : close;
    const volRaw = volIdx >= 0 ? Number((cols[volIdx] ?? '').replace(/,/g, '')) : 0;

    const open = Number.isFinite(openRaw) && openRaw > 0 ? openRaw : close;
    const high = Math.max(open, close, Number.isFinite(highRaw) && highRaw > 0 ? highRaw : close);
    const low = Math.min(open, close, Number.isFinite(lowRaw) && lowRaw > 0 ? lowRaw : close);
    const volume = Number.isFinite(volRaw) && volRaw >= 0 ? volRaw : 0;

    parsed.push({
      time: timeSec,
      dateLabel,
      open,
      high,
      low,
      close,
      volume,
    });
  }

  parsed.sort((a, b) => a.time - b.time);

  // Deduplicate timestamps
  const deduped: OHLCVBar[] = [];
  for (const bar of parsed) {
    if (deduped.length > 0 && deduped[deduped.length - 1].time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }

  if (deduped.length < 15) {
    return {
      bars: deduped,
      error: `유효한 OHLCV 데이터가 ${deduped.length}봉입니다. 최소 15봉 이상이 필요합니다.`,
    };
  }

  return {bars: deduped};
}
