# dsh-minimax-native-tool-leak-guard

> **Removed 2026-12-12 — this plugin is not needed.**
>
> Measured before the decision: 34 leaks in 169,962 assistant messages
> (0.020%), across 23 of 2,564 sessions (0.90%). Every occurrence cost one
> re-typed prompt rather than lost work. That was judged cheaper than running
> a plugin on every response.
>
> It is gone from every profile and deprecated on npm. This repository stays
> public as the record of the diagnosis, and the code still works — but it is
> not installed, not listed in any index, and not recommended.

Keeps MiniMax's native tool-call protocol out of your DeepSeek Harness
sessions.

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

## Install

```sh
dsh plugin --profile web add dsh-minimax-native-tool-leak-guard
```

## The problem

MiniMax-M3 speaks a native tool-call protocol. Its Anthropic-compatible
endpoint is supposed to translate that into an Anthropic `tool_use` block, and
usually does. Sometimes it does not — and when it does not, the raw native
markup arrives as a plain `text` block:

```
]<]minimax[>[<invoke name="run_code">]<]minimax[>[<code>…</code>]<]minimax[>[</invoke>
```

The harness cannot parse that, so the tool never runs. The turn ends with a
normal `stop`, and the garbled message is committed to the session, shown in
the transcript, and sent back on every later request — which teaches the model
to repeat it.

Measured on this machine: 32 such leaks across 166,071 assistant messages
(~0.02%). Every one of them on the `minimax/MiniMax-M3.1-Flash` route.

## What the plugin does

It wraps the `llm/stream` waterfall, which is the one place every model
response passes through:

1. A text or reasoning block is scanned for the native marker — MiniMax
   tokenizer special token id 200058 — and for the native
   `<invoke name="…">` envelope that follows it. A marker split across two
   delta chunks is still caught, because the scan runs over a sliding tail
   window.
2. A block that carries the native envelope is withheld from the moment the
   marker appears, so the markup never reaches the session, the transcript or
   the live view.
3. The held text is released again if the block turns out to be ordinary prose
   that merely *mentions* the marker — an explanation of this very bug, for
   instance. Nothing is silently lost.
4. A leaked block turns the attempt into a `MALFORMED_RESPONSE` failure, so
   `@deepseek-ai/dsh-llm-retry` re-issues the request. The attempt settles as
   an `assistant/attempt`, never as a committed message, so no dirty prose and
   no tags enter the history — and the tool call the model *intended* is
   produced again by the fresh request.

Reasoning blocks are covered too, because the harness replays them to the
provider: a native call hidden in reasoning would enter the history exactly
like one in visible text.

## What it needs from the provider profile

The retry is the harness's own, and it is driven by the provider profile's
`retryPolicy`. `MALFORMED_RESPONSE` has to be in that profile's
`retryableCodes`, otherwise the request is not re-issued:

```yaml
llm-pi-ai:
  config:
    providers:
      minimax:
        retryPolicy:
          mode: normal
          maxRetries: 3
          retryableCodes:
            - MALFORMED_RESPONSE
```

## What it does not do

It does not try to recover the tool call from the leaked markup. Measured on
the corpus, only 9 of 20 leaks parse into a clean name and arguments even
after the marker is removed, so executing a recovered call would run the wrong
thing more often than it would run the right one. Suppressing the attempt and
re-issuing the request is both safer and simpler.

It also does not change what is sent to MiniMax. The leak is a server-side
conversion failure: it happens with the tool properly declared, it does not
happen when the same request is replayed, and no request shape, thinking
setting or provider route avoids it.

## Licence

MIT.

---

Built by [Bold and Digital](https://boldandigital.com) and [HostSalt](https://hostsalt.com). If you like this project, please give it a star on GitHub.
