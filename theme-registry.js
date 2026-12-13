/**
 * Theme Registry — 4 Themes
 * Each theme defines its character, world, and signature moment
 */
export const THEMES = {
  terminal: {
    id: 'terminal',
    name: 'Terminal',
    description: 'Precise, dense, fast — trading floor aesthetic',
    character: ['precise', 'dense', 'fast'],
    world: 'trading floor, monospace, flicker',
    accent: '#f0f3f6',
    accentName: 'White',
    moment: 'Chart (candles, MAs, volume)',
    signature: 'Live pulse dot',
    fontUI: 'Geist, IBM Plex Sans',
    fontMono: 'Geist Mono, IBM Plex Mono',
    isDark: true,
    preview: {
      bg: '#0a0e13',
      panel: '#111820',
      accent: '#f0f3f6',
      text: '#eef1f4',
      muted: '#7a8a9a'
    }
  },
  nightwatch: {
    id: 'nightwatch',
    name: 'Night Watch',
    description: 'Calm, low-glare, focused — 3am instruments',
    character: ['calm', 'low-glare', 'focused'],
    world: 'dark water, instruments, 3am',
    accent: '#22d3ee',
    accentName: 'Cyan',
    moment: 'Chart glows on crosshair hover',
    signature: 'Cursor crosshair follows price',
    fontUI: 'Geist',
    fontMono: 'JetBrains Mono',
    isDark: true,
    preview: {
      bg: '#05080d',
      panel: '#0b0f16',
      accent: '#22d3ee',
      text: '#e8f0f8',
      muted: '#6b8ba4'
    }
  },
  ledger: {
    id: 'ledger',
    name: 'Ledger',
    description: 'Warm, crafted, deliberate — paper & ink journal',
    character: ['warm', 'crafted', 'deliberate'],
    world: 'paper, ink, desk lamp, worn leather',
    accent: '#c8740e',
    accentName: 'Amber',
    moment: 'Rendered journal spread',
    signature: 'Hand-drawn underline on key figure',
    fontUI: 'Instrument Sans',
    fontDisplay: 'Newsreader, Instrument Serif',
    fontMono: 'Instrument Serif',
    isDark: true,
    preview: {
      bg: '#1a1612',
      panel: '#241e18',
      accent: '#c8740e',
      text: '#f5efe7',
      muted: '#a89d8a'
    }
  },
  morningbrief: {
    id: 'morningbrief',
    name: 'Morning Brief',
    description: 'Editorial, readable, human — broadsheet at sunrise',
    character: ['editorial', 'readable', 'human'],
    world: 'broadsheet, coffee, sunlight',
    accent: '#f97316',
    accentName: 'Coral',
    moment: 'Micro sparkline per row',
    signature: 'Newsreader serif headlines, generous whitespace',
    fontUI: 'Instrument Sans',
    fontDisplay: 'Newsreader',
    fontMono: 'DM Mono, JetBrains Mono',
    isDark: false,
    preview: {
      bg: '#fafafa',
      panel: '#ffffff',
      accent: '#f97316',
      text: '#1a1816',
      muted: '#6b645c'
    }
  }
};

export const DEFAULT_THEME = 'terminal';
export const THEME_ORDER = ['terminal', 'nightwatch', 'ledger', 'morningbrief'];

/**
 * Get theme by ID
 */
export function getTheme(id) {
  return THEMES[id] || THEMES[DEFAULT_THEME];
}

/**
 * Get all themes in order
 */
export function getAllThemes() {
  return THEME_ORDER.map(id => THEMES[id]);
}

/**
 * Apply theme to document (called after paint)
 */
export function applyTheme(themeId) {
  const theme = getTheme(themeId);
  const root = document.documentElement;

  // Remove all theme classes
  THEME_ORDER.forEach(t => root.classList.remove(`theme-${t}`));
  root.classList.add(`theme-${themeId}`);

  // Set data attribute for CSS
  root.setAttribute('data-theme', themeId);

  // Update color-scheme meta
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', theme.isDark ? 'dark' : 'light');

  // Store preference
  localStorage.setItem('theme', themeId);

  // Dispatch event for other modules
  window.dispatchEvent(new CustomEvent('themechange', { detail: { themeId, theme } }));

  return theme;
}

/**
 * Boot theme - runs early before paint to avoid flash
 * Call this from theme-boot.js
 */
export function bootTheme() {
  const stored = localStorage.getItem('theme');
  let themeId = stored && THEMES[stored] ? stored : DEFAULT_THEME;

  // If no stored theme, check system preference for light themes
  if (!stored) {
    const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    if (prefersLight) {
      themeId = 'morningbrief';
    }
  }

  const theme = getTheme(themeId);
  const root = document.documentElement;

  root.setAttribute('data-theme', themeId);
  // Don't override data-colours here - applyAppearance() manages it

  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', theme.isDark ? 'dark' : 'light');

  return themeId;
}

/**
 * Initialize theme from storage (called after DOM ready)
 */
export function initTheme() {
  const themeId = bootTheme();
  applyTheme(themeId);
  return themeId;
}

/**
 * Cycle to next theme
 */
export function cycleTheme() {
  const current = localStorage.getItem('theme') || DEFAULT_THEME;
  const currentIndex = THEME_ORDER.indexOf(current);
  const nextIndex = (currentIndex + 1) % THEME_ORDER.length;
  return applyTheme(THEME_ORDER[nextIndex]);
}

// Expose on window for non-module scripts (dashboard.js)
if (typeof window !== 'undefined') {
  window.ThemeRegistry = {
    THEMES,
    DEFAULT_THEME,
    THEME_ORDER,
    getTheme,
    getAllThemes,
    applyTheme,
    bootTheme,
    initTheme,
    cycleTheme
  };
}