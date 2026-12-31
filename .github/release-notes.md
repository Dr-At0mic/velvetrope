**First public test version.** Velvetrope sorts your open pull requests into what to review first, what needs a question answered, and what looks like low effort. It shows its evidence each time, and it cannot close or merge anything.

**Maintainers, please [try it on your own past pull requests](https://github.com/Dr-At0mic/velvetrope/blob/main/docs/TRY-IT.md)** and say where it is wrong. It takes about ten minutes and posts nothing.

## Download

| System | File |
| --- | --- |
| Windows, 64-bit Intel or AMD | the file ending in `windows-x64.exe` |
| Linux, 64-bit Intel or AMD | the file ending in `linux-x64`; run `chmod +x` on it first |

Nothing else needs installing. The files are not code-signed, so Windows may show a warning. Each has a `.sha256` file to check the download. You can also [run it from source](https://github.com/Dr-At0mic/velvetrope#start) with Node.js. There is no Mac or ARM program yet.

## License

Free to use, change and share, also inside a company, but [not to sell](https://github.com/Dr-At0mic/velvetrope/blob/main/LICENSING.md) without permission. The programs contain Node.js, which has its own license in `NODE-LICENSE.txt`.

## Know before you rely on it

- On 227 pull requests from repositories it had not seen, it wrongly flagged 2.7% of good ones and caught 25.6% of slop and spam. [How this was measured](https://github.com/Dr-At0mic/velvetrope/blob/main/docs/EVALUATION.md)
- Those numbers are for the local model `qwen3.5:9b`. Cloud models can be chosen but have not been measured.
- Without a model it still works, but flags less and writes no summaries.
