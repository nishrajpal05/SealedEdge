import { useEffect, useState } from 'react';
import { Market } from './pages/Market';
import { Seller } from './pages/Seller';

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
      // Theme changes still apply for this session when storage is unavailable.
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
  return (
    <>
      <nav className="bar">
        <a href="#/" className="wordmark"><span className="dot" aria-hidden="true" />SealedEdge</a>
        <ThemeToggle />
      </nav>
      {m ? <Seller name={decodeURIComponent(m[1]!)} /> : <Market />}
      <footer className="foot">
        The seal proves a decision was made before it was acted on, and that history has not been altered. It does not prove profit, and before a
        reveal it does not prove decisions came from the hidden spec. Testnet performance is demonstrative. Agent Kit policies are in-process, off-chain checks.
      </footer>
    </>
  );
}
