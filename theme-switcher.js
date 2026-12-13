/**
 * Theme Switcher UI Component
 * Dropdown with live preview swatches
 * Uses window.ThemeRegistry exposed by theme-registry.js
 */

function getThemes() {
  return window.ThemeRegistry?.getAllThemes() || [];
}

function applyTheme(themeId) {
  return window.ThemeRegistry?.applyTheme(themeId);
}

function getCurrentThemeId() {
  return localStorage.getItem('theme') || window.ThemeRegistry?.DEFAULT_THEME || 'terminal';
}

export function createThemeSwitcher() {
  const themes = getThemes();
  const currentId = getCurrentThemeId();
  const currentTheme = themes.find(t => t.id === currentId) || themes[0];

  const wrapper = document.createElement('div');
  wrapper.className = 'theme-switcher';
  wrapper.innerHTML = `
    <button class="theme-switcher-trigger" aria-label="Change theme" aria-expanded="false" aria-haspopup="listbox" title="Theme: ${currentTheme?.name || 'Terminal'}">
      <svg class="icon icon-palette" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/>
        <circle cx="18.5" cy="4.5" r=".5" fill="currentColor"/>
        <circle cx="11.5" cy="10.5" r=".5" fill="currentColor"/>
        <circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>
        <circle cx="17.5" cy="12.5" r=".5" fill="currentColor"/>
        <circle cx="5.5" cy="16.5" r=".5" fill="currentColor"/>
        <circle cx="20.5" cy="19.5" r=".5" fill="currentColor"/>
        <circle cx="9.5" cy="20.5" r=".5" fill="currentColor"/>
        <path d="M12 3C6.48 3 2 7.48 2 13s4.48 10 10 10 10-4.48 10-10S17.52 3 12 3z" stroke="currentColor" stroke-width="1.5" fill="none"/>
      </svg>
      <span class="theme-switcher-label" aria-hidden="true">${currentTheme?.name || 'Terminal'}</span>
      <svg class="icon icon-chevron-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <polyline points="6 9 12 15 18 9"/>
      </svg>
    </button>
  `;

  const trigger = wrapper.querySelector('.theme-switcher-trigger');

  // Create dropdown as portal (appended to body)
  const dropdown = document.createElement('div');
  dropdown.className = 'theme-switcher-dropdown';
  dropdown.setAttribute('role', 'listbox');
  dropdown.setAttribute('aria-label', 'Select theme');
  dropdown.hidden = true;
  dropdown.innerHTML = themes.map(t => `
    <button class="theme-option ${t.id === currentId ? 'active' : ''}" role="option" data-theme="${t.id}" aria-selected="${t.id === currentId}">
      <div class="theme-preview">
        <div class="theme-swatch-bg"></div>
        <div class="theme-swatch-panel"></div>
        <div class="theme-swatch-accent"></div>
      </div>
      <div class="theme-info">
        <span class="theme-name">${t.name}</span>
        <span class="theme-desc">${t.description}</span>
      </div>
    </button>
  `).join('');

  document.body.appendChild(dropdown);

  const options = dropdown.querySelectorAll('.theme-option');

  function positionDropdown() {
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const dropdownHeight = 420; // max-height

    // Let dropdown size to content first
    dropdown.style.minWidth = '';
    dropdown.style.maxWidth = '';
    dropdown.style.width = 'auto';

    // Force layout to measure content
    const wasHidden = dropdown.hidden;
    dropdown.hidden = false;
    const contentWidth = dropdown.offsetWidth;
    dropdown.hidden = wasHidden;

    const dropdownWidth = Math.max(300, contentWidth);

    let left = rect.left;
    let top = rect.bottom + 4;

    // Horizontal boundary check
    if (left + dropdownWidth > viewportWidth - 8) {
      left = viewportWidth - dropdownWidth - 8;
    }
    if (left < 8) left = 8;

    // Vertical boundary check - flip up if not enough space below
    if (top + dropdownHeight > viewportHeight - 8) {
      top = rect.top - dropdownHeight - 4;
    }
    if (top < 8) top = 8;

    dropdown.style.left = `${left}px`;
    dropdown.style.top = `${top}px`;
    dropdown.style.minWidth = `${dropdownWidth}px`;
    dropdown.style.maxWidth = `${Math.min(dropdownWidth, viewportWidth - 16)}px`;
  }

  // Close all dropdowns (global helper)
  function closeAllDropdowns() {
    document.querySelectorAll('.theme-switcher-dropdown, .font-switcher-dropdown').forEach(d => {
      if (!d.hidden) d.hidden = true;
    });
    document.querySelectorAll('.theme-switcher-trigger, .font-switcher-trigger').forEach(t => {
      t.setAttribute('aria-expanded', 'false');
    });
  }
  // Expose globally for font switcher
  window.closeAllDropdowns = closeAllDropdowns;

  function openDropdown() {
    closeAllDropdowns();
    positionDropdown();
    dropdown.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    // Re-position on scroll/resize
    window.addEventListener('scroll', positionDropdown, { passive: true });
    window.addEventListener('resize', positionDropdown);
  }

  function closeDropdown() {
    dropdown.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    window.removeEventListener('scroll', positionDropdown);
    window.removeEventListener('resize', positionDropdown);
  }

  // Toggle dropdown
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (dropdown.hidden) {
      openDropdown();
    } else {
      closeDropdown();
    }
  });

  // Select theme
  options.forEach(opt => {
    opt.addEventListener('click', () => {
      const themeId = opt.dataset.theme;
      applyTheme(themeId);
      updateSwitcher(wrapper, themeId);
      closeDropdown();
    });
  });

  // Close on outside click
  document.addEventListener('click', (e) => {
    if (!wrapper.contains(e.target) && !dropdown.contains(e.target)) {
      closeDropdown();
    }
  });

  // Keyboard navigation
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      trigger.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (dropdown.hidden) {
        openDropdown();
      }
      options[0]?.focus();
    } else if (e.key === 'Escape') {
      closeDropdown();
      trigger.focus();
    }
  });

  options.forEach((opt, i) => {
    opt.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        options[(i + 1) % options.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        options[(i - 1 + options.length) % options.length]?.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        opt.click();
      } else if (e.key === 'Escape') {
        closeDropdown();
        trigger.focus();
      }
    });
  });

  // Cleanup on wrapper removal
  const observer = new MutationObserver(() => {
    if (!document.body.contains(wrapper)) {
      dropdown.remove();
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  return wrapper;
}

function updateSwitcher(wrapper, themeId) {
  const themes = getThemes();
  const theme = themes.find(t => t.id === themeId);
  if (!theme) return;

  const trigger = wrapper.querySelector('.theme-switcher-trigger');
  const label = wrapper.querySelector('.theme-switcher-label');
  const options = wrapper.querySelectorAll('.theme-option');

  label.textContent = theme.name;
  trigger.title = `Theme: ${theme.name}`;

  options.forEach(opt => {
    const active = opt.dataset.theme === themeId;
    opt.classList.toggle('active', active);
    opt.setAttribute('aria-selected', active);
  });
}

/**
 * CSS for theme switcher (inject once)
 */
export const themeSwitcherCSS = `
.theme-switcher {
  display: inline-flex;
  align-items: center;
}

.theme-switcher-trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-3);
  height: var(--height-control);
  min-width: 140px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--panel-2);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--duration-fast) var(--ease), border-color var(--duration-fast) var(--ease);
  width: auto;
}

.theme-switcher-trigger:hover {
  background: var(--hover);
  border-color: var(--border-strong);
}

.theme-switcher-trigger[aria-expanded="true"] {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.theme-switcher-trigger:active {
  transform: translateY(1px) scale(0.98);
  background: var(--active);
  box-shadow: var(--shadow-btn-active, 0 2px 4px rgba(0,0,0,.25) inset);
}

.theme-switcher-trigger .icon {
  width: var(--icon-sm);
  height: var(--icon-sm);
  flex-shrink: 0;
  stroke-width: 1.5;
}

.theme-switcher-dropdown {
  position: fixed;
  min-width: 300px;
  max-height: 420px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--panel);
  box-shadow: var(--shadow-modal);
  z-index: 10000;
  padding: var(--space-2);
  animation: themeDropdownIn 120ms var(--ease-out);
}

@keyframes themeDropdownIn {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}

.theme-option {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease), border-color var(--duration-fast) var(--ease);
}

.theme-option:hover {
  background: var(--panel-2);
  border-color: var(--border);
}

.theme-option.active {
  background: var(--accent-soft);
  border-color: var(--accent);
}

.theme-preview {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 44px;
  height: 32px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  flex-shrink: 0;
}

.theme-swatch-bg { height: 50%; }
.theme-swatch-panel { height: 30%; }
.theme-swatch-accent { height: 20%; }

.theme-info { min-width: 0; flex: 1; }
.theme-name { display: block; font-size: 13px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.theme-desc { display: block; font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

// Expose for dashboard.js
if (typeof window !== 'undefined') {
  window.ThemeSwitcher = {
    createThemeSwitcher,
    themeSwitcherCSS
  };
}