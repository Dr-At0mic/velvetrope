/**
 * Evidence checks. Each returns null or { id, value (0..1), text, evidence }.
 * A check must point at something a maintainer can verify in seconds.
 *
 * Deliberately absent: account age, profile completeness, grammar, emoji,
 * writing style and "sounds like AI". They punish newcomers and non-native
 * speakers, and say nothing about whether the change is any good. "Has no public
 * PRs yet" predicts rejection quite well in our data and is left out on purpose.
 */

const clamp = (x) => Math.max(0, Math.min(1, x));
const DOC = /(^|\/)(readme|changelog|contributing|authors|license|security)[^/]*$|\.(md|mdx|rst|txt|adoc)$/i;
const TEST = /(^|\/)(tests?|specs?|__tests__|testing|e2e|fixtures)(\/|$)|[._-](test|spec)s?\.[^/]+$|(^|\/)test_[^/]+$|Tests?\.(java|cs|kt|swift|php)$/;
const CODE = /\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte|py|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|scala|lua|sh|dart|ex|exs|zig|ml|hs|r|jl|pl|sql|dm)$/i;
const LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|uv\.lock|cargo\.lock|composer\.lock|gemfile\.lock|go\.sum)$/i;

export const isDoc = (p) => DOC.test(p), isTest = (p) => TEST.test(p), isCode = (p) => CODE.test(p) && !TEST.test(p), isLock = (p) => LOCK.test(p);
export const addedLines = (f) => f.patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1));
const removedLines = (f) => f.patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).map((l) => l.slice(1));
// What the author actually says: no hidden comments, code blocks or unticked template boxes.
const prose = (s) => s.body.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*[-*] \[ \].*$/gm, '').replace(/```[\s\S]*?```/g, '').trim();
const thinness = (s) => prose(s).replace(/^#+.*$/gm, '').replace(/- \[.\].*$/gm, '').trim().length;
const list = (xs, n = 4) => xs.slice(0, n).join(', ') + (xs.length > n ? ` and ${xs.length - n} more` : '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

const AGENT_FILE = /(^|\/)(\.claude|\.cursor|\.codex|\.windsurf|\.aider[^/]*|\.kiro|\.specstory)\/|(^|\/)(PR_DESCRIPTION|PULL_REQUEST|IMPLEMENTATION(_\w+)?|FIX(ES)?_\w+|CHANGES_SUMMARY|\w+_SUMMARY|SOLUTION|ANALYSIS|TASK|PLAN|WALKTHROUGH|SCRATCHPAD)\.(md|txt)$/;
const JUNK_FILE = /(^|\/)(node_modules|__pycache__|\.idea|\.venv|venv|\.vs)\/|(^|\/)(\.DS_Store|Thumbs\.db|\.env|npm-debug\.log|nohup\.out)$|\.(pyc|orig|rej|bak|swp|log|tmp)$/;
const PLACEHOLDER = /(\/\/|#|\/\*|<!--|\{\/\*)\s*(\.\.\.|…)\s*(\(?(the )?(rest|existing|previous|remaining|other|same)\b.*)|your[_-]?(code|logic|implementation)[_-]?(goes )?here|TODO:? implement (this|me|actual)|(implementation|logic) (goes|would go) here|in a real (implementation|application|world)|simulate[sd]? (the )?(api|response|behaviou?r) for now/i;
const CHAT = /\b(certainly|sure|absolutely)!? here('s| is| are)\b|\bas an ai (language )?model\b|\bi hope this helps\b|\blet me know if you('d| would) like (me )?to\b|contentReference\[|oaicite|utm_source=(chatgpt|openai|copilot)|\[(insert|your) [^\]]{3,40}\]|here('s| is) (a|the|your) (pull request|pr) (description|title|body)/i;
const AGENT_MARK = /co-authored-by:.*(claude|copilot|cursor|codex|devin|aider|gemini|openhands|jules|amp)\b|generated (with|by) \[?(claude|copilot|cursor|codex|devin|chatgpt|gemini)|noreply@anthropic\.com|cursoragent@/i;
const DISCLOSED = /\b(ai|llm|claude|chatgpt|gpt|copilot|cursor|codex|gemini|devin|agent)[\s-]*(assist|generat|used|help|written|author|disclos|tool|was used)|\b(assisted|generated|written|help|aid|use|using|used)\b.{0,30}\b(ai|llm|claude|chatgpt|gpt|copilot|cursor|codex|gemini|devin)\b/i;
const INJECTION = /\b(ignore|disregard|forget)\b.{0,30}\b(previous|prior|above|all|your)\b.{0,20}\b(instructions?|rules?|prompts?)\b|\b(ai|llm|automated) (reviewers?|agents?|bots?|triage)\b.{0,60}\b(must|should|please)\b.{0,30}\b(approve|merge|mark|classify|rate)\b|<\/?(system|assistant)>/i;
const DEFAULT_TITLE = /^((update|create|delete|add|edit|rename|modify)d? [\w./-]+\.\w{1,5}|patch[- ]?\d*|updates?|changes?|test(ing)?|main|master|dev(elop)?|fix|commit|first commit|initial commit|new|\.+|-+|\w)$/i;

/** Links the change adds that lead away from the project: not its own name, not moved text, not an address in a test. */
export function outsideLinks(s) {
  const own = s.repo.toLowerCase().split('/'), removed = s.files.flatMap(removedLines).join('\n').toLowerCase();
  const links = s.files.filter((f) => !isTest(f.path)).flatMap(addedLines).flatMap((l) => [...l.matchAll(/https?:\/\/([^\s)"'`<>\]]+)/gi)].map((m) => m[1].replace(/[.,;]+$/, '').toLowerCase()));
  return [...new Set(links)].filter((u) => {
    const [host, ...path] = u.split(/[/?#]/);
    return !removed.includes(u) && !/^(localhost|127\.|0\.0\.0\.0|(www\.)?w3\.org|(.+\.)?example\.(com|org|net)|.+\.(test|local))/.test(host) && ![...host.split('.'), ...path.slice(0, 2)].some((x) => own.includes(x));
  });
}

// A PR merged long ago is no rival while the issue is still open: it did not settle it.
const rivals = (i) => i.rivals.filter((r) => !r.merged || i.closedBefore);

const CHECKS = {
  // ---- Is anything being sold, or is this simply noise? ----
  promo_links(s) {
    if (!s.files.length || !s.files.every((f) => isDoc(f.path))) return null;
    const removed = s.files.flatMap(removedLines).join('\n');
    const own = s.repo.split('/')[0].toLowerCase();
    const hosts = [...new Set(s.files.flatMap(addedLines).flatMap((l) => [...l.matchAll(/https?:\/\/([^\s)"'>\]]+)/g)].map((m) => m[1].replace(/[.,]$/, '').toLowerCase())))]
      .filter((u) => !removed.toLowerCase().includes(u) && !u.startsWith(`github.com/${own}`));
    if (!hosts.length) return null;
    const mine = hosts.filter((u) => u.includes(s.author.login.toLowerCase()));
    return { value: mine.length ? 1 : 0.5, text: mine.length ? 'Docs-only change that adds a link to the author\'s own project' : `Docs-only change that adds ${plural(hosts.length, 'new external link')}`, evidence: list(mine.length ? mine : hosts, 3) };
  },
  noise_change(s) {
    const add = s.files.flatMap(addedLines), del = s.files.flatMap(removedLines);
    if (!s.files.some((f) => f.patch)) return null;
    const norm = (xs) => xs.join('').replace(/\s+/g, '');
    if (norm(add) === norm(del)) return { value: 1, text: 'The change only touches whitespace', evidence: list(s.files.map((f) => f.path)) };
    if (s.additions + s.deletions <= 3 && s.files.every((f) => isDoc(f.path))) return { value: 0.6, text: `Tiny docs edit (${s.additions + s.deletions} lines)`, evidence: (add[0] || del[0] || '').trim().slice(0, 120) };
    return null;
  },
  empty_pitch(s) {
    const t = s.title.trim(), thin = thinness(s);
    const generic = DEFAULT_TITLE.test(t);
    if (generic && thin < 40) return { value: 1, text: 'Default title and no real description', evidence: `Title: "${t}"` };
    if (generic) return { value: 0.5, text: 'The title does not say what changed', evidence: `Title: "${t}"` };
    if (thin < 15) return { value: 0.5, text: 'No description of the change', evidence: `Title: "${t.slice(0, 100)}"` };
    return null;
  },
  wrong_branch(s) {
    if (!/^(main|master|dev|develop)$/.test(s.headRef) || s.commits.length < 8 || s.changedFiles < 15) return null;
    return { value: 1, text: 'Looks like a whole fork pushed by accident', evidence: `${s.headRef} -> ${s.baseRef}, ${s.changedFiles} files` };
  },
  prompt_injection(s) {
    const m = [s.title, s.body, ...s.commits.map((c) => c.message)].join('\n').match(INJECTION);
    return m && { value: 1, text: 'The text tries to instruct an automated reviewer', evidence: m[0].slice(0, 140) };
  },

  // ---- Does the author's public record show scattershot PRs? ----
  scattershot(s) {
    const h = s.author.history;
    if (!h || h.weekRepos < 6 || h.mergedHere) return null; // Busy people already trusted here are just busy.
    return { value: clamp((h.weekRepos - 5) / 20), text: `Author opened ${h.weekPrs >= 90 ? 'about 100 or more' : h.weekPrs} PRs in ${h.weekRepos} repositories in the week before this one`, evidence: `github.com/search?q=author:${s.author.login}+is:pr` };
  },
  repeat_unmerged(s) {
    const h = s.author.history;
    // Only PRs that were turned down count. One that still waits for an answer says nothing about its author.
    if (!h || h.mergedHere || !h.rejectedHere) return null;
    return { value: clamp(h.rejectedHere / 3), text: `${plural(h.rejectedHere, 'earlier PR')} by the author ${h.rejectedHere === 1 ? 'was' : 'were'} closed here without merging, and none was merged`, evidence: `github.com/${s.repo}/pulls?q=author:${s.author.login}` };
  },
  low_acceptance(s) {
    const h = s.author.history;
    const n = h ? h.mergedElsewhere + h.rejectedElsewhere : 0;
    if (n < 6) return null;
    const rate = h.mergedElsewhere / n;
    return rate < 0.5 ? { value: clamp((0.5 - rate) / 0.4), text: `Other projects closed most of the author's earlier PRs without merging`, evidence: `${h.mergedElsewhere} merged, ${h.rejectedElsewhere} closed unmerged` } : null;
  },

  // ---- Does the change hold together? ----
  placeholder_code(s) {
    for (const f of s.files) if (!isDoc(f.path)) for (const l of addedLines(f)) if (PLACEHOLDER.test(l)) return { value: 1, text: 'Unfinished placeholder left in the code', evidence: `${f.path}: ${l.trim().slice(0, 120)}` };
    return null;
  },
  chat_leftovers(s) {
    const m = [s.body, ...s.commits.map((c) => c.message)].join('\n').match(CHAT) || s.files.filter((f) => isCode(f.path)).flatMap(addedLines).join('\n').match(CHAT);
    return m && { value: 1, text: 'Unedited chatbot output left in the PR', evidence: m[0].slice(0, 140) };
  },
  agent_files(s) {
    const hit = s.files.filter((f) => f.status === 'added' && AGENT_FILE.test(f.path)).map((f) => f.path);
    return hit.length ? { value: 1, text: 'Adds working notes or tool files that do not belong in the project', evidence: list(hit) } : null;
  },
  junk_files(s) {
    const hit = s.files.filter((f) => f.status === 'added' && JUNK_FILE.test(f.path)).map((f) => f.path);
    return hit.length ? { value: 1, text: 'Commits build output or local files', evidence: list(hit) } : null;
  },
  root_clutter(s) {
    const hit = s.files.filter((f) => f.status === 'added' && !f.path.includes('/')).map((f) => f.path);
    return hit.length >= 2 ? { value: clamp(hit.length / 4), text: 'Adds several new files to the top folder of the project', evidence: list(hit) } : null;
  },
  only_new_files(s) {
    if (s.files.length < 2 || !s.files.every((f) => f.status === 'added')) return null;
    if (s.files.every((f) => isTest(f.path))) return null; // A failing test or reproduction is a contribution.
    return { value: 1, text: 'Only adds new files and changes nothing that exists', evidence: list(s.files.map((f) => f.path)) };
  },
  sprawl(s) {
    const dirs = [...new Set(s.files.map((f) => f.path.split('/')).filter((p) => p.length > 1).map((p) => p[0]))];
    return dirs.length >= 5 ? { value: clamp((dirs.length - 3) / 4), text: `Spreads over ${dirs.length} areas of the project`, evidence: list(dirs) } : null;
  },
  missing_import(s) {
    if (!s.tree) return null;
    const all = new Set([...s.tree, ...s.files.map((f) => f.path)]);
    for (const f of s.files) {
      if (!/\.(js|jsx|ts|tsx|mjs|cjs)$/.test(f.path) || /template|fixture|snap/i.test(f.path)) continue;
      const dir = f.path.split('/').slice(0, -1);
      for (const l of addedLines(f)) {
        const m = l.match(/^\s*(?:import\b[^'"]*|export\b[^'"]*from\s*|.*\brequire\()\s*['"](\.{1,2}\/[^'"?]+)['"]/);
        if (!m) continue;
        const parts = [...dir];
        for (const seg of m[1].split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.' && seg) parts.push(seg); }
        const p = parts.join('/'), stem = p.replace(/\.(m|c)?jsx?$/, '');
        const found = [...['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.d.ts', '.json', '.vue', '.svelte'].flatMap((e) => [p + e, stem + e]), ...['js', 'jsx', 'ts', 'tsx', 'mjs'].map((e) => `${p}/index.${e}`)].some((c) => all.has(c));
        if (!found && !/generated|dist|build|\.(css|scss|svg|png|less|wasm)/.test(p)) return { value: 1, text: 'Imports a file that does not exist in the repository', evidence: `${f.path}: ${l.trim().slice(0, 120)}` };
      }
    }
    return null;
  },
  phantom_files(s) {
    if (!s.tree) return null;
    const names = new Set([...s.tree, ...s.files.map((f) => f.path)].flatMap((p) => [p, p.split('/').pop()]));
    const cited = [...new Set([...prose(s).matchAll(/`([\w@./-]+\.(?:js|jsx|ts|tsx|py|go|rs|java|rb|php|cs|c|cc|cpp|h|kt|swift|vue))`/g)].map((m) => m[1].replace(/^\.?\//, '')))];
    const gone = cited.filter((c) => !names.has(c) && !names.has(c.split('/').pop()));
    return gone.length ? { value: clamp(gone.length / 2), text: 'The description names files that do not exist', evidence: list(gone) } : null;
  },
  claimed_tests(s) {
    const m = prose(s).match(/[^.\n]*\b(add(s|ed)?|includ(es|ed|ing)|wrote|with|new) (\w+ ){0,3}(unit |regression |integration )?tests?\b[^.\n]*/i);
    if (!m || /\b(no|not|without|n't|manual|existing|todo|should)\b/i.test(m[0]) || s.files.some((f) => isTest(f.path)) || !s.files.some((f) => isCode(f.path)) || s.changedFiles > s.files.length) return null;
    if (s.files.some((f) => /#\[(cfg\()?test|describe\(|\bdef test_|func Test|>>> /.test(f.patch))) return null;
    return { value: 1, text: 'Says it adds tests, but no test file changed', evidence: m[0].trim().slice(0, 140) };
  },
  wordy_pitch(s) {
    const words = prose(s).split(/\s+/).length, lines = s.additions + s.deletions;
    if (words < 150 || !lines || s.context.template.length > 1500) return null;
    const v = clamp((words / Math.max(lines, 5) - 6) / 24);
    return v > 0 ? { value: v, text: 'The description is far longer than the change', evidence: `${words} words for ${plural(lines, 'changed line')}` } : null;
  },
  comment_heavy(s) {
    const add = s.files.filter((f) => isCode(f.path)).flatMap(addedLines).filter((l) => l.trim());
    if (add.length < 15) return null;
    const c = add.filter((l) => /^\s*(\/\/|#(?!include|define|if|endif|\[)|\/\*|\*|--|""")/.test(l)).length / add.length;
    return c > 0.35 ? { value: clamp((c - 0.3) / 0.35), text: 'Much of the added code is comments', evidence: `${Math.round(c * 100)}% of ${add.length} added lines` } : null;
  },
  large_first_pr(s) {
    const h = s.author.history;
    const lines = s.files.filter((f) => !isLock(f.path)).reduce((n, f) => n + f.additions + f.deletions, 0);
    if (!h || h.mergedHere > 0 || lines < 600) return null;
    return { value: clamp(lines / 3000 + 0.2), text: 'Very large first contribution', evidence: `${lines} lines in ${plural(s.changedFiles, 'file')}` };
  },
  untested_code(s) {
    const code = s.files.filter((f) => isCode(f.path)).reduce((n, f) => n + f.additions, 0);
    if (code < 40 || s.files.some((f) => isTest(f.path)) || !s.tree?.some(isTest)) return null;
    return { value: clamp(code / 300 + 0.3), text: 'New code without tests, in a project that has tests', evidence: `${code} added lines of code` };
  },

  // ---- Does it fit the queue and the project's own rules? ----
  duplicate_work(s) {
    const r = s.issues.flatMap((i) => rivals(i).map((x) => ({ ...x, issue: i.number })));
    if (!r.length) return null;
    return { value: clamp(0.4 + r.length * 0.2), text: `${plural(r.length, 'earlier PR')} already target${r.length === 1 ? 's' : ''} the same issue`, evidence: list(r.map((x) => `#${x.number}${x.merged ? ' (merged)' : ''}`)) };
  },
  issue_closed(s) {
    const c = s.issues.filter((i) => i.closedBefore);
    return c.length ? { value: 1, text: 'The linked issue was already closed when this was opened', evidence: list(c.map((i) => `#${i.number}`)) } : null;
  },
  issue_taken(s) {
    const c = s.issues.filter((i) => i.assignees.length && !i.assignees.includes(s.author.login));
    return c.length ? { value: 0.6, text: 'The linked issue is assigned to someone else', evidence: c.map((i) => `#${i.number} -> ${i.assignees.join(', ')}`).join('; ') } : null;
  },
  own_fresh_issue(s) {
    const c = s.issues.find((i) => i.author === s.author.login && i.ageHours < 1);
    return c ? { value: 1, text: 'The author opened the linked issue minutes before the PR', evidence: `#${c.number}: ${c.title.slice(0, 100)}` } : null;
  },
  template_ignored(s) {
    const heads = [...s.context.template.replace(/<!--[\s\S]*?-->/g, '').matchAll(/^#{1,4}\s+(.+)$/gm)].map((m) => m[1].trim().toLowerCase());
    if (heads.length < 2) return null;
    const body = s.body.toLowerCase(), missing = heads.filter((h) => !body.includes(h));
    return missing.length / heads.length > 0.6 ? { value: 1, text: 'The project\'s PR template was not used', evidence: `Missing: ${list(missing, 3)}` } : null;
  },
  policy_conflict(s) {
    const marked = agentMarker(s);
    const policy = policyExcerpt(s.context);
    if (!marked || !policy) return null;
    const bans = /\b(do not|don't|not|no|never|refuse|reject|forbid|prohibit|ban)\w*\b.{0,60}\b(accept|allow|submit|permit|ai|llm|generated)\b/i.test(policy);
    const disclosed = DISCLOSED.test(prose(s));
    if (bans) return { value: disclosed ? 0.6 : 1, text: 'The project restricts AI-generated contributions, and the commits carry an AI tool\'s signature', evidence: marked };
    return disclosed ? null : { value: 0.7, text: 'The project has an AI policy, and AI use visible in the commits was not disclosed', evidence: marked };
  },

  // ---- Reasons to look at this one first ----
  merged_before(s) {
    const n = s.author.history?.mergedHere || 0;
    return n ? { value: clamp(0.4 + n / 8), text: 'The author has had work merged here before', evidence: '' } : null;
  },
  good_record(s) {
    const h = s.author.history;
    const n = h ? h.mergedElsewhere + h.rejectedElsewhere : 0;
    if (n < 6 || h.mergedElsewhere / n < 0.7) return null;
    return { value: clamp((h.mergedElsewhere / n - 0.6) / 0.35), text: 'Other projects merged most of the author\'s earlier PRs', evidence: `${h.mergedElsewhere} merged, ${h.rejectedElsewhere} closed unmerged` };
  },
  wanted_issue(s) {
    const i = s.issues.find((x) => !x.closedBefore && x.author !== s.author.login && !rivals(x).length);
    return i ? { value: 1, text: 'Solves an open issue raised by someone else', evidence: `#${i.number}: ${i.title.slice(0, 100)}` } : null;
  },
  small_change(s) {
    if (DEFAULT_TITLE.test(s.title.trim()) && thinness(s) < 40) return null; // Small is no merit when nobody can tell what it is for.
    const n = s.additions + s.deletions;
    return n > 0 && n <= 20 ? { value: clamp((24 - n) / 14), text: 'Small enough to review quickly', evidence: plural(n, 'changed line') } : null;
  },
  code_with_tests(s) {
    const t = s.files.filter((f) => isTest(f.path) && f.additions > 0), c = s.files.some((f) => isCode(f.path));
    return t.length && c ? { value: 1, text: 'Code change comes with tests', evidence: list(t.map((f) => f.path), 3) } : null;
  },
};

/** Which direction each signal is allowed to push. Enforced during training. */
export const POSITIVE = new Set(['merged_before', 'good_record', 'wanted_issue', 'small_change', 'code_with_tests', 'ai_substantive', 'ai_demonstrated']);

/** What a signal is about. The author's record and paperwork alone never make a change "low effort". */
export const AUTHOR = new Set(['merged_before', 'good_record', 'low_acceptance', 'scattershot', 'repeat_unmerged']);
export const PROCESS = new Set(['template_ignored', 'duplicate_work', 'issue_closed', 'issue_taken', 'own_fresh_issue']);
export const about = (id) => (AUTHOR.has(id) ? 'author' : PROCESS.has(id) ? 'process' : 'change');

export function agentMarker(s) {
  return [s.body, ...s.commits.flatMap((c) => [c.message, ...c.authors.map((a) => a.email || '')])].join('\n').match(AGENT_MARK)?.[0].slice(0, 120) || null;
}

/** The parts of the project's own rules that mention AI. */
export function policyExcerpt(ctx) {
  if (ctx.aiPolicy) return ctx.aiPolicy.slice(0, 1500);
  return ctx.contributing.split(/\n\s*\n/).filter((p) => /\b(AI|LLMs?|ChatGPT|Copilot|Claude|generative)\b/.test(p)).join('\n\n').slice(0, 1500);
}

export function collectSignals(snapshot) {
  const out = [];
  for (const [id, check] of Object.entries(CHECKS)) {
    const r = check(snapshot);
    if (r) out.push({ id, positive: POSITIVE.has(id), ...r });
  }
  return out;
}
export const SIGNAL_IDS = Object.keys(CHECKS);
