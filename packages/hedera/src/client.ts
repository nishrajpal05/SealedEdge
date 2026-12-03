import { AccountId, Client, PrivateKey } from '@hashgraph/sdk';

export interface HederaCredentials {
  accountId: string;

  privateKey: string;
}

export function createClient({ accountId, privateKey }: HederaCredentials): Client {
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(accountId), PrivateKey.fromStringECDSA(privateKey));
  client.setMaxAttempts(5);
  client.setRequestTimeout(20_000);
  return client;
}
