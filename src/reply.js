/** Kind, specific replies a maintainer can edit and send. Never accuses anyone of using AI, never threatens to close. */
const ASKS = {
  claimed_tests: 'The description mentions tests, but I could not find a test file in the diff. Could you add it?',
  untested_code: 'Could you add a test that fails without this change?',
  placeholder_code: 'There is still a placeholder in the code. Could you finish that part?',
  chat_leftovers: 'Some leftover text from a drafting tool is still in the PR. Could you clean it up and describe the change in your own words?',
  agent_files: 'Please remove the working notes and tool files from the diff.',
  junk_files: 'Please remove the build output or local files from the diff.',
  missing_import: 'One of the imports points at a file that is not in the repository. Does this build for you?',
  phantom_files: 'The description names files I cannot find in the project. Could you check that?',
  template_ignored: 'Could you fill in the pull request template?',
  issue_closed: 'The linked issue was already closed. Does this still need changing?',
  duplicate_work: 'There is already a pull request for the same issue. How does this one differ?',
  issue_taken: 'The linked issue is assigned to someone. Have you checked with them?',
  policy_conflict: 'Please read our policy on AI-assisted contributions and update the description to match it.',
  large_first_pr: 'This is a lot to review in one go. Could you split it into smaller pull requests?',
  ai_speculative: 'Have you run into this problem in practice? Steps to reproduce it would help a lot.',
  ai_no_problem: 'What problem does this solve?',
  ai_mismatch: 'The diff does not quite match the description. Could you explain the difference?',
  empty_pitch: 'Could you describe what this changes and why?',
};
const TURN = {
  sign_off: 'The contributor sign-off check is not passing yet. Could you follow its instructions?',
  failing: 'Some checks are failing. Could you take a look?',
  conflict: 'This conflicts with the main branch now. Could you update it?',
};

export function draftReply(r) {
  const hi = `Hi @${r.author}, thanks for the pull request.`;
  const facts = r.signals.filter((s) => !s.positive && (s.weight > 0.05 || !s.model)).map((s) => ASKS[s.id]);
  const asks = [...new Set([...(r.turn?.reasons || []).map((t) => TURN[t.id]), ...facts].filter(Boolean))].slice(0, 3);
  if (r.verdict !== 'genuine') for (const q of r.questions) if (asks.length < 3) asks.push(q);
  if (!asks.length && /slop|spam/.test(r.verdict)) asks.push('What led you to this change, and how did you test it?');
  if (!asks.length) return `${hi} I will review it soon.`;
  return `${hi} Before I review it, could you help me with ${asks.length === 1 ? 'one thing' : 'a few things'}?\n\n${asks.map((a) => `- ${a}`).join('\n')}`;
}
