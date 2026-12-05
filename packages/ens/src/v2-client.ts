import { addEnsContracts } from '@ensdomains/ensjs';
import type { Provider, Signer } from 'ethers';
import { createPublicClient, createWalletClient, custom, type Address } from 'viem';
import { sepolia } from 'viem/chains';

export const ENS_SEPOLIA_CHAIN = addEnsContracts(sepolia);
type RpcProvider = Provider & { send?: (method: string, params: unknown[]) => Promise<unknown> };

/** Bridge ethers providers/signers to ENSjs's viem actions without exposing private keys. */
export async function createEnsClients(provider: Provider, signer?: Signer) {
  const rpc = provider as RpcProvider;
  if (typeof rpc.send !== 'function') throw new Error('ENSv2 requires an ethers JSON-RPC provider with send()');
  const transport = custom({
    request: async ({ method, params }) => {
      if (method === 'eth_sendTransaction' && signer) {
        const tx = (params as readonly [Record<string, string | undefined>])[0]!;
        const receipt = await signer.sendTransaction({
          to: tx.to,
          data: tx.data,
          value: tx.value ? BigInt(tx.value) : undefined,
          gasLimit: tx.gas ? BigInt(tx.gas) : undefined,
          nonce: tx.nonce ? Number(BigInt(tx.nonce)) : undefined,
          gasPrice: tx.gasPrice ? BigInt(tx.gasPrice) : undefined,
          maxFeePerGas: tx.maxFeePerGas ? BigInt(tx.maxFeePerGas) : undefined,
          maxPriorityFeePerGas: tx.maxPriorityFeePerGas ? BigInt(tx.maxPriorityFeePerGas) : undefined,
        });
        return receipt.hash;
      }
      return rpc.send!(method, [...(params ?? [])]);
    },
  });
  const publicClient = createPublicClient({ chain: ENS_SEPOLIA_CHAIN, transport });
  if (!signer) return { publicClient, walletClient: undefined };
  const account = (await signer.getAddress()) as Address;
  const walletClient = createWalletClient({ chain: ENS_SEPOLIA_CHAIN, account, transport });
  return { publicClient, walletClient };
}

export type EnsPublicClient = Awaited<ReturnType<typeof createEnsClients>>['publicClient'];
export type EnsWalletClient = NonNullable<Awaited<ReturnType<typeof createEnsClients>>['walletClient']>;
