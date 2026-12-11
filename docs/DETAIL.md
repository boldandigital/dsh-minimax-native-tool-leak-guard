# MiniMax native tool-call leak guard

Keeps MiniMax's native tool-call protocol out of the session.

## What it does

The plugin adds one thing to the harness: a filter on the model response
stream. Everything else is the harness's own machinery.

| Stage | What happens |
|---|---|
| Detect | A text or reasoning block is scanned for the native marker and the native `<invoke name="…">` envelope |
| Withhold | The block is held back from the marker onward, so the markup never reaches the session |
| Judge | The held text is released if the block turns out to be prose that merely mentions the marker |
| Fail | A real leak becomes a `MALFORMED_RESPONSE` failure, which the harness's retry policy re-issues |

## The marker

`]<]minimax[>[` is MiniMax tokenizer special token id 200058. It is 13
plain ASCII bytes — there is no zero-width space in it, whatever a
copy-paste may suggest. The tokenizer may serialize it with a zero-width
space at each segment boundary, so the pattern tolerates one there.

## Why the envelope has to be complete

A genuine leak repeats the marker before every tag of the native protocol and
closes with `</invoke>`. Prose that *talks about* the markup quotes the marker
once, usually inside backticks or a fenced block, and never closes an
envelope.

That is what separates the two, and the rule is deliberately narrow. A looser
rule — say, any block that contains the marker and the word `invoke` — would
flag the very explanations of this bug that people write to each other.

## Why the echo rule compares the whole envelope

A model that is shown markup in its request may quote it back. That is not a
gateway failure, so it is released unchanged.

The comparison is against the **whole** envelope, not a prefix of it. A prefix
is shared by every leak of the same tool, so once an earlier leak of
`run_code` had entered the history, a prefix rule vetoed 10 of the 32 genuine
leaks in the corpus and let them through to corrupt the session.

## Why reasoning blocks are covered

The harness replays reasoning to the provider: pi-ai maps an assistant
`thinking` block back to an Anthropic `thinking` block on the wire. A native
call hidden in reasoning would therefore enter the history exactly like one in
visible text.

Reasoning is judged with one relaxation: the envelope need not be the last
thing in the block, because a model may keep thinking after emitting the
call.

## Measured

| | |
|---|---|
| Genuine leaks caught | 32 / 32 |
| Genuine leaks vetoed as an echo | 0 |
| Prose blocks wrongly flagged | 0 of 4561 |
| Reasoning blocks wrongly flagged | 0 of 231 |

## What it does not do

It does not recover the tool call from the leaked markup. Only 9 of 20 leaks
parse into a clean name and arguments once the marker is removed, so
executing a recovered call would run the wrong thing more often than the
right one. The attempt is discarded and the request re-issued instead.

It does not change what is sent to MiniMax either. The leak is a server-side
conversion failure: it happens with the tool properly declared, it does not
reproduce when the same request is replayed, and no request shape, thinking
setting or provider route avoids it.
