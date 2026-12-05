export const DEAD_ADDRESS = '0x000000000000000000000000000000000000dEaD';
export const SEPOLIA_CHAIN_ID = 11155111n;

export const RECORD_KEYS = {
  capabilities: 'sealededge.capabilities',
  endpoint: 'sealededge.endpoint',
  agent: 'sealededge.agent',
  band: 'sealededge.band',
  price: 'sealededge.price',
  topic: 'sealededge.topic',
  seal: 'sealededge.seal',
} as const;

export const MANDATE_KEYS = {
  maxPerStrategy: 'sealededge.mandate.maxPerStrategy',
  maxDrawdownPct: 'sealededge.mandate.maxDrawdownPct',
  paused: 'sealededge.mandate.paused',
} as const;
