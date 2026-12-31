/** Run fn over items with at most `n` in flight; keeps input order. */
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseTarget(s) {
  const m = String(s).trim().match(/^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git|\/pulls|(?:\/pull\/|#)(\d+).*)?\/?$/);
  if (!m) throw new Error(`Cannot understand "${s}". Use owner/repo, owner/repo#123 or a pull request URL.`);
  return { repo: `${m[1]}/${m[2]}`, number: m[3] ? Number(m[3]) : null };
}
