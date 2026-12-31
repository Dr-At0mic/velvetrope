# Evaluation

Run on 30 December 2026 on an RTX 5070 Ti (16 GB) with `qwen3.5:9b`.

## Data

500 public pull requests opened since July 2025, from 109 repositories with at least 50 stars:

- **Slop (200) and spam (60):** closed without merging, and labelled `slop`, `ai slop`, `ai-slop` or `spam` by the project.
- **Genuine (240):** merged pull requests by outside contributors to the same repositories.

At most 5 bad PRs per repository and class, and at most 3 per author. Members, owners, collaborators and bots are left out.

Each PR is rebuilt as it looked when it was opened: original title and description, no labels, no CI results, no assignees, and only those earlier outcomes of the author that were already known. Otherwise the answer would leak into the question. Later commits to the PR could not be undone.

## Method

- Repositories are split into training (57) and test (52). Test PRs by authors who also appear in training are dropped, leaving 227.
- Signals were designed with cross-validation on training repositories. Thresholds come from training data too.
- The weights measured are the weights shipped.
- The test set was measured for 0.1, 0.2 and 0.3, and once earlier for the rules only. The changes in between were chosen on training data or on live queues, never on test errors, but it is no longer perfectly untouched.

## Results on held-out repositories

| | With model | Rules only | Rules, no author record | Model reading alone |
| --- | --- | --- | --- | --- |
| AUC | **0.829** | 0.799 | 0.626 | 0.675 |
| Good PRs wrongly flagged | 2.7% (3/110, CI 1-8%) | 0.9% (1/110, CI 0-5%) | 1.8% | 2.7% |
| Same, authors with nothing merged there yet | 4.3% (3/69, CI 1-12%) | 1.4% (1/69, CI 0-8%) | 1.4% | 1.4% |
| Good PRs marked genuine | 57.3% (63/110) | 60.9% (67/110) | 34.5% | 0% |
| Slop and spam flagged | 25.6% (30/117, CI 19-34%) | 12.8% (15/117, CI 8-20%) | 3.4% | 17.9% |
| Slop and spam marked genuine | 15.4% (18/117, CI 10-23%) | 12.8% (15/117, CI 8-20%) | 23.1% | 0% |
| "Spam" verdicts that were labelled spam | 5 of 15 | 0 of 5 | 0 of 2 | 10 of 21 |

CI is the 95% Wilson interval. Speed: about 2 seconds of GPU time per PR.

**What this means for a real queue.** If one PR in four is bad, about 92% of the "looks genuine" pile is good (against 75% in the whole queue), and about 76% of the flagged pile is really bad. One flagged PR in four would be a mistake, which is why nothing is automated.

## Backtest on two busy projects

`velvetrope backtest` on 60 merged and 60 declined outside PRs each from react/react and vitejs/vite. "Declined" here means any PR closed without merging, most of them ordinary work, so this is harder than the test above.

| Lane | Merged (120) | Declined (120) |
| --- | --- | --- |
| Review first | 85 | 25 |
| New here, checks out on paper | 22 | 75 |
| Needs a human look | 13 | 16 |
| Looks like low effort | **0** | 4 |
| Overlaps another PR (any lane) | 11 | 34 |

Ranking quality, counting each author once: React 0.77, Vite 0.82. In React, 46 of the 60 declined PRs were closed as stale, so nobody may have judged them.

Two conclusions. The tool did not flag any merged work, and it also caught almost none of the declined work: it sorts a queue, it does not filter one. And "Review first" is mostly people with a merge record.

## What we learned

- **The author's public merge record matters most.** Without it, accuracy falls to 0.63.
- **The local model is a reader, not a judge.** It adds about 0.02 to 0.03 AUC. With the 0.1 prompt, `gemma4:12b` did no better than `qwen3.5:9b` on training data, so the smaller one is the default. Both say "only partly matches the description" about most good PRs, so that answer is ignored.
- **"Checks out on paper" is not a prediction.** The lane for newcomers whose change is explained, tested or small, and free of concerns holds 16 good and 12 bad test PRs, and 22 merged against 75 declined in the backtest. It exists so that such work is seen, not because it is safer. Declined PRs come with tests about as often as merged ones.
- **AI signatures say almost nothing.** An AI tool's mark appeared in 5% of good and 7% of slop training PRs.
- **We left accuracy on the table on purpose.** "Has no public PRs yet" describes 6% of good, 21% of slop and 52% of spam training PRs. Using it would punish people for being new.

## What changed in 0.3

- The model's "mainly promotes a product" counts only when the change adds a link out of the project, outside tests. That link is shown as the evidence. Before, a sound pull request to this repository was marked promotional, apparently for naming the project itself.
- On training data the mark fell from 2% to 1% of good PRs and from 8% to 4% of slop, and stayed at 10% of spam. Overall accuracy did not change beyond noise (0.852 before and after in cross-validation).
- The backtest above was run with 0.2 and not repeated.
- Cloud models have not been measured. All numbers are for `qwen3.5:9b`.

## What changed in 0.2

- Earlier PRs count against an author only when they were turned down. Before, PRs still waiting for an answer counted too: 73 of the 105 affected authors had never been turned down.
- Test-only PRs are no longer treated as "only adds new files".
- A PR is marked low effort only if at least one concern is about the change itself.
- The model prompt now names test-only and reproduction PRs as such.

Against 0.1, good PRs wrongly flagged fell from 5.5% to 2.7%, and slop and spam flagged fell from 29.9% to 25.6%. Both differences are within the error bars.

## Limits

- Merged against labelled-as-slop is easier than real life: ordinary PRs that were declined for other reasons are missing.
- Labels are opinions. Some flagged PRs look sound, and labels can reflect a project's AI policy.
- Newcomers still fare worse: 35% of their good PRs reach "looks genuine", against 95% for authors with merged work there. Most wait in "needs a human look".
- Small samples. Treat differences of a few points as noise.
- CI results, assignees and learning from your answers were not measured.

## Repeat it

```sh
node eval/dataset.js                        # about 15 minutes; needs a GitHub token
node eval/run.js qwen3.5:9b                 # about 15 minutes on this GPU
node eval/train.js qwen3.5:9b --errors      # seconds
```

The data itself is not published in this repository, because it holds other people's words and code. Labels on GitHub change, so numbers will move a little.
