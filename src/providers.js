/**
 * Where the model runs. "hosted" providers have a fixed address, so a saved key can
 * only ever go to the company it belongs to.
 */
export const PROVIDERS = {
  none: { name: 'No model', hint: 'Evidence checks only. No summaries.' },
  ollama: { name: 'Ollama', hint: 'Runs on your own computer. Nothing leaves it.', style: 'ollama', url: 'http://127.0.0.1:11434', model: 'qwen3.5:9b' },
  claude: { name: 'Claude', hint: 'Anthropic API, billed by use.', style: 'anthropic', hosted: true, url: 'https://api.anthropic.com/v1', model: 'claude-opus-5-6', env: 'ANTHROPIC_API_KEY', keys: 'https://platform.claude.com/settings/keys' },
  openai: { name: 'ChatGPT', hint: 'OpenAI API, billed by use. A ChatGPT subscription does not cover it.', style: 'openai', hosted: true, url: 'https://api.openai.com/v1', env: 'OPENAI_API_KEY', keys: 'https://platform.openai.com/api-keys' },
  gemini: { name: 'Gemini', hint: 'Google API.', style: 'openai', hosted: true, url: 'https://generativelanguage.googleapis.com/v1beta/openai', env: 'GEMINI_API_KEY', keys: 'https://aistudio.google.com/apikey' },
  openrouter: { name: 'OpenRouter', hint: 'One key for many companies\' models.', style: 'openai', hosted: true, url: 'https://openrouter.ai/api/v1', env: 'OPENROUTER_API_KEY', keys: 'https://openrouter.ai/settings/keys' },
  custom: { name: 'Other server', hint: 'LM Studio, llama.cpp, vLLM or any OpenAI-compatible address.', style: 'openai', url: 'http://127.0.0.1:1234/v1' },
};
const ALIAS = { anthropic: 'claude', chatgpt: 'openai', google: 'gemini', compatible: 'custom' };

/** Accepts common other names. "openai" with an address of its own means a compatible server. */
export function providerId(name, url) {
  const p = ALIAS[String(name).toLowerCase()] || String(name).toLowerCase();
  if (!PROVIDERS[p]) throw new Error(`Unknown provider "${name}". Use one of: ${Object.keys(PROVIDERS).join(', ')}.`);
  return p === 'openai' && url && !/^https:\/\/api\.openai\.com(\/|$)/.test(url) ? 'custom' : p;
}
export const cleanUrl = (u) => String(u).trim().replace(/\/+$/, '');
/** OpenAI-style base address, ending in /v1 unless the provider has its own path. */
export const baseUrl = (provider, url) => { const u = cleanUrl(url || PROVIDERS[provider].url); return PROVIDERS[provider].hosted || PROVIDERS[provider].style === 'ollama' || /\/v\d\w*(\/|$)/.test(new URL(u).pathname) ? u : `${u}/v1`; };
export function isLocal(url, model = '') {
  return /^(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal)$/.test(new URL(url).hostname) && !/[:-]cloud$/.test(model);
}
export function authHeaders(provider, key) {
  if (PROVIDERS[provider].style === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
  return key ? { authorization: `Bearer ${key}` } : {};
}
/** Error text from a server, without the key in case it is echoed back. */
export function plainError(text, key) {
  let m = text;
  try { const j = JSON.parse(text); m = (Array.isArray(j) ? j[0] : j)?.error?.message || j.error || text; } catch { /* Not JSON. */ }
  m = String(typeof m === 'string' ? m : text).replace(/\s+/g, ' ').slice(0, 220);
  return key ? m.split(key).join('(key)') : m;
}

const NOT_CHAT = /embed|tts|whisper|audio|realtime|image|dall-e|sora|veo|imagen|moderation|transcri|live|robotics|aqa|babbage|davinci/i;
/** Asks the provider which models this key can use, so no list in here can go stale. */
export async function listModels(provider, { url, key = '', fetchImpl = fetch } = {}) {
  const p = PROVIDERS[provider];
  if (!p?.style) return [];
  const base = baseUrl(provider, url);
  const res = await fetchImpl(p.style === 'ollama' ? `${base}/api/tags` : `${base}/models${p.style === 'anthropic' ? '?limit=100' : ''}`, { headers: authHeaders(provider, key), signal: AbortSignal.timeout(p.hosted ? 15_000 : 4000), redirect: 'error' });
  if (!res.ok) throw new Error(`${p.name} answered ${res.status}: ${plainError(await res.text(), key)}`);
  const j = await res.json();
  const ids = p.style === 'ollama' ? (j.models || []).map((m) => m.name) : (j.data || []).map((m) => String(m.id).replace(/^models\//, ''));
  return p.hosted ? ids.filter((x) => !NOT_CHAT.test(x)) : ids;
}
