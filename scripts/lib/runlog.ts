import { appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { describeError } from '@sealededge/core';


export function loadDotEnv(path = '.env'): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

const SECRET_NAME = /(KEY|TOKEN|SECRET)$/;


export class RunLog {
  readonly file: string;
  private failures = 0;
  private readonly secrets: string[];

  constructor(readonly name: string) {
    mkdirSync('logs', { recursive: true });
    this.file = `logs/${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
    this.secrets = Object.entries(process.env).filter(([k, v]) => SECRET_NAME.test(k) && v && v.length >= 8).map(([, v]) => v!);
  }

  private write(line: string): void {
    const clean = this.secrets.reduce((s, secret) => s.split(secret).join('[redacted]'), line);
    console.log(clean);
    appendFileSync(this.file, `${clean}\n`);
  }

  info(msg: string): void {
    this.write(`     ${msg}`);
  }

  async step<T>(title: string, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      const out = await fn();
      this.write(`PASS ${title}${typeof out === 'string' && out ? ` — ${out}` : ''}`);
      return out;
    } catch (err) {
      this.failures++;
      this.write(`FAIL ${title} — ${describeError(err)}`);
      return undefined;
    }
  }

  check(title: string, ok: boolean, detail = ''): boolean {
    if (!ok) this.failures++;
    this.write(`${ok ? 'PASS' : 'FAIL'} ${title}${detail ? ` — ${detail}` : ''}`);
    return ok;
  }

  finish(): never {
    this.write(`\n${this.failures === 0 ? 'RESULT: PASS' : `RESULT: FAIL (${this.failures} failed)`}  log: ${this.file}`);
    process.exit(this.failures === 0 ? 0 : 1);
  }
}
