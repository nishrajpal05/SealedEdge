import { AccountId, ContractId, TokenId } from '@hashgraph/sdk';
import { Interface } from 'ethers';

export const routerIface = new Interface([
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
  'function factory() view returns (address)',
]);

export const pairIface = new Interface([
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
  'function token0() view returns (address)',
  'function factory() view returns (address)',
]);

export const evmAccount = (id: string) => `0x${AccountId.fromString(id).toSolidityAddress()}`;
export const evmToken = (id: string) => `0x${TokenId.fromString(id).toSolidityAddress()}`;
export const evmContract = (id: string) => `0x${ContractId.fromString(id).toSolidityAddress()}`;
