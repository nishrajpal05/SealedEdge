import { lazy, Suspense, useEffect, useState } from 'react';
import { Demo } from './pages/Demo';
import { Market } from './pages/Market';
import { Seller } from './pages/Seller';

const Console = lazy(() => import('./pages/Console').then((m) => ({ default: m.Console })));

function useHashRoute(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? 'light');
  const flip = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('se-theme', next);
    } catch {
      /* storage unavailable: the choice just won't persist */
    }
    setTheme(next);
  };
  return (
    <button className="ghost" onClick={flip} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
      {theme === 'dark' ? 'Light' : 'Dark'}
    </button>
  );
}

export function App() {
  const hash = useHashRoute();
  const m = /^#\/s\/(.+)$/.exec(hash);
  const d = /^#\/demo\/([a-z0-9.-]+)$/.exec(hash);
  return (
    <>
      <nav className="bar" aria-label="Primary">
        <a href="#/" className="wordmark"><span className="dot" aria-hidden="true" />SealedEdge</a>
        <div className="nav-links">
          <a href="#/" aria-current={!m && !d && hash !== '#/console' ? 'page' : undefined}>Market</a>
          <a href="#/console" aria-current={hash === '#/console' ? 'page' : undefined}>Owner console</a>
          <a href="#/demo/simulated-momentum" aria-current={d ? 'page' : undefined}>Simulated demo</a>
          <ThemeToggle />
        </div>
      </nav>
      {hash === '#/console' ? (
        <Suspense fallback={<main className="page"><p className="muted">Loading owner console…</p></main>}>
          <Console />
        </Suspense>
      ) : d ? <Demo slug={d[1]!} /> : m ? <Seller name={decodeURIComponent(m[1]!)} /> : <Market />}
      <footer className="foot">
        The seal proves a decision was made before it was acted on, and that history has not been altered. It does not prove profit, and before a
        reveal it does not prove decisions came from the hidden spec. Testnet performance is demonstrative. Agent Kit policies are in-process, off-chain checks.
      </footer>
    </>
  );
}
