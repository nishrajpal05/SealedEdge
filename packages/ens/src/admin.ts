import { createSubname, deploySubregistry, deployVerifiableProxy, revokeResolverRoles, revokeRoles, setParent, setRecords, setResolver, setSubregistry } from '@ensdomains/ensjs/wallet/v2';
import { getRecords, getResolver } from '@ensdomains/ensjs/public';
import { getExpiry, getIsEmancipated, getNameRegistries, getNameRoleAccounts, getOwner, getRoleCounts, getTokenId, hasRoles } from '@ensdomains/ensjs/public/v2';
import { registryRoles, RESOLVER_ALL_ROLES, decodeResolverRoleBitmap } from '@ensdomains/ensjs/utils/v2';
import { eacRolesGrantedEventSnippet, permissionedRegistryGetStateSnippet, permissionedRegistryUnsafeTransferSnippet } from '@ensdomains/ensjs-abi/v2/permissionedRegistry';
import { permissionedResolverInitializeSnippet } from '@ensdomains/ensjs-abi/v2/permissionedResolver';
import { proxyDeployedEventSnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory';
import { ExternalCallError, withPolicy } from '@sealededge/core';
import { getAddress, ZeroAddress, type Signer } from 'ethers';
import { encodeFunctionData, labelhash, parseEventLogs, type Address, type Hash } from 'viem';
import { getLogs, simulateContract, waitForTransactionReceipt, writeContract } from 'viem/actions';
import { permissionedResolverSetTextSnippet } from '@ensdomains/ensjs-abi/v2/permissionedResolver';
import { toHex } from 'viem/utils';
import { packetToBytes } from 'viem/ens';
import { DEAD_ADDRESS, SEPOLIA_CHAIN_ID } from './constants';
import { ENS_SEPOLIA_CHAIN, createEnsClients, type EnsPublicClient, type EnsWalletClient } from './v2-client';

const MAX_EXPIRY = (1n << 64n) - 1n;
const POLICY = { timeoutMs: 20_000, retries: 2, isRetryable: () => true };
const read = <T>(label: string, fn: () => Promise<T>) => withPolicy(label, fn, POLICY);

const IMMUTABLE_REGISTRY_ROLES = [
  'ROLE_REGISTRAR', 'ROLE_REGISTRAR_ADMIN', 'ROLE_REGISTER_RESERVED', 'ROLE_REGISTER_RESERVED_ADMIN',
  'ROLE_SET_PARENT', 'ROLE_SET_PARENT_ADMIN', 'ROLE_UNREGISTER', 'ROLE_UNREGISTER_ADMIN',
  'ROLE_RENEW', 'ROLE_RENEW_ADMIN', 'ROLE_SET_SUBREGISTRY', 'ROLE_SET_SUBREGISTRY_ADMIN',
  'ROLE_SET_RESOLVER', 'ROLE_SET_RESOLVER_ADMIN', 'ROLE_CAN_TRANSFER_ADMIN',
  'ROLE_SET_URI', 'ROLE_SET_URI_ADMIN', 'ROLE_UPGRADE', 'ROLE_UPGRADE_ADMIN',
] as const;const IMMUTABLE_RESOLVER_ROLES = decodeResolverRoleBitmap(RESOLVER_ALL_ROLES);

export interface WrappedData {
  owner: string;
  /** ENSv2 has no fuses; retained as zero for compatibility with existing callers. */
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

export interface EnsRootInfo {
  resolver: string;
  data: WrappedData;
  /** Registry that holds the root label in the ENSv2 hierarchy. */
  registryAddress: string;
  /** Registry used for subnames under the root, or address(0) if not deployed. */
  subregistryAddress: string;
}

export class EnsAdmin {
  private clientsPromise?: Promise<{ publicClient: EnsPublicClient; walletClient: EnsWalletClient }>;

  constructor(
    private readonly signer: Signer,
    // Kept for source compatibility. ENSv2 registry addresses are discovered from the hierarchy.
    _addresses: { registry?: string; nameWrapper?: string } = {},
    private readonly roleFromBlock = 0n,
  ) {}

  private async clients(): Promise<{ publicClient: EnsPublicClient; walletClient: EnsWalletClient }> {
    if (!this.clientsPromise) {
      const provider = this.signer.provider;
      if (!provider) throw new Error('ENSv2 signer must be connected to Sepolia');
      this.clientsPromise = createEnsClients(provider, this.signer).then((clients) => {
        if (!clients.walletClient) throw new Error('ENSv2 signer did not create a wallet client');
        return { publicClient: clients.publicClient, walletClient: clients.walletClient };
      });
    }
    return this.clientsPromise;
  }

  private async wait(hash: Hash, label: string) {
    const { publicClient } = await this.clients();
    const receipt = await read(label, () => waitForTransactionReceipt(publicClient, { hash }));
    if (receipt.status !== 'success') throw new ExternalCallError(label, 'REVERTED', 'transaction reverted');
    return receipt;
  }

  async resolver(name: string): Promise<string> {
    const { publicClient } = await this.clients();
    const resolver = await read(`ens.v2.resolver(${name})`, () => getResolver(publicClient, { name }));
    if (!resolver) throw new ExternalCallError(`ens.resolver(${name})`, 'NO_RESOLVER', 'name has no ENSv2 resolver');
    return resolver;
  }
  async data(name: string): Promise<WrappedData> {
    const { publicClient } = await this.clients();
    const owner = await read(`ens.v2.owner(${name})`, () => getOwner(publicClient, { name }));
    const registries = await read(`ens.v2.registries(${name})`, () => getNameRegistries(publicClient, { name }));
    if (registries.length < 2) throw new ExternalCallError(`ens.v2.data(${name})`, 'NOT_REGISTERED', 'name has no ENSv2 registry path');
    const expiry = await read(`ens.v2.expiry(${name})`, () => getExpiry(publicClient, { name, registryAddress: registries[1] }));
    return { owner, fuses: 0, expiry };
  }

  async checkRoot(root: string): Promise<EnsRootInfo> {
    const { publicClient } = await this.clients();
    const network = await read('ens.v2.chainId', () => publicClient.getChainId());
    if (BigInt(network) !== SEPOLIA_CHAIN_ID) throw new ExternalCallError('ens.checkRoot', 'WRONG_CHAIN', `chainId ${network}, expected Sepolia ${SEPOLIA_CHAIN_ID}`);
    const registries = await read(`ens.v2.registries(${root})`, () => getNameRegistries(publicClient, { name: root }));
    if (registries.length < 2 || registries[1] === ZeroAddress) {
      throw new ExternalCallError('ens.checkRoot', 'NOT_V2', `${root} is not registered in the ENSv2 hierarchy`);
    }
    const owner = await read(`ens.v2.owner(${root})`, () => getOwner(publicClient, { name: root }));
    const signerAddress = await this.signer.getAddress();
    if (owner === ZeroAddress) throw new ExternalCallError('ens.checkRoot', 'NOT_V2', `${root} has no active ENSv2 owner`);
    if (getAddress(owner) !== getAddress(signerAddress)) {
      throw new ExternalCallError('ens.checkRoot', 'NOT_OWNER', `${root} is owned by ${owner}, but ENS_MANAGER_KEY controls ${signerAddress}`);
    }
    const resolver = await read(`ens.v2.resolver(${root})`, () => getResolver(publicClient, { name: root }));
    if (!resolver) throw new ExternalCallError('ens.checkRoot', 'NO_RESOLVER', `${root} has no resolver in ENSv2`);
    return {
      resolver,
      data: await this.data(root),
      registryAddress: registries[1]!,
      subregistryAddress: registries[0] ?? ZeroAddress,
    };
  }

  async ensureSubname(root: string, label: string, resolver: string): Promise<boolean> {
    void resolver; // ENSv2 subnames receive a dedicated Permissioned Resolver so their seal is isolated.
    const { publicClient, walletClient } = await this.clients();
    const rootPath = await read(`ens.v2.registries(${root})`, () => getNameRegistries(publicClient, { name: root }));
    if (rootPath.length < 2) throw new ExternalCallError('ens.ensureSubname', 'NOT_V2', `${root} is not registered in ENSv2`);
    const rootRegistry = rootPath[1]! as Address;
    let subregistry = (rootPath[0] ?? ZeroAddress) as Address;
    const rootLabel = root.split('.')[0]!;

    if (subregistry === ZeroAddress) {
      const tx = await deploySubregistry(walletClient, {
        factoryAddress: ENS_SEPOLIA_CHAIN.contracts.ensUserRegistryFactory.address,
        implAddress: ENS_SEPOLIA_CHAIN.contracts.ensUserRegistryImpl.address,
      });
      const receipt = await this.wait(tx, `ens.deploySubregistry(${root})`);
      const deployed = parseEventLogs({ abi: proxyDeployedEventSnippet, logs: receipt.logs })
        .find((event) => event.eventName === 'ProxyDeployed')?.args.proxyAddress;
      if (!deployed) throw new ExternalCallError('ens.deploySubregistry', 'NO_PROXY_EVENT', 'factory receipt did not include ProxyDeployed');
      subregistry = deployed as Address;
      const parentTx = await setParent(walletClient, { registryAddress: subregistry, parentRegistryAddress: rootRegistry, label: rootLabel });
      await this.wait(parentTx, `ens.setParent(${root})`);
      const pointerTx = await setSubregistry(walletClient, { registryAddress: rootRegistry, label: rootLabel, subregistryAddress: subregistry });
      await this.wait(pointerTx, `ens.setSubregistry(${root})`);
    }

    const name = `${label}.${root}`;
    const existingOwner = await read(`ens.v2.owner(${name})`, () => getOwner(publicClient, { name }));
    const existed = existingOwner !== ZeroAddress;
    if (getAddress(existingOwner) === getAddress(DEAD_ADDRESS)) return false;
    if (existed && getAddress(existingOwner) !== getAddress(await this.signer.getAddress())) {
      throw new ExternalCallError('ens.ensureSubname', 'SUBNAME_OWNED', `${name} is already owned by ${existingOwner}`);
    }

    const currentResolver = await read(`ens.v2.resolver(${name})`, () => getResolver(publicClient, { name }));
    let resolverAddress = currentResolver as Address | null;
    if (!resolverAddress || resolverAddress.toLowerCase() === resolver.toLowerCase()) {
      resolverAddress = await this.deployPermissionedResolver(name);
      if (existed) {
        const tx = await setResolver(walletClient, { registryAddress: subregistry, label, resolverAddress: resolverAddress as Address });
        await this.wait(tx, `ens.setResolver(${name})`);
      }
    }

    if (!existed) {
      const tx = await createSubname(walletClient, {
        registryAddress: subregistry,
        label,
        owner: (await this.signer.getAddress()) as Address,
        subregistryAddress: ZeroAddress as Address,
        resolverAddress: resolverAddress as Address,
        roleBitmap: registryRoles.ROLE_CAN_TRANSFER_ADMIN,
        expires: MAX_EXPIRY,
      });
      await this.wait(tx, `ens.register(${name})`);
    }
    return !existed;
  }

  private async deployPermissionedResolver(name: string): Promise<Address> {
    const { publicClient, walletClient } = await this.clients();
    const admin = (await this.signer.getAddress()) as Address;
    const callData = encodeFunctionData({
      abi: permissionedResolverInitializeSnippet,
      functionName: 'initialize',
      args: [[{ account: admin, roleBitmap: RESOLVER_ALL_ROLES }], []],
    });
    const tx = await deployVerifiableProxy(walletClient, {
      factoryAddress: ENS_SEPOLIA_CHAIN.contracts.ensVerifiableFactory.address,
      implAddress: ENS_SEPOLIA_CHAIN.contracts.ensPermissionedResolverImpl.address,
      callData,
    });
    const receipt = await this.wait(tx, `ens.deployPermissionedResolver(${name})`);
    const deployed = parseEventLogs({ abi: proxyDeployedEventSnippet, logs: receipt.logs })
      .find((event) => event.eventName === 'ProxyDeployed')?.args.proxyAddress;
    if (!deployed) throw new ExternalCallError('ens.deployPermissionedResolver', 'NO_PROXY_EVENT', 'factory receipt did not include ProxyDeployed');
    const bytecode = await read(`ens.resolverCode(${name})`, () => publicClient.getCode({ address: deployed }));
    if (!bytecode || bytecode === '0x') throw new ExternalCallError('ens.deployPermissionedResolver', 'NO_CODE', `no code at resolver ${deployed}`);
    return deployed;
  }

  async writeRecords(name: string, resolverAddr: string, records: Record<string, string>): Promise<string[]> {
    void resolverAddr; // Resolve the active resolver each time; never write through a stale address.
    const { publicClient, walletClient } = await this.clients();
    const resolver = await read(`ens.v2.resolver(${name})`, () => getResolver(publicClient, { name }));
    if (!resolver) throw new ExternalCallError(`ens.writeRecords(${name})`, 'NO_RESOLVER', 'name has no resolver');
    const keys = Object.keys(records);
    const current = await read(`ens.v2.records(${name})`, () => getRecords(publicClient, {
      name,
      texts: keys,
      contentHash: false,
      abi: false,
    }));
    const values = new Map(current.texts.map(({ key, value }) => [key, value]));
    const changed = keys.filter((key) => values.get(key) !== records[key]);
    if (changed.length === 0) return [];
    const texts = changed.map((key) => ({ key, value: records[key]! }));
    const tx = await setRecords(walletClient, { name, resolverAddress: resolver, texts });
    await this.wait(tx, `ens.setRecords(${name})`);
    return changed;
  }

  /** ENSv2 has no parent fuse. The compatibility method fails clearly instead of implying a lock occurred. */
  async lockParent(_root: string): Promise<boolean> {
    throw new ExternalCallError('ens.lockParent', 'UNSUPPORTED', 'ENSv2 has no CANNOT_UNWRAP fuse; sealing uses registry and resolver roles');
  }

  async sealSubname(root: string, label: string): Promise<void> {
    const { publicClient, walletClient } = await this.clients();
    const rootPath = await read(`ens.v2.registries(${root})`, () => getNameRegistries(publicClient, { name: root }));
    const registryAddress = rootPath[0];
    if (!registryAddress || registryAddress === ZeroAddress) throw new ExternalCallError('ens.seal', 'NO_SUBREGISTRY', `${root} has no ENSv2 subregistry`);
    const name = `${label}.${root}`;
    const owner = await read(`ens.v2.owner(${name})`, () => getOwner(publicClient, { name }));
    const account = (await this.signer.getAddress()) as Address;
    if (getAddress(owner) === getAddress(DEAD_ADDRESS)) return;
    if (owner === ZeroAddress || getAddress(owner) !== getAddress(account)) {
      throw new ExternalCallError('ens.seal', 'NOT_OWNER', `${name} must be owned by the ENS manager before sealing`);
    }
    const resolver = await read(`ens.v2.resolver(${name})`, () => getResolver(publicClient, { name }));
    if (!resolver) throw new ExternalCallError('ens.seal', 'NO_RESOLVER', `${name} has no resolver`);

    const nameRoleAccounts = await read(`ens.v2.roles(${name})`, () => getNameRoleAccounts(publicClient, { registryAddress, label, fromBlock: this.roleFromBlock }));
    if ([...nameRoleAccounts.keys()].some((holder) => getAddress(holder) !== getAddress(account))) {
      throw new ExternalCallError('ens.seal', 'UNEXPECTED_ROLE_HOLDERS', `${name} has role holders other than the manager; refusing to claim it is sealed`);
    }

    const transferAuthorized = await read(`ens.v2.transferRole(${name})`, () => hasRoles(publicClient, {
      registryAddress,
      label,
      roles: ['ROLE_CAN_TRANSFER_ADMIN'],
      account,
    }));
    if (!transferAuthorized) {
      throw new ExternalCallError('ens.seal', 'TRANSFER_NOT_AUTHORIZED', `${name} lacks ROLE_CAN_TRANSFER_ADMIN; cannot transfer it to the dead address`);
    }

    const tokenId = await read(`ens.v2.tokenId(${name})`, () => getTokenId(publicClient, { registryAddress, label }));
    const rootRoleLogs = await read(`ens.v2.rootRoleAccounts(${root})`, () => getLogs(publicClient, {
      address: registryAddress as Address, events: [eacRolesGrantedEventSnippet], fromBlock: this.roleFromBlock,
    }));
    const rootRoleAccounts = new Map<string, bigint>();
    for (const roleLog of rootRoleLogs) if (roleLog.args.resource === 0n && roleLog.args.account) rootRoleAccounts.set(getAddress(roleLog.args.account), roleLog.args.newRoleBitmap ?? 0n);
    const unexpectedRootHolders = [...rootRoleAccounts].filter(([holder, bitmap]) => bitmap !== 0n && holder !== getAddress(account));
    if (unexpectedRootHolders.length) throw new ExternalCallError('ens.seal', 'UNEXPECTED_ROOT_ROLE_HOLDERS', `subregistry has root roles held by ${unexpectedRootHolders.map(([holder]) => holder).join(', ')}`);
    await read(`ens.v2.simulateUnsafeTransfer(${name})`, () => simulateContract(publicClient, {
      account, address: registryAddress as Address, abi: permissionedRegistryUnsafeTransferSnippet,
      functionName: 'unsafeTransfer', args: [DEAD_ADDRESS as Address, tokenId, '0x'],
    }));

    const state = await read(`ens.v2.state(${name})`, () => publicClient.readContract({
      address: registryAddress as Address, abi: permissionedRegistryGetStateSnippet, functionName: 'getState', args: [BigInt(labelhash(label))],
    }));
    const nameResource = state.resource;
    const ownedNameRoles = (nameRoleAccounts.get(account) ?? []).filter((role) => role !== 'ROLE_WAS_RESERVED');
    if (ownedNameRoles.length) {
      const revokeNameTx = await revokeRoles(walletClient, { registryAddress, roles: ownedNameRoles, account, resource: nameResource });
      await this.wait(revokeNameTx, `ens.revokeNameRoles(${name})`);
    }
    const labelRolesAfterRevoke = await read(`ens.v2.nameRoles(${name})`, () => getRoleCounts(publicClient, { registryAddress, label }));
    const labelRolesCleared = Object.entries(labelRolesAfterRevoke.decoded).every(([role, count]) => role === 'ROLE_WAS_RESERVED' || count === 0);
    if (!labelRolesCleared) throw new ExternalCallError('ens.seal', 'NAME_ROLES_REMAIN', 'name-specific registry roles remain after revocation');
    const revokeRegistryTx = await revokeRoles(walletClient, {
      registryAddress,
      roles: [...IMMUTABLE_REGISTRY_ROLES],
      account,
      resource: 0n,
    });
    await this.wait(revokeRegistryTx, `ens.revokeRegistryRoles(${root})`);
    const emancipated = await read(`ens.v2.emancipated(${root})`, () => getIsEmancipated(publicClient, { registryAddress }));
    const registryRolesAfterRevoke = await read(`ens.v2.rootRoles(${root})`, () => getRoleCounts(publicClient, { registryAddress }));
    const rootRolesCleared = IMMUTABLE_REGISTRY_ROLES.every((role) => registryRolesAfterRevoke.decoded[role] === 0);
    if (!emancipated || !rootRolesCleared) throw new ExternalCallError('ens.seal', 'REGISTRY_NOT_EMANCIPATED', 'dangerous or parent-pointer roles remain on the subregistry');

    const managerResolverRoles = await read(`ens.v2.resolverRoles(${name})`, () => hasRoles(publicClient, {
      resolverAddress: resolver,
      roles: IMMUTABLE_RESOLVER_ROLES,
      account,
    }));
    if (managerResolverRoles) {
      const revokeResolverTx = await revokeResolverRoles(walletClient, {
        resolverAddress: resolver,
        targetAccount: account,
        scope: 'root',
        roles: IMMUTABLE_RESOLVER_ROLES,
      });
      await this.wait(revokeResolverTx, `ens.revokeResolverRoles(${name})`);
    }
    const resolverStillManaged = await read(`ens.v2.resolverRoles(${name})`, () => hasRoles(publicClient, {
      resolverAddress: resolver,
      roles: IMMUTABLE_RESOLVER_ROLES,
      account,
    }));
    if (resolverStillManaged) throw new ExternalCallError('ens.seal', 'RESOLVER_ROLES_REMAIN', 'manager still holds Permissioned Resolver roles');

    const transferTx = await writeContract(walletClient, {
      address: registryAddress,
      abi: permissionedRegistryUnsafeTransferSnippet,
      functionName: 'unsafeTransfer',
      args: [DEAD_ADDRESS as Address, tokenId, '0x'],
    });
    await this.wait(transferTx, `ens.transferToDead(${name})`);
  }

  async verifySealed(name: string, resolverAddr: string): Promise<SealCheck> {
    void resolverAddr;
    const { publicClient } = await this.clients();
    const registries = await read(`ens.v2.registries(${name})`, () => getNameRegistries(publicClient, { name }));
    if (registries.length < 2) throw new ExternalCallError(`ens.verifySealed(${name})`, 'NOT_V2', 'name has no ENSv2 registry path');
    const registryAddress = registries[1]!;
    const owner = await read(`ens.v2.owner(${name})`, () => getOwner(publicClient, { name }));
    const resolver = await read(`ens.v2.resolver(${name})`, () => getResolver(publicClient, { name }));
    if (!resolver) throw new ExternalCallError(`ens.verifySealed(${name})`, 'NO_RESOLVER', 'name has no resolver');
    const manager = (await this.signer.getAddress()) as Address;
    const labels = name.split('.');
    const label = labels[0]!;
    const resolverRoleHeld = await read(`ens.v2.resolverRoles(${name})`, () => hasRoles(publicClient, {
      resolverAddress: resolver,
      roles: IMMUTABLE_RESOLVER_ROLES,
      account: manager,
    }));
    let writeBlocked = false;
    try {
      await publicClient.simulateContract({
        account: manager,
        address: resolver,
        abi: permissionedResolverSetTextSnippet,
        functionName: 'setText',
        args: [toHex(packetToBytes(name)), 'sealededge.probe', 'x'],
      });
    } catch {
      writeBlocked = true;
    }
    const emancipated = await read(`ens.v2.emancipated(${name})`, () => getIsEmancipated(publicClient, { registryAddress }));
    const registryRoles = await read(`ens.v2.rootRoles(${name})`, () => getRoleCounts(publicClient, { registryAddress }));
    const rootRolesCleared = IMMUTABLE_REGISTRY_ROLES.every((role) => registryRoles.decoded[role] === 0);
    const labelRoles = await read(`ens.v2.nameRoles(${name})`, () => getRoleCounts(publicClient, { registryAddress, label }));
    const canSetResolver = await read(`ens.v2.canSetResolver(${name})`, () => hasRoles(publicClient, {
      registryAddress,
      label,
      roles: ['ROLE_SET_RESOLVER'],
      account: manager,
    }));
    const deadOwner = getAddress(owner) === getAddress(DEAD_ADDRESS);
    return {
      ownerIsDead: deadOwner,
      parentCannotControl: emancipated && rootRolesCleared,
      cannotTransfer: deadOwner && emancipated && rootRolesCleared,
      cannotSetResolver: !canSetResolver && labelRoles.decoded.ROLE_SET_RESOLVER === 0 && labelRoles.decoded.ROLE_SET_RESOLVER_ADMIN === 0,
      writeBlocked: writeBlocked && !resolverRoleHeld,
    };
  }
}
