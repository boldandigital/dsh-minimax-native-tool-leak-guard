### Repository
https://github.com/boldandigital/dsh-minimax-native-tool-leak-guard

### One-line value
Keep MiniMax's native tool-call protocol out of your sessions: when the provider fails to turn it into a real tool call, the raw markup is withheld and the request is retried instead of committing a garbled message.

### Category
Models & Reasoning

### Install command
dsh plugin --profile web add dsh-minimax-native-tool-leak-guard

### Compatibility
DSH 0.2.2-rc.5, macOS / Linux / Windows, Node 22+.

### License
MIT

### Screenshots / demo
The plugin adds no panel and no tool of its own: it filters the model response stream, so there is nothing to click. What it does is visible in a transcript — a MiniMax turn that used to end in a line of raw markup now shows the retry and then a clean answer, and the markup never enters the history at all. The repository README describes the leak and the four stages of the guard, and docs/DETAIL.md describes the marker, the envelope rule and the measurements the rule is based on.

### Notes
This plugin is specific to MiniMax. The marker `]<]minimax[>[` is MiniMax tokenizer special token id 200058, and the native `<invoke name="…">` envelope is MiniMax's own protocol; another provider's model that quotes the markup in prose is left alone, because the rule requires the envelope to be complete and to close with `</invoke>`.

It needs one thing from the provider profile: `MALFORMED_RESPONSE` has to be in that profile's `retryPolicy.retryableCodes`, otherwise the withheld attempt is not re-issued and the turn simply ends empty. The retry machinery is the harness's own (@deepseek-ai/dsh-llm-retry) and the plugin adds no retry logic of its own.

It deliberately does not try to recover the tool call from the leaked markup. Measured on the corpus, only 9 of 20 leaks parse into a clean name and arguments once the marker is removed, so executing a recovered call would run the wrong thing more often than the right one. The attempt is discarded as an assistant/attempt — never a committed message — and the request is re-issued, which produces the tool call the model actually intended.

The plugin reads nothing, writes nothing and talks to no network service of its own. It holds no credentials and adds no settings page.

### Pre-submission checklist
- [x] README includes the listing statement: This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
- [x] Repository is public
- [x] GitHub topic `dsh-plugin` added
- [x] README includes the install command
- [x] Plugin exports an `apply(ctx)` module
- [x] Repository root includes a `package.json`
