export type AppThemeId =
  | 'dark'
  | 'light'
  | 'crt'
  | 'win95'
  | 'synthwave'
  | 'ebook'
  | 'pda'
  | 'bloomberg'
  | 'pixel';

export interface AppThemeSpec {
  id: AppThemeId;
  shortLabel: string;
  label: string;
  isDarkSurface: boolean;
  bg: string;
  surface: string;
  surfaceAlt: string;
  text: string;
  textMuted: string;
  accent: string;
  border: string;
  chartGrid: string;
  chartUp?: string;
  chartDown?: string;
  chartWick?: string;
  lineColor: string;
}

export const APP_THEMES: Record<AppThemeId, AppThemeSpec> = {
  dark: {
    id: 'dark',
    shortLabel: 'DARK',
    label: '다크',
    isDarkSurface: true,
    bg: '#0B0F14',
    surface: '#0D1219',
    surfaceAlt: '#11161D',
    text: '#E2E8F0',
    textMuted: '#94A3B8',
    accent: '#3B82F6',
    border: 'rgba(148, 163, 184, 0.16)',
    chartGrid: 'rgba(148, 163, 184, 0.07)',
    lineColor: '#3B82F6',
  },
  light: {
    id: 'light',
    shortLabel: 'LIGHT',
    label: '라이트',
    isDarkSurface: false,
    bg: '#F8FAFC',
    surface: '#FFFFFF',
    surfaceAlt: '#F1F5F9',
    text: '#0F172A',
    textMuted: '#475569',
    accent: '#2563EB',
    border: 'rgba(15, 23, 42, 0.12)',
    chartGrid: 'rgba(15, 23, 42, 0.05)',
    lineColor: '#2563EB',
  },
  crt: {
    id: 'crt',
    shortLabel: 'CRT',
    label: 'CRT 그린 터미널',
    isDarkSurface: true,
    bg: '#0d0208',
    surface: '#041409',
    surfaceAlt: '#071f0e',
    text: '#00ff41',
    textMuted: '#00b830',
    accent: '#00ff41',
    border: '#00ff41',
    chartGrid: 'rgba(0, 255, 65, 0.09)',
    chartUp: '#00ff41',
    chartDown: '#004d18',
    chartWick: '#00ff41',
    lineColor: '#00ff41',
  },
  win95: {
    id: 'win95',
    shortLabel: 'WIN',
    label: 'Windows 95 클래식',
    isDarkSurface: false,
    bg: '#008080',
    surface: '#c0c0c0',
    surfaceAlt: '#d4d0c8',
    text: '#000000',
    textMuted: '#2b2b2b',
    accent: '#000080',
    border: '#808080',
    chartGrid: 'rgba(0, 0, 0, 0.10)',
    chartUp: '#008000',
    chartDown: '#800000',
    chartWick: '#000000',
    lineColor: '#000080',
  },
  synthwave: {
    id: 'synthwave',
    shortLabel: 'SYNTH',
    label: '신스웨이브 네온',
    isDarkSurface: true,
    bg: '#2b0633',
    surface: '#23052b',
    surfaceAlt: '#33083d',
    text: '#ff66ff',
    textMuted: '#e08be0',
    accent: '#00ffff',
    border: '#00ffff',
    chartGrid: 'rgba(0, 255, 255, 0.09)',
    chartUp: '#00ffff',
    chartDown: '#ff00ff',
    chartWick: '#00ffff',
    lineColor: '#00ffff',
  },
  ebook: {
    id: 'ebook',
    shortLabel: 'E-INK',
    label: 'E-INK 페이퍼',
    isDarkSurface: false,
    bg: '#f8f8f8',
    surface: '#ffffff',
    surfaceAlt: '#f0f0f0',
    text: '#111111',
    textMuted: '#555555',
    accent: '#000000',
    border: '#111111',
    chartGrid: 'rgba(0, 0, 0, 0.06)',
    chartUp: '#ffffff',
    chartDown: '#111111',
    chartWick: '#111111',
    lineColor: '#111111',
  },
  pda: {
    id: 'pda',
    shortLabel: 'PDA',
    label: '레트로 PDA LCD',
    isDarkSurface: false,
    bg: '#8a9a5b',
    surface: '#94a86b',
    surfaceAlt: '#7e8f53',
    text: '#000000',
    textMuted: '#1f2611',
    accent: '#000000',
    border: '#000000',
    chartGrid: 'rgba(0, 0, 0, 0.12)',
    chartUp: '#c8d6a3',
    chartDown: '#111608',
    chartWick: '#000000',
    lineColor: '#000000',
  },
  bloomberg: {
    id: 'bloomberg',
    shortLabel: 'BBG',
    label: '블룸버그 터미널',
    isDarkSurface: true,
    bg: '#000000',
    surface: '#050505',
    surfaceAlt: '#111111',
    text: '#ffb900',
    textMuted: '#cc9400',
    accent: '#00ffff',
    border: '#333333',
    chartGrid: 'rgba(255, 185, 0, 0.07)',
    chartUp: '#00ff00',
    chartDown: '#ff0000',
    chartWick: '#ffb900',
    lineColor: '#00ffff',
  },
  pixel: {
    id: 'pixel',
    shortLabel: 'PX',
    label: '픽셀 아케이드',
    isDarkSurface: true,
    bg: '#1a1a2e',
    surface: '#16213e',
    surfaceAlt: '#0f3460',
    text: '#ffff00',
    textMuted: '#d9d955',
    accent: '#00ffff',
    border: '#ffff00',
    chartGrid: 'rgba(255, 255, 0, 0.07)',
    chartUp: '#00ff00',
    chartDown: '#ff0000',
    chartWick: '#ffff00',
    lineColor: '#00ffff',
  },
};

export const THEME_ORDER: AppThemeId[] = [
  'dark',
  'light',
  'crt',
  'win95',
  'synthwave',
  'ebook',
  'pda',
  'bloomberg',
  'pixel',
];

export function isValidAppTheme(value: unknown): value is AppThemeId {
  return typeof value === 'string' && value in APP_THEMES;
}

export function getAppThemeSpec(id: AppThemeId): AppThemeSpec {
  return APP_THEMES[id] ?? APP_THEMES.dark;
}
