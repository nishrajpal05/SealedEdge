import type { Provider, Signer } from 'ethers';
import { ExternalCallError, withPolicy, type Mandate } from '@sealededge/core';
import { EnsAdmin } from './admin';
import { MANDATE_KEYS } from './constants';
import { encodeMandate, parseMandate } from './mandateRecords';
import { EnsReader } from './reader';

/** Reads the owner's mandate live through the ENSv2 Universal Resolver. */
export class MandateReader {
  private readonly reader: EnsReader;
  constructor(provider: Provider, private readonly name: string) { this.reader = new EnsReader(provider); }

  async read(): Promise<Mandate> {
    const raw = await withPolicy(`ens.v2.mandate(${this.name})`, () => this.reader.readTexts(this.name, Object.values(MANDATE_KEYS)), { retries: 2, isRetryable: () => true });
    const parsed = parseMandate(raw);
    if (!parsed.ok) throw new ExternalCallError(`ens.readMandate(${this.name})`, 'INVALID_RECORDS', parsed.error);
    return parsed.value;
  }
}

/** Writes mandate text through the active ENSv2 Permissioned Resolver. */
export async function writeMandate(signer: Signer, name: string, resolverAddr: string, mandate: Mandate): Promise<void> {
  await new EnsAdmin(signer).writeRecords(name, resolverAddr, encodeMandate(mandate));
}