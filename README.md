# Velvetrope

**A polite, private bouncer for your pull-request queue.**

Velvetrope reads the open pull requests in your project and tells you which to review first, which need a question answered, and which look like low effort or spam. It shows its evidence for every suggestion. It runs on your machine, with a local model or a cloud one you choose, and it never closes anything.

- **Your whole queue, sorted into lanes.** What to review first, newcomers whose change checks out on paper, what needs a human look, and what is waiting for its author.
- **Whose turn is it?** Failing checks, a missing sign-off, conflicts and unanswered replies move a pull request out of your way, with the reason.
- **Try it on your own past.** `backtest` compares its suggestions with what you really merged and declined.
- **Same work, once.** Pull requests that change the same thing are grouped, with a suggested one to start from.
- **The change and the person, kept apart.** You see both, and an author's record alone never marks a change as low effort.
- **Evidence, not vibes.** Every suggestion lists facts you can check in seconds. Remarks from the model must quote the pull request, and invented quotes are thrown away.
- **Private by default.** Pull requests are read by a model on your computer. Claude, ChatGPT and others work too, but only after you agree to send them the code.
- **Fair to newcomers.** Account age, profile, grammar and writing style are never used. AI-assisted work is fine; it is judged like any other change.
- **You decide.** Nothing is posted until you confirm the exact text. There is no code that can close or merge a pull request.
- **Learns your taste.** After three good and three bad answers from you, it adapts to that repository.

**Maintainers: [try it on your own past pull requests](docs/TRY-IT.md).** It takes about ten minutes, posts nothing, and your feedback decides what gets built next.

## Start

**Download:** one file for Windows or Linux (64-bit), from the [releases page](https://github.com/Dr-At0mic/velvetrope/releases/latest). Nothing else to install. On Windows, double-click it. On Linux, run `chmod +x velvetrope-*` and start it in a terminal. The dashboard opens in your browser. The files are not code-signed, so Windows may show a SmartScreen warning; compare the `.sha256` file if you want to be sure.

**From source:** you need [Node.js](https://nodejs.org) 22.13 or newer. There are no other dependencies.

```sh
node bin/velvetrope.js serve owner/repo --open
```

Then open **Settings** and add two things:

1. **GitHub access.** If you ran `gh auth login`, this is already done. Otherwise paste a token (see below).
2. **A model**, if you want summaries. For a private, free one install [Ollama](https://ollama.com) and run `ollama pull qwen3.5:9b` (about 6.6 GB; fits a 12 GB GPU). Or choose Claude, ChatGPT, Gemini, OpenRouter or any OpenAI-compatible server. Without a model the evidence checks still work, slightly less accurately.

The queue is read again every 10 minutes. Each scan reads up to 50 new pull requests, newest first, and the next one carries on from there, so a large backlog fills up by itself. Unchanged pull requests are not read again.

In the dashboard you can search, filter by area, see duplicates, authors with several pull requests and work that has gone quiet, and act on several at once. Keys: `J` and `K` move, `X` selects, `/` searches. **Read deeper** gives the model the code around one change for a fuller explanation.

| Command | What it does |
| --- | --- |
| `check owner/repo#123` | Reads one pull request and drafts a reply; `--deep` adds the surrounding code |
| `scan owner/repo` | Prints the ranked queue; `--json` for scripts |
| `serve [owner/repo ...]` | Starts the dashboard; `--open` opens it in your browser |
| `backtest owner/repo` | Reads your recently decided pull requests as they looked when opened, and compares its suggestions with what you did |
| `doctor` | Checks the setup |

Run `--help` for all options. `node scripts/build.js` builds the program for the system it runs on.

## Keys and privacy

**GitHub token.** [Create a fine-grained token](https://github.com/settings/personal-access-tokens/new) for your repositories, with read access to Contents, Issues, Pull requests and Commit statuses. To post comments and labels, make Pull requests "Read and write". Fine-grained tokens only write to repositories you own or that your organisation allows.

**Where to put keys.** Use the Settings page, or copy [.env.example](.env.example) to `.env` and fill it in. Never put a key in a README, an issue or a commit. Keys saved in Settings go to `secrets.json` in `~/.velvetrope`, as plain text in your user folder, and the page never shows them again. Settings saved on the page win over `.env`; command-line flags win over both.

**Cloud models.** The title, description and code changes of each pull request are sent to the company you choose, and it bills you. Velvetrope asks for your yes for each company separately, sends a key only to the company it belongs to, and stops at a daily limit you set (200 reads by default). For private code, prefer a local model. With recent Claude models, a read that the safety checks decline is retried by Anthropic on another Claude model.

## How well does it work?

Measured on 227 pull requests from 52 repositories that were kept out of training, using labels the maintainers set themselves:

| | With local model | Rules only |
| --- | --- | --- |
| Ranks a good PR ahead of a bad one (0.5 is chance) | 0.83 | 0.80 |
| Good PRs wrongly flagged | 2.7% | 0.9% |
| Slop and spam flagged | 26% | 13% |
| Good PRs marked "looks genuine" | 57% | 61% |
| Slop and spam marked "looks genuine" | 15% | 13% |

In short: it is good at sorting a queue and **not good enough to reject anything on its own**. Most slop lands in "needs a human look". Telling slop from spam is unreliable. These numbers are for `qwen3.5:9b`; cloud models have not been measured, so check one with `backtest` first. The local model adds a little accuracy; its main use is the plain summary and the questions it drafts. Details and limits are in the [evaluation](docs/EVALUATION.md).

## On GitHub Actions

Optional. [examples/velvetrope.yml](examples/velvetrope.yml) runs on a schedule and writes a ranked table to the job summary. It does not use `pull_request_target`, which GitHub [blocks by default](https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2/) in public repositories since December 2026. It can add neutral labels if you ask; it never comments or closes.

## How it works

1. **Collect** the diff, linked issues, competing pull requests, your contribution rules and the author's public merge record.
2. **Check** about 25 facts in code: imports that do not resolve, tests that are claimed but missing, placeholders, promotion, duplicates, and so on.
3. **Read** the change with a model that has no tools, fills in a fixed form, and is told to treat the pull request as untrusted data.
4. **Score** with a small additive model learned from real maintainer decisions. Each bar in the dashboard is one term of that sum. A negative suggestion needs at least two concerns, one of them about the change itself.
5. **Sort** by whose turn it is, and group pull requests that change the same thing. Neither affects the score.

Pull request code is never run.

## More

- [Feasibility study](docs/FEASIBILITY.md): the problem, existing tools, gaps and roadmap
- [Evaluation](docs/EVALUATION.md): data, method, results and limits

## License

Free to use, change and share, also inside a company. **Not to sell**, as a product or as a service, without permission from Dr-At0mic. See [what that means](LICENSING.md) and the [license](LICENSE) (Apache 2.0 with the Commons Clause). [Contributions](CONTRIBUTING.md) are welcome.
