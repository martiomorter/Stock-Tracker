// Runs before the page is painted so the saved theme is applied without a flash.
// Uses the new 4-theme system (terminal, nightwatch, ledger, morningbrief).
// For chart-popup.html, also reads theme/colours from URL params (passed by main window).
(function () {
  var THEMES = {
    terminal: { isDark: true },
    nightwatch: { isDark: true },
    ledger: { isDark: true },
    morningbrief: { isDark: false }
  };
  var DEFAULT_THEME = 'terminal';
  var THEME_ORDER = ['terminal', 'nightwatch', 'ledger', 'morningbrief'];

  var themeId = DEFAULT_THEME;
  var colours = 'default';

  try {
    var storedTheme = localStorage.getItem('theme');
    if (storedTheme && THEMES[storedTheme]) {
      themeId = storedTheme;
    } else {
      // First visit - check system preference
      var prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
      if (prefersLight) {
        themeId = 'morningbrief';
      }
    }

    // Legacy appearance storage migration
    var saved = JSON.parse(localStorage.getItem('lmd-appearance') || '{}');
    if (saved.colours === 'cb') colours = 'cb';

    // Popup window: check URL params for theme passed by main window
    // (Only applies if we're in a popup context with explicit theme params)
    var params = new URLSearchParams(location.search);
    var urlTheme = params.get("theme");
    var urlColours = params.get("colours");
    if (urlTheme && THEMES[urlTheme]) {
      themeId = urlTheme;
    }
    if (urlColours) {
      colours = urlColours;
    }

  } catch (e) {}

  var theme = THEMES[themeId];
  document.documentElement.dataset.theme = themeId;
  document.documentElement.dataset.colours = colours;

  var meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', theme.isDark ? 'dark' : 'light');

  var THEME_FONTS = {
    terminal: 'family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500;600',
    nightwatch: 'family=Geist:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600',
    ledger: 'family=Instrument+Sans:wght@400;500;600&family=Instrument+Serif:ital,wght@0,400;0,500;1,400&family=Newsreader:wght@400;500;600',
    morningbrief: 'family=Instrument+Sans:wght@400;500;600&family=Newsreader:wght@400;500;600&family=DM+Mono:wght@400;500&family=JetBrains+Mono:wght@400;500;600'
  };
  var OVERRIDE_FONTS = {
    geist: 'family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500;600',
    'ibm-plex': 'family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500;600',
    instrument: 'family=Instrument+Sans:wght@400;500;600&family=DM+Mono:wght@400;500'
  };

  function injectFontLink(key, query) {
    if (!query || document.querySelector('link[data-font-key="' + key + '"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?' + query + '&display=swap';
    link.dataset.fontKey = key;
    document.head.appendChild(link);
  }

  window.ensureThemeFonts = function (tId, fId) {
    var t = tId && THEME_FONTS[tId] ? tId : DEFAULT_THEME;
    injectFontLink('theme-' + t, THEME_FONTS[t]);
    if (fId && OVERRIDE_FONTS[fId]) {
      injectFontLink('font-' + fId, OVERRIDE_FONTS[fId]);
    }
  };

  var savedFont = null;
  try { savedFont = localStorage.getItem('lmd-font'); } catch (e) {}
  window.ensureThemeFonts(themeId, savedFont);
})();