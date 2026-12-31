import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sleep } from './util.js';

const run = promisify(execFile);

export async function findToken(env = process.env) {
  const t = env.GH_TOKEN || env.GITHUB_TOKEN || await ghToken();
  if (!t) throw new Error('No GitHub token. Run "gh auth login" or set GITHUB_TOKEN.');
  return t;
}
/** The GitHub CLI's own sign-in, or nothing. */
export async function ghToken() {
  try { return (await run('gh', ['auth', 'token'], { windowsHide: true })).stdout.trim(); } catch { return ''; }
}

/** Minimal GitHub client: REST + GraphQL with rate-limit aware retries. */
export class GitHub {
  constructor(token, { fetchImpl = fetch, api = process.env.GITHUB_API_URL || 'https://api.github.com' } = {}) {
    this.token = token;
    this.fetch = fetchImpl;
    this.api = api;
  }

  async request(method, path, body, { tries = 4 } = {}) {
    // Only reads are retried after a network or server error: a write may already have landed.
    const safe = method === 'GET' || path === '/graphql';
    for (let i = 1; ; i++) {
      let res;
      try {
        res = await this.fetch(this.api + path, {
          method,
          headers: {
            authorization: `Bearer ${this.token}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'velvetrope',
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(45_000),
        });
      } catch (e) {
        if (!safe || i >= tries) throw new Error(`GitHub ${method} ${path}: ${e.message}`);
        await sleep(800 * i);
        continue;
      }
      if (res.ok) return res.status === 204 ? null : res.json();
      const text = await res.text();
      const limited = res.status === 429 || (res.status === 403 && /rate limit|abuse/i.test(text));
      if (i < tries && (limited || (safe && res.status >= 500))) {
        const reset = res.headers.get('x-ratelimit-remaining') === '0'
          ? Number(res.headers.get('x-ratelimit-reset')) * 1000 - Date.now() : 0;
        const wait = Number(res.headers.get('retry-after')) * 1000 || Math.max(reset, 0) || 1500 * 2 ** i;
        if (wait > 120_000) throw new Error(`GitHub rate limit reached; it resets in ${Math.ceil(wait / 60000)} min.`);
        await sleep(wait);
        continue;
      }
      const err = new Error(res.status === 401 ? 'GitHub refused the token. It may be mistyped, expired or revoked.' : `GitHub ${method} ${path} -> ${res.status}: ${text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
  }

  get(path) { return this.request('GET', path); }

  async graphql(query, variables = {}) {
    for (let i = 1; ; i++) {
      const r = await this.request('POST', '/graphql', { query, variables });
      if (r.errors?.some((e) => e.type === 'RATE_LIMITED')) throw new Error('GitHub GraphQL rate limit reached. Try again later.');
      // Partial data is normal: some fields need scopes the token may not have.
      if (r.data && Object.values(r.data).some((v) => v != null)) return r.data;
      if (r.errors?.some((e) => e.type === 'NOT_FOUND' && e.path?.length === 1)) throw new Error(`GitHub cannot find ${variables.o && variables.n ? `${variables.o}/${variables.n}` : 'that repository'}. Check the name, and that your token may see it.`);
      if (i >= 3) throw new Error(`GitHub GraphQL: ${r.errors?.map((e) => e.message).join('; ') || 'no data'}`);
      await sleep(1000 * i);
    }
  }
}
