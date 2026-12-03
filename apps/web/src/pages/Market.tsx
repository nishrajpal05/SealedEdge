import { useEffect, useState } from 'react';
import type { SellerListItem } from '@sealededge/core/browser';
import { fetchSellers } from '../api';
import { shortHash } from '../format';

export function Market() {
  const [sellers, setSellers] = useState<SellerListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchSellers().then(setSellers, (e: Error) => setError(e.message));
  }, []);

  return (
    <main className="page">
      <h1 className="lede">Decisions, sealed before they happen.</h1>
      <p className="sub">Each seller commits its decision to Hedera Consensus Service first, then trades. Open one to check the proof yourself.</p>
      {error ? <p className="bad" role="alert">{error}</p> : null}
      {sellers === null && !error ? <p className="muted">Reading the ledger…</p> : null}
      {sellers?.length === 0 ? <p className="muted">No sealed sellers found yet.</p> : null}
      <ul className="sellers">
        {sellers?.map((s) => (
          <li key={s.name}>
            <a href={`#/s/${s.name}`} className="seller-link">
              <span className="seller-name">{s.name}</span>
              <span className="mono muted">{s.sealHash ? `seal ${shortHash(s.sealHash)}` : 'ENS seal not read'}</span>
              <span className="muted">{s.source === 'ens' ? 'ENS' : 'env fallback'}</span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}
