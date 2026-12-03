
export function dnsDecode(bytes: Uint8Array): string {
  const labels: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const len = bytes[i]!;
    if (len === 0) break;
    labels.push(new TextDecoder().decode(bytes.slice(i + 1, i + 1 + len)));
    i += 1 + len;
  }
  return labels.join('.');
}


export function directSubnames(root: string, names: string[]): string[] {
  const suffix = `.${root.toLowerCase()}`;
  return [...new Set(names.map((n) => n.toLowerCase()))].filter((n) => n.endsWith(suffix) && !n.slice(0, -suffix.length).includes('.')).sort();
}
