/** A plain, healthy PR; tests change one thing at a time. */
export function snap(over = {}) {
  const base = {
    repo: 'acme/widget', number: 7, url: 'https://github.com/acme/widget/pull/7', title: 'Fix crash when the list is empty', body: 'Calling `render()` with an empty list throws. This returns early instead.\n\nFixes #3', createdAt: '2026-12-01T00:00:00Z', state: 'OPEN', draft: false,
    author: { login: 'sam', isBot: false, association: 'NONE', history: { mergedHere: 0, openedHere: 0, rejectedHere: 0, mergedElsewhere: 0, rejectedElsewhere: 0, weekPrs: 0, weekRepos: 0 } },
    baseRef: 'main', headRef: 'fix-empty', headSha: 'abc', additions: 3, deletions: 1, changedFiles: 1, labels: [],
    files: [file('src/render.js', '+  if (!list.length) return "";')], tree: ['src/render.js', 'src/list.js', 'test/render.test.js', 'README.md'],
    commits: [{ message: 'Fix crash', authors: [{ name: 'Sam', email: 's@example.org', login: 'sam' }] }], checks: null, issues: [],
    context: { repo: 'acme/widget', description: 'Widgets', language: 'JavaScript', stars: 100, defaultBranch: 'main', template: '', contributing: '', aiPolicy: '' },
  };
  return { ...base, ...over };
}
export function file(path, patch, status = 'modified') {
  const l = patch.split('\n');
  return { path, status, patch, additions: l.filter((x) => x[0] === '+').length, deletions: l.filter((x) => x[0] === '-').length };
}
export const history = (o) => ({ login: 'sam', isBot: false, association: 'NONE', history: { mergedHere: 0, openedHere: 0, rejectedHere: 0, mergedElsewhere: 0, rejectedElsewhere: 0, weekPrs: 0, weekRepos: 0, ...o } });
export const issue = (o = {}) => ({ number: 3, title: 'Crash on empty list', author: 'kim', closedBefore: false, ageHours: 48, assignees: [], rivals: [], ...o });
export const REVIEW = { summary: 'Returns early for empty lists.', claim_match: 'full', problem: 'plausible', value: 'minor', promotional: false, concerns: [], questions: [] };
