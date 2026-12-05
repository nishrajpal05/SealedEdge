import { addEnsContracts } from '@ensdomains/ensjs';
import { getResolver } from '@ensdomains/ensjs/public';
import { setRecords } from '@ensdomains/ensjs/wallet/v2';
import { custom, createPublicClient, createWalletClient, type Address } from 'viem';
import { sepolia } from 'viem/chains';
import { MANDATE_KEYS, encodeMandate } from '@sealededge/ens/browser';
import type { Mandate } from '@sealededge/core/browser';

interface Eip1193 { request(args: { method: string; params?: unknown[] }): Promise<unknown> }
const chain = addEnsContracts(sepolia);

const SEPOLIA_CHAIN_HEX = '0xaa36a7';

async function ensureSepolia(ethereum: Eip1193): Promise<void> {
  const current = (await ethereum.request({ method: 'eth_chainId' })) as string | undefined;
  if (current?.toLowerCase() === SEPOLIA_CHAIN_HEX) return;
  try {
    await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] });
  } catch (err) {
    throw new Error(`Switch your wallet network to Sepolia (chainId 11155111) before saving: ${(err as Error).message}`);
  }
}

async function writeRecords(name: string, records: Record<string, string>): Promise<string> {
  const ethereum = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  if (!ethereum) throw new Error('No wallet found. Install MetaMask (or any EIP-1193 wallet).');
  await ensureSepolia(ethereum);
  const transport = custom({ request: ({ method, params }) => ethereum.request({ method, params: [...(params ?? [])] }) });
  const publicClient = createPublicClient({ chain, transport });
  const accounts = await ethereum.request({ method: 'eth_requestAccounts' }) as string[];
  const account = accounts[0] as Address | undefined;
  if (!account) throw new Error('The connected wallet did not return an account.');
  const walletClient = createWalletClient({ chain, transport, account });
  const resolver = await getResolver(publicClient, { name });
  if (!resolver) throw new Error(`${name} has no ENSv2 resolver.`);
  const hash = await setRecords(walletClient, { name, resolverAddress: resolver, texts: Object.entries(records).map(([key, value]) => ({ key, value })) });
  await publicClient.waitForTransactionReceipt({ hash });
  return hash;
}

export const saveMandate = (name: string, mandate: Mandate) => writeRecords(name, encodeMandate(mandate));
export const savePaused = (name: string, paused: boolean) => writeRecords(name, { [MANDATE_KEYS.paused]: String(paused) });