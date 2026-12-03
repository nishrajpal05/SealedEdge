import { existsSync, readFileSync, writeFileSync } from 'node:fs';


export function upsertEnv(key: string, value: string, path = '.env'): void {
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  writeFileSync(path, `${lines.join('\n').replace(/\n+$/, '')}\n`, { mode: 0o600 });
  process.env[key] = value;
}
