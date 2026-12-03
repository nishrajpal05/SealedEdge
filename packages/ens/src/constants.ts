
export const DEFAULT_REGISTRY = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
export const DEFAULT_NAME_WRAPPER = '0x0635513f179D50A207757E05759CbD106d7dFcE8';
export const DEAD_ADDRESS = '0x000000000000000000000000000000000000dEaD';
export const SEPOLIA_CHAIN_ID = 11155111n;


export const Fuse = {
  CANNOT_UNWRAP: 1,
  CANNOT_BURN_FUSES: 2,
  CANNOT_TRANSFER: 4,
  CANNOT_SET_RESOLVER: 8,
  CANNOT_SET_TTL: 16,
  CANNOT_CREATE_SUBDOMAIN: 32,
  PARENT_CANNOT_CONTROL: 65536,
} as const;

export const SEAL_FUSES =
  Fuse.PARENT_CANNOT_CONTROL |
  Fuse.CANNOT_UNWRAP |
  Fuse.CANNOT_BURN_FUSES |
  Fuse.CANNOT_TRANSFER |
  Fuse.CANNOT_SET_RESOLVER |
  Fuse.CANNOT_SET_TTL |
  Fuse.CANNOT_CREATE_SUBDOMAIN;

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
