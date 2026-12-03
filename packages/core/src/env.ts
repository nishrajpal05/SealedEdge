import type { ZodType, ZodTypeDef } from 'zod';

export function parseEnv<T>(schema: ZodType<T, ZodTypeDef, unknown>, source: Record<string, string | undefined> = process.env): T {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
  throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
}
