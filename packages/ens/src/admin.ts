import { Contract, MaxUint256, ZeroAddress, getAddress, id as keccak, namehash, type Signer } from 'ethers';
import { ExternalCallError } from '@sealededge/core';
import { DEAD_ADDRESS, DEFAULT_NAME_WRAPPER, DEFAULT_REGISTRY, Fuse, SEAL_FUSES } from './constants';
import { nameWrapperAbi, registryAbi, resolverAbi, resolverIface } from './abi';

export interface WrappedData {
  owner: string;
  fuses: number;
  expiry: bigint;
}

export interface SealCheck {
  ownerIsDead: boolean;
  parentCannotControl: boolean;
  cannotTransfer: boolean;
  cannotSetResolver: boolean;
 
  writeBlocked: boolean;
}

export const isSealed = (c: SealCheck) => Object.values(c).every(Boolean);

export class EnsAdmin {
  readonly registry: Contract;
  readonly wrapper: Contract;

  constructor(
    private readonly signer: Signer,
    addresses: { registry?: string; nameWrapper?: string } = {},
  ) {
    this.registry = new Contract(addresses.registry ?? DEFAULT_REGISTRY, registryAbi, signer);
    this.wrapper = new Contract(addresses.nameWrapper ?? DEFAULT_NAME_WRAPPER, nameWrapperAbi, signer);
  }

  async data(name: string): Promise<WrappedData> {
    const [owner, fuses, expiry] = (await this.wrapper.getFunction('getData')(BigInt(namehash(name)))) as [string, bigint, bigint];
    return { owner, fuses: Number(fuses), expiry };
  }

  async checkRoot(root: string): Promise<{ resolver: string; data: WrappedData }> {
    const signerAddr = getAddress(await this.signer.getAddress());
    const wrapperRegistry = (await this.wrapper.getFunction('ens')()) as string;
    if (getAddress(wrapperRegistry) !== getAddress(this.registry.target as string)) {
      throw new ExternalCallError('ens.checkRoot', 'MISCONFIGURED', `NameWrapper points at registry ${wrapperRegistry}, expected ${String(this.registry.target)}`);
    }
    const node = namehash(root);
    const registryOwner = (await this.registry.getFunction('owner')(node)) as string;
    if (getAddress(registryOwner) !== getAddress(this.wrapper.target as string)) {
      throw new ExternalCallError('ens.checkRoot', 'NOT_WRAPPED', `${root} is not wrapped (registry owner ${registryOwner}). Wrap it in the ENS app first.`);
    }
    const data = await this.data(root);
    if (getAddress(data.owner) !== signerAddr) {
      throw new ExternalCallError('ens.checkRoot', 'NOT_OWNER', `${root} is owned by ${data.owner}, but ENS_MANAGER_KEY controls ${signerAddr}`);
    }
    const resolver = (await this.registry.getFunction('resolver')(node)) as string;
    if (resolver === ZeroAddress) throw new ExternalCallError('ens.checkRoot', 'NO_RESOLVER', `${root} has no resolver; set one in the ENS app`);
    return { resolver, data };
  }

 
  async ensureSubname(root: string, label: string, resolver: string): Promise<boolean> {
    const sub = `${label}.${root}`;
    const owner = (await this.registry.getFunction('owner')(namehash(sub))) as string;
    if (owner !== ZeroAddress) return false;
    const tx = await this.wrapper.getFunction('setSubnodeRecord')(namehash(root), label, await this.signer.getAddress(), resolver, 0, 0, MaxUint256 >> 192n);
    await tx.wait();
    return true;
  }

  async writeRecords(name: string, resolverAddr: string, records: Record<string, string>): Promise<string[]> {
    const node = namehash(name);
    const resolver = new Contract(resolverAddr, resolverAbi, this.signer);
    const changed: string[] = [];
    for (const [key, value] of Object.entries(records)) {
      if ((await resolver.getFunction('text')(node, key)) !== value) changed.push(key);
    }
    if (changed.length === 0) return [];
    const calls = changed.map((k) => resolverIface.encodeFunctionData('setText', [node, k, records[k]]));
    const tx = await resolver.getFunction('multicall')(calls);
    await tx.wait();
    return changed;
  }

  
  async lockParent(root: string): Promise<boolean> {
    const { fuses } = await this.data(root);
    if (fuses & Fuse.CANNOT_UNWRAP) return false;
    const tx = await this.wrapper.getFunction('setFuses')(namehash(root), Fuse.CANNOT_UNWRAP);
    await tx.wait();
    return true;
  }

 
  async sealSubname(root: string, label: string): Promise<void> {
    const sub = `${label}.${root}`;
    const rootData = await this.data(root);
    if (!(rootData.fuses & Fuse.CANNOT_UNWRAP)) {
      throw new ExternalCallError('ens.seal', 'PARENT_UNLOCKED', `${root} must burn CANNOT_UNWRAP first (run setup:ens --seal --lock-parent; irreversible)`);
    }
    const cur = await this.data(sub);
    if (getAddress(cur.owner) !== getAddress(DEAD_ADDRESS)) {
      const me = await this.signer.getAddress();
      const tx = await this.wrapper.getFunction('safeTransferFrom')(me, DEAD_ADDRESS, BigInt(namehash(sub)), 1, '0x');
      await tx.wait();
    }
    const tx = await this.wrapper.getFunction('setChildFuses')(namehash(root), keccak(label), SEAL_FUSES, rootData.expiry);
    await tx.wait();
  }

  async verifySealed(name: string, resolverAddr: string): Promise<SealCheck> {
    const d = await this.data(name);
    const resolver = new Contract(resolverAddr, resolverAbi, this.signer);
    let writeBlocked = false;
    try {
      await resolver.getFunction('setText').staticCall(namehash(name), 'sealededge.probe', 'x');
    } catch {
      writeBlocked = true;
    }
    return {
      ownerIsDead: getAddress(d.owner) === getAddress(DEAD_ADDRESS),
      parentCannotControl: (d.fuses & Fuse.PARENT_CANNOT_CONTROL) !== 0,
      cannotTransfer: (d.fuses & Fuse.CANNOT_TRANSFER) !== 0,
      cannotSetResolver: (d.fuses & Fuse.CANNOT_SET_RESOLVER) !== 0,
      writeBlocked,
    };
  }
}
