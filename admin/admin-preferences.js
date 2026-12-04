'use strict';

(() => {
  const DISPLAY_SCALE_KEY = 'rafa-admin-display-scale';
  const FONT_SIZE_KEY = 'rafa-admin-font-size';
  const DISPLAY_SCALE_LEVELS = [60, 80, 100, 120, 140, 160, 180, 200];
  const FONT_SIZE_LEVELS = {
    small: 0.9,
    default: 1,
    large: 1.1
  };
  const LEGACY_DISPLAY_SCALES = new Map([
    [0.8, 80],
    [0.9, 100],
    [1, 100],
    [1.1, 120],
    [1.2, 120],
    [1.3, 120]
  ]);
  let displayScale = readDisplayScale();
  let fontSize = readFontSize();

  function readDisplayScale() {
    try {
      const saved = window.localStorage.getItem(DISPLAY_SCALE_KEY);
      if (saved === null) return 100;
      const value = Number(saved);
      if (DISPLAY_SCALE_LEVELS.includes(value)) return value;
      if (LEGACY_DISPLAY_SCALES.has(value)) return LEGACY_DISPLAY_SCALES.get(value);
      console.warn('Ignoring an invalid saved admin display size.');
    } catch (error) {
      console.error('Unable to read the saved admin display size.', error);
    }
    return 100;
  }

  function readFontSize() {
    try {
      const saved = window.localStorage.getItem(FONT_SIZE_KEY);
      if (saved === null) return 'default';
      if (Object.prototype.hasOwnProperty.call(FONT_SIZE_LEVELS, saved)) return saved;
      console.warn('Ignoring an invalid saved admin font size.');
    } catch (error) {
      console.error('Unable to read the saved admin font size.', error);
    }
    return 'default';
  }

  function applyPreferences() {
    const root = document.documentElement;
    root.style.setProperty('--admin-display-scale', String(displayScale / 100));
    root.style.setProperty('--admin-font-scale', String(FONT_SIZE_LEVELS[fontSize]));
    root.style.setProperty('--admin-display-px', `calc(1px * var(--admin-display-scale))`);
    root.style.setProperty('--admin-display-rem', `calc(1rem * var(--admin-display-scale))`);
    root.style.setProperty('--admin-font-px', `calc(1px * var(--admin-font-scale))`);
    root.style.setProperty('--admin-font-rem', `calc(1rem * var(--admin-font-scale))`);
    root.dataset.displayScale = String(displayScale);
    root.dataset.fontSize = fontSize;
  }

  function save(key, value, label) {
    try {
      window.localStorage.setItem(key, String(value));
      return true;
    } catch (error) {
      console.error(`Unable to save the admin ${label}.`, error);
      return false;
    }
  }

  applyPreferences();

  window.rafaAdminPreferences = Object.freeze({
    getDisplayScale: () => displayScale,
    getFontSize: () => fontSize,
    setDisplayScale(value) {
      if (!DISPLAY_SCALE_LEVELS.includes(value)) {
        console.warn('Ignoring an unsupported admin display size.');
        return false;
      }
      displayScale = value;
      applyPreferences();
      return save(DISPLAY_SCALE_KEY, value, 'display size');
    },
    setFontSize(value) {
      if (!Object.prototype.hasOwnProperty.call(FONT_SIZE_LEVELS, value)) {
        console.warn('Ignoring an unsupported admin font size.');
        return false;
      }
      fontSize = value;
      applyPreferences();
      return save(FONT_SIZE_KEY, value, 'font size');
    }
  });
})();
