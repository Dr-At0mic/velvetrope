# Try it on your own past pull requests

Velvetrope is new, and it needs maintainers who will tell it where it is wrong. This takes about ten minutes. It reads pull requests you already merged or declined, as they looked when they were opened, and compares its suggestions with what you did.

**It posts nothing.** This test only reads from GitHub, and results stay on your computer. No AI model is needed.

**It is free,** also for companies. You may not [sell it](../LICENSING.md).

**What to expect.** In [our own test](EVALUATION.md) it wrongly flagged about 3% of good pull requests and caught about a quarter of slop and spam. It is meant for sorting a queue, not for rejecting anything.

## 1. Get it

With [Node.js](https://nodejs.org) 22.13 or newer. There are no other packages to install:

```sh
git clone https://github.com/Dr-At0mic/velvetrope
cd velvetrope
```

Or download one file for Windows or Linux from the [releases page](https://github.com/Dr-At0mic/velvetrope/releases). Then use that file's name below in place of `node bin/velvetrope.js`. The files are not code-signed, so Windows may warn you.

## 2. Let it read GitHub

If you use the GitHub CLI and are signed in, skip this step. Velvetrope uses that sign-in.

Otherwise [create a fine-grained token](https://github.com/settings/personal-access-tokens/new). For a public repository choose **Public repositories** under repository access; it is read-only and needs no other permission. Then copy `.env.example` to `.env`, next to the program, and put the token after `GITHUB_TOKEN=`.

## 3. Run the test

Use a repository that gets pull requests from people outside the team. It needs at least 5 merged and 5 declined ones.

```sh
node bin/velvetrope.js backtest owner/repo --rules-only --limit 30
```

This reads up to 60 pull requests and takes about a minute. Leave out `--limit 30` to read up to 120.

## 4. Look for mistakes

These lines matter most:

- **Merged by you, but it would have warned.** Good work it would have treated badly. This is the worst mistake it can make.
- **Declined by you, but it would have said "review first".** Pull requests that would have wasted your time.

Open two or three of them. Was Velvetrope wrong, or was there another reason, such as a stale pull request?

## 5. Tell us

[Fill in the feedback form](https://github.com/Dr-At0mic/velvetrope/issues/new?template=feedback.yml). Only the first question is required. "I gave up at step 2" is useful feedback too.

Feedback is public. If your repository is private, leave out its name, numbers and titles.

## Want to go further?

Use it on your open queue for two weeks:

```sh
node bin/velvetrope.js serve owner/repo --open
```

For summaries and drafted questions, add a model under **Settings**: a local one through Ollama, or Claude, ChatGPT and others with your own key. A cloud model receives the pull request text and code. Comments and labels are posted only after you confirm the exact text.

To remove everything, delete the program folder and the `.velvetrope` folder in your home folder. Then revoke the token if you made one.
