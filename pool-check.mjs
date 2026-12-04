/* global process, fetch, console */
const id = process.argv[2] ?? '0.0.8648678';
const m = 'https://testnet.mirrornode.hedera.com/api/v1';
const api = await (await fetch('https://test-api.saucerswap.finance/pools')).json();
const p = api.find((x) => x.contractId === id);
console.log('API:', p && [p.tokenA.symbol, p.tokenA.id, p.tokenA.decimals, p.tokenReserveA, p.tokenB.symbol, p.tokenB.id, p.tokenB.decimals, p.tokenReserveB].join(' | '));
const c = await (await fetch(`${m}/contracts/${id}`)).json();
const r = await fetch(`${m}/contracts/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: c.evm_address, data: '0x0902f1ac' }) });
const j = await r.json();
const h = j.result.slice(2);
console.log('on-chain reserve0', BigInt('0x' + h.slice(0, 64)).toString(), 'reserve1', BigInt('0x' + h.slice(64, 128)).toString());
