/**
 * Whose move is it? A PR that cannot be merged yet, or that the team answered
 * last, is waiting for its author and should not sit in the review pile.
 * Pure function on a snapshot; nothing here says whether the change is good.
 */
const SIGN_OFF = /\b(dco|cla|easycla|license\/cla|contributor licen[cs]e|sign[- ]?off)\b/i;
const latest = (xs) => xs.filter(Boolean).sort().at(-1) || null;

export function turnOf(s) {
  const a = s.activity || {}, checks = s.checks || {}, me = s.author.login;
  const team = [...(a.reviews || []), ...(a.comments || [])].filter((x) => x.team && x.by !== me);
  const authorAt = latest([s.createdAt, a.lastCommitAt, ...(a.comments || []).filter((x) => x.by === me).map((x) => x.at)]);
  const teamAt = latest(team.map((x) => x.at));
  const since = latest([authorAt, teamAt]);
  const signOff = (checks.failed || []).filter((c) => SIGN_OFF.test(c)), broken = (checks.failed || []).filter((c) => !SIGN_OFF.test(c));

  const author = [];
  if (s.draft) author.push({ id: 'draft', text: 'Still a draft' });
  if (signOff.length) author.push({ id: 'sign_off', text: `Contributor sign-off is missing (${signOff.slice(0, 2).join(', ')})` });
  if (broken.length) author.push({ id: 'failing', text: `Checks are failing: ${broken.slice(0, 3).join(', ')}${broken.length > 3 ? ` and ${broken.length - 3} more` : ''}` });
  if (a.mergeable === 'CONFLICTING') author.push({ id: 'conflict', text: 'Conflicts with the main branch' });
  const approved = a.reviewDecision === 'APPROVED';
  if (teamAt && teamAt > authorAt && !approved) author.push({ id: 'answered', text: a.reviewDecision === 'CHANGES_REQUESTED' ? 'The team asked for changes' : 'The team replied last' });
  if (author.length) return { who: 'author', reasons: author, since };

  const you = [];
  if (checks.action?.length) you.push({ id: 'action', text: `A check needs your action: ${checks.action.slice(0, 3).join(', ')}` });
  if (approved) you.push({ id: 'approved', text: 'Approved and not merged yet' });
  else if (teamAt) you.push({ id: 'updated', text: 'The author came back after the team replied' });
  else you.push({ id: 'new', text: 'Nobody from the team has answered yet' });
  return { who: 'you', reasons: you, since };
}

/** Sorts raw check results into broken ones and ones that wait for a click. */
export function readChecks(state, nodes, complete = true) {
  const of = (re) => [...new Set(nodes.filter((c) => re.test(c.conclusion || c.state || '')).map((c) => c.name || c.context))];
  const waiting = of(/^ACTION_REQUIRED$/), failed = [...of(/^(FAILURE|ERROR|TIMED_OUT|STARTUP_FAILURE)$/), ...waiting.filter((n) => SIGN_OFF.test(n))];
  const action = waiting.filter((n) => !SIGN_OFF.test(n));
  // GitHub says it failed but we could not see which one: say so instead of hiding it.
  if (/^(FAILURE|ERROR)$/.test(state) && !failed.length && !action.length) failed.push(complete ? 'a cancelled or hidden check' : 'a check beyond the first 500');
  return { state, failed, action };
}
