export type CandlePaletteMode = 'kr' | 'us';

export function formatPrice(value: number | null | undefined, currency = 'KRW'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const isZeroDec = currency === 'KRW' || currency === 'JPY';
  if (isZeroDec) {
    return Math.round(value).toLocaleString('ko-KR');
  }
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 2 : abs >= 1 ? 2 : 4;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatSlope(value: number, currency = 'KRW'): string {
  if (!Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  const digits = currency === 'KRW' || currency === 'JPY' ? 2 : 3;
  return `${sign}${value.toFixed(digits)}`;
}

export function formatPct(
  value: number | null | undefined,
  digits = 2,
  showSign = true,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = showSign && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(digits)}%`;
}

export function formatSignedBandPos(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const rounded = Math.abs(value) < 0.05 ? 0 : Number(value.toFixed(1));
  if (rounded === 0) return '0.0%';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}%`;
}

export function getSignedBandColorClass(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'text-slate-400 dark:text-slate-500';
  }
  if (value < -100) {
    return 'inline-block px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold';
  }
  if (value <= -50) {
    return 'text-emerald-600 dark:text-emerald-400 font-semibold';
  }
  if (value > 100) {
    return 'inline-block px-1 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold';
  }
  if (value >= 50) {
    return 'text-rose-600 dark:text-rose-400 font-semibold';
  }
  return 'text-slate-700 dark:text-slate-200';
}

export function formatVolume(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return Math.round(value).toLocaleString('en-US');
}

export function formatEokWon(eokVal: number | null | undefined): string {
  if (eokVal === null || eokVal === undefined || !Number.isFinite(eokVal)) return '—';
  const abs = Math.abs(eokVal);
  if (abs >= 10000) {
    const jo = Math.floor(abs / 10000);
    const rem = Math.round(abs % 10000);
    const sign = eokVal < 0 ? '-' : '';
    return rem > 0 ? `${sign}${jo.toLocaleString('ko-KR')}조 ${rem.toLocaleString('ko-KR')}억` : `${sign}${jo.toLocaleString('ko-KR')}조`;
  }
  return `${Math.round(eokVal).toLocaleString('ko-KR')}억`;
}

export function formatUsdScale(
  millionUsd: number | null | undefined,
  zeroAsDash = false,
): string {
  if (millionUsd === null || millionUsd === undefined || !Number.isFinite(millionUsd)) return '—';
  if (zeroAsDash && millionUsd <= 0) return '—';
  const abs = Math.abs(millionUsd);
  const sign = millionUsd < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    return `${sign}$${(abs / 1_000_000).toFixed(2)}T`;
  }
  if (abs >= 1_000) {
    return `${sign}$${(abs / 1_000).toFixed(abs >= 10_000 ? 1 : 2)}B`;
  }
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}M`;
}

export function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('ko-KR');
}

export function intervalToKorean(interval: string): string {
  switch (interval) {
    case '60m':
      return '60분봉';
    case '1wk':
      return '주봉';
    case '1mo':
      return '월봉';
    default:
      return '일봉';
  }
}

export function rangeToLabel(range: string): string {
  return range.toUpperCase();
}

export function getCandleColors(mode: CandlePaletteMode) {
  if (mode === 'kr') {
    return {
      upColor: '#ef4444', // Korean style: Red = Up
      downColor: '#3b82f6', // Blue = Down
      wickUpColor: '#ef4444',
      wickDownColor: '#3b82f6',
      upClass: 'text-red-500 dark:text-red-400',
      downClass: 'text-blue-600 dark:text-blue-400',
      volUp: 'rgba(239, 68, 68, 0.55)',
      volDown: 'rgba(59, 130, 246, 0.55)',
    };
  }
  return {
    upColor: '#10b981', // US style: Green = Up
    downColor: '#ef4444', // Red = Down
    wickUpColor: '#10b981',
    wickDownColor: '#ef4444',
    upClass: 'text-emerald-600 dark:text-emerald-400',
    downClass: 'text-red-500 dark:text-red-400',
    volUp: 'rgba(16, 185, 129, 0.55)',
    volDown: 'rgba(239, 68, 68, 0.55)',
  };
}
