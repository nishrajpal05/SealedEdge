import {
  AccountAllowanceApproveTransaction,
  AccountId,
  TokenAssociateTransaction,
  TokenId,
  TokenInfoQuery,
  type Client,
} from '@hashgraph/sdk';


export async function associateToken(client: Client, accountId: string, tokenId: string): Promise<boolean> {
  try {
    const res = await new TokenAssociateTransaction().setAccountId(accountId).setTokenIds([tokenId]).execute(client);
    await res.getReceipt(client);
    return true;
  } catch (err) {
    if (String((err as { status?: unknown }).status) === 'TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT') return false;
    throw err;
  }
}


export async function approveRouter(client: Client, ownerId: string, tokenId: string, routerContractId: string): Promise<void> {
  const info = await new TokenInfoQuery().setTokenId(TokenId.fromString(tokenId)).execute(client);
  const res = await new AccountAllowanceApproveTransaction()
    .approveTokenAllowance(TokenId.fromString(tokenId), AccountId.fromString(ownerId), AccountId.fromString(routerContractId), info.totalSupply)
    .execute(client);
  await res.getReceipt(client);
}