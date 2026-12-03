import { Interface } from 'ethers';

export const registryAbi = ['function owner(bytes32 node) view returns (address)', 'function resolver(bytes32 node) view returns (address)'];

export const nameWrapperAbi = [
  'function ens() view returns (address)',
  'function ownerOf(uint256 id) view returns (address)',
  'function getData(uint256 id) view returns (address owner, uint32 fuses, uint64 expiry)',
  'function setSubnodeRecord(bytes32 parentNode, string label, address owner, address resolver, uint64 ttl, uint32 fuses, uint64 expiry) returns (bytes32)',
  'function setChildFuses(bytes32 parentNode, bytes32 labelhash, uint32 fuses, uint64 expiry)',
  'function setFuses(bytes32 node, uint16 ownerControlledFuses) returns (uint32)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
  'event NameWrapped(bytes32 indexed node, bytes name, address owner, uint32 fuses, uint64 expiry)',
];

export const resolverAbi = [
  'function text(bytes32 node, string key) view returns (string)',
  'function setText(bytes32 node, string key, string value)',
  'function multicall(bytes[] data) returns (bytes[])',
];

export const resolverIface = new Interface(resolverAbi);
