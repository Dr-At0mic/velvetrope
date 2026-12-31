# Feasibility study

Researched 30 December 2026. **Conclusion: buildable, useful, and worth building, as an assistant that ranks and explains, not as an "AI detector".**

## 1. Is the problem real?

Yes, and it has now been measured.

- University of Namur researchers found [1,786 pull requests that maintainers themselves flagged as slop](https://arxiv.org/abs/2611.15159) in 76 of 10,000 popular repositories. Flags went from 0 to 5 a month before September 2025 to 342 in May 2026. The authors call this a lower bound. (Preprint, not peer reviewed.)
- GitHub wrote about the ["Eternal September of open source"](https://github.blog/open-source/maintainers/welcome-to-the-eternal-september-of-open-source-heres-what-we-plan-to-do-for-maintainers/) in February 2026, then added settings to restrict pull requests and to cap how many one outsider can have open.

### Corrections to the original brief

- **Ingress NGINX was not retired because of AI pull requests.** The [announcement](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/) gives too few maintainers ("only one or two people") and technical debt as the reasons. It is a good example of maintainer shortage, not of AI slop. Do not use it as the headline claim.
- **"Contributor-to-maintainer gap"** could not be traced to GitHub's own team. The linked site is Google's open-source blog.
- **"Every maintainer has this problem"** is too strong. In the Namur sample, two repositories held about 42% of the flagged PRs. The need is sharpest in popular projects.

## 2. What already exists

| Tool | Approach | What it leaves open |
| --- | --- | --- |
| [Anti Slop](https://github.com/peakoss/anti-slop) (906 stars) | 30+ fixed rules, can close PRs | Rules include account age, profile completeness and emoji count, which hit newcomers. Does not judge whether the change makes sense. |
| [Vouch](https://github.com/mitchellh/vouch) (5,269 stars) | Only vouched people may contribute | Judges people, not changes. Unknown newcomers wait outside. |
| [CodeRabbit slop detection](https://docs.coderabbit.ai/pr-reviews/slop-detection) | Hosted model, adds a warning or label | Hosted. Criteria and thresholds cannot be configured. |
| [FairPR](https://github.com/fairpr/fairpr) (2 stars) | Policy rules, contributor self-check | Rules only. The one tool here that publishes a benchmark. |
| [deslop-kitten](https://github.com/dorcha-inc/deslop-kitten) (1 star) | Policy check with a 0.8B model on the runner | One PR at a time. |
| [effortgate](https://github.com/Abdalkaderdev/effortgate), [SlopGuard](https://github.com/zaynabtauqeer/slopguard) | Effort score; codebase cross-check | Very new. |
| GitHub's own controls | Turn PRs off, or cap them | Limits quantity, says nothing about quality. |

Star counts are from the research date. Descriptions come from each project's own documentation; none of these tools was installed or benchmarked here.

## 3. The gaps, and how Velvetrope fills them

| Gap | Answer |
| --- | --- |
| **The usual trigger stopped working.** Since 2 December 2026 GitHub [blocks `pull_request_target` by default](https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2/) in public repositories. Anti Slop, FairPR and effortgate all document it. | Reads the queue from the maintainer's machine. Nothing to install in the repository. The optional Action runs on a schedule. |
| **One PR at a time.** Maintainers have a queue, not a PR. | Ranks the whole queue: best use of review time first. |
| **Hosted models or none.** | A capable model on the maintainer's own GPU. Remote models are refused unless explicitly allowed. |
| **Verdicts without proof.** | Every signal shows its evidence. Model remarks must quote the PR; invented quotes are discarded. |
| **Newcomers pay the price.** | Account age, profile, grammar and style are never used. No single signal can produce a negative label. |
| **Few published error rates.** | Measured against real maintainer decisions, on repositories kept out of training. See [EVALUATION.md](EVALUATION.md). |
| **One size fits all.** | Learns from the maintainer's own answers, per repository, locally. |

## 4. What is not feasible

- **Proving that AI wrote something.** Not attempted. A good AI-assisted PR is a good PR.
- **Judging correctness from a diff alone.** Subtle bugs in well-presented PRs will get through. The tool never runs PR code, for safety.
- **Automatic rejection.** Error rates do not justify it. There is no code path that closes a pull request, and a test enforces that.

## 5. Risks

| Risk | Handling |
| --- | --- |
| A good contributor is mislabelled | Private by default, "needs a human look" as the middle ground, polite drafts that never mention AI |
| Prompt injection in PR text | Model has no tools, fixed output schema, random fence, bounded influence; attempts are themselves a signal |
| Spammers adapt | Signals favour things that cost effort to fake: a working diff, tests, a real issue, a merge record |
| GitHub limits | Unchanged PRs are not sent to the model again; the client respects GitHub's limits |
| Crowded field | The tools are young. Position on private, queue-first and measured, not on "detects AI" |

## 6. Roadmap

1. **Done (0.1):** engine, CLI, dashboard, scheduled Action, local model, measured accuracy.
2. **Done (0.2):** lanes by whose turn it is, duplicate groups, author and change kept apart, full backlog, backtest on your own history, deeper read, search and bulk actions.
3. **Now (0.3):** settings page, Claude, ChatGPT, Gemini and OpenRouter as options, saved keys, and one-file programs for Windows and Linux.
4. **Pilot:** two or three willing maintainers use it for two weeks. Track minutes saved and wrong labels.
5. **0.4:** publish to npm and the Actions Marketplace, issue triage.
6. **Later:** GitLab and Forgejo support, contributor-side self-check.
