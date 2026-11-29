import { useLayoutEffect, useState } from 'react';

type Theme = 'light' | 'dark' | 'system';
const themeKey = 'exchange-standup.theme';

function parseTheme(value: string | null): Theme {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function savedTheme(): Theme {
  try {
    return parseTheme(localStorage.getItem(themeKey));
  } catch {
    return 'system';
  }
}

export function ThemeSelect() {
  const [theme, setTheme] = useState(savedTheme);

  useLayoutEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    function applyTheme() {
      document.documentElement.dataset.theme = theme === 'system'
        ? (system.matches ? 'dark' : 'light')
        : theme;
    }
    applyTheme();
    if (theme === 'system') system.addEventListener('change', applyTheme);
    return () => system.removeEventListener('change', applyTheme);
  }, [theme]);

  useLayoutEffect(() => {
    function syncTheme(event: StorageEvent) {
      if (event.key === themeKey || event.key === null) setTheme(savedTheme());
    }
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);

  return <select className="theme-select" aria-label="Color theme" value={theme} onChange={event => {
    const next = parseTheme(event.currentTarget.value);
    setTheme(next);
    try {
      localStorage.setItem(themeKey, next);
    } catch {
      // Keep the current tab's selection when storage is unavailable.
    }
  }}>
    <option value="system">System</option>
    <option value="light">Light</option>
    <option value="dark">Dark</option>
  </select>;
}
