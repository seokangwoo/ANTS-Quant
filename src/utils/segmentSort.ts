import type {RegressionSegment} from './regressionEngine';

export type SegmentSortKey =
  | 'id'
  | 'drawStart'
  | 'anchorIdx'
  | 'fitEnd'
  | 'endIdx'
  | 'windowUsed'
  | 'forwardBars'
  | 'anchorSlope'
  | 'slope'
  | 'rSquared'
  | 'touchType';

export type SortDirection = 'asc' | 'desc';

export function getDefaultSortDirection(key: SegmentSortKey): SortDirection {
  if (key === 'touchType') {
    return 'asc';
  }
  return 'desc';
}

const TOUCH_ORDER: Record<RegressionSegment['touchType'], number> = {
  active: 0,
  upper: 1,
  lower: 2,
};

export function sortSegments(
  segments: RegressionSegment[],
  sortKey: SegmentSortKey,
  sortDir: SortDirection,
): RegressionSegment[] {
  const dir = sortDir === 'asc' ? 1 : -1;

  return [...segments].sort((a, b) => {
    if (sortKey === 'touchType') {
      const ta = TOUCH_ORDER[a.touchType] ?? 99;
      const tb = TOUCH_ORDER[b.touchType] ?? 99;
      if (ta !== tb) return (ta - tb) * dir;
      return b.id - a.id;
    }

    const va = a[sortKey];
    const vb = b[sortKey];
    if (va !== vb) {
      return (va - vb) * dir;
    }
    return b.id - a.id;
  });
}
