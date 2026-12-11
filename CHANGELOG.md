# Changelog

All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## 0.1.0 — 2026-12-11

The first release.

### Added

- A filter on the `llm/stream` waterfall that withholds a model response
  block carrying MiniMax's native tool-call protocol, so the raw markup never
  reaches the session, the transcript or the live view.
- A `MALFORMED_RESPONSE` failure for a withheld block, which the harness's
  retry policy re-issues. The attempt settles as an `assistant/attempt`, so
  nothing dirty is committed to the history.
- Coverage of reasoning blocks as well as visible text, because the harness
  replays reasoning to the provider.
- An echo rule that compares the whole native envelope against the request,
  so a model quoting markup it was shown is released unchanged while a genuine
  leak of the same tool is still caught.
