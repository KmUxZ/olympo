// Modo claro u oscuro del tema Olimpo. Se guarda en este navegador; sin elección previa sigue al sistema.
// index.html pone el mismo valor antes de pintar para que la pantalla no parpadee al abrir.
export type Theme = 'light' | 'dark';

const KEY = 'olympo-theme';

export function preferredTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* sin almacenamiento: se usa el del sistema */
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyTheme(theme: Theme, remember = false): void {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#080b14' : '#f6f2ea');
  if (!remember) return;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* el modo vale igual para esta visita */
  }
}
