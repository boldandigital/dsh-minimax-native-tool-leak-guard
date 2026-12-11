/**
 * minimax-native-tool-leak-guard
 *
 * MiniMax-M3 speaks a native tool-call protocol that its Anthropic-compatible
 * endpoint sometimes fails to translate into an Anthropic `tool_use` block.
 * When that conversion fails, the raw native markup arrives as a plain `text`
 * block instead:
 *
 *     ]<]minimax[>[<invoke name="run_code">]<]minimax[>[<code>…</code>]<]minimax[>[</invoke>
 *
 * The harness sees a normal `stop`, so the turn ends with a garbled message and
 * the tool never runs. Worse, that message is persisted, fed back on every later
 * request, and teaches the model to repeat it.
 *
 * This plugin wraps the `llm/stream` waterfall:
 *
 *   1. a text or reasoning block is scanned for the native marker (MiniMax
 *      tokenizer special token id 200058) and for the native `<invoke name="…">`
 *      envelope that always follows it. A marker split across two delta chunks
 *      is still detected, because the scan runs over a sliding tail window;
 *   2. a block that carries the native envelope is held back from the moment the
 *      marker appears, so the markup never reaches the session, the transcript
 *      or the live view;
 *   3. the held text is only released when the block turns out to be ordinary
 *      prose that merely mentions the marker (for example an explanation of
 *      this very bug), so nothing is silently lost;
 *   4. a leaked block turns the attempt into a `MALFORMED_RESPONSE` failure, so
 *      `@deepseek-ai/dsh-llm-retry` re-issues the request. The attempt is
 *      settled as an `assistant/attempt`, never as a committed message, so no
 *      dirty prose and no tags enter the history, and the tool call the model
 *      intended is produced again by the fresh request;
 *   5. a response that is otherwise unsuccessful is left alone: the harness
 *      already handles it.
 *
 * Scope: the text and reasoning blocks of an assistant message. Reasoning is
 * included because the harness replays it to the provider, so a native call
 * hidden there would enter the history just the same.
 */

export const name = 'minimax-native-tool-leak-guard'

export const inject = []

/**
 * The native marker: MiniMax tokenizer special token id 200058. The tokenizer
 * serializes it with an optional zero-width space between segments, so the
 * pattern tolerates one at every segment boundary.
 */
const MARKER_PATTERN = '\\]\\u200b?<\\]\\u200b?minimax\\u200b?\\[\\u200b?>\\u200b?\\['

/** Every marker occurrence in a block. */
const MARKER_ALL = new RegExp(MARKER_PATTERN, 'g')

/** The first marker occurrence, with its index. */
const MARKER_FIRST = new RegExp(MARKER_PATTERN)

/**
 * The native tool-call envelope: the marker immediately followed by the
 * `<invoke name="…">` tag that opens every native MiniMax tool call.
 */
const INVOKE_ENVELOPE = new RegExp(MARKER_PATTERN + '\\u200b?<invoke\\s+name="([^"]*)"')

/** The closing tag of the native tool-call envelope. */
const CLOSE_TAG = '</invoke>'

/**
 * How much trailing text stays buffered while a block is still being read.
 * Longer than the marker, so a marker split across two deltas is detected
 * before any of it is emitted.
 */
const TAIL_WINDOW = 64

/** The failure the guard raises so the request is retried. */
const FAILURE_CODE = 'MALFORMED_RESPONSE'

const FAILURE_MESSAGE =
  'The model returned a native MiniMax tool call as plain text; the provider did not '
  + 'convert it into a tool call, so this attempt was discarded and retried.'

/**
 * Decide whether one text block carries a native MiniMax tool call, or merely
 * mentions the marker in prose.
 *
 * A genuine leak repeats the marker before every tag of the native protocol and
 * closes with `</invoke>`. Prose that talks about the markup quotes the marker
 * once, usually inside backticks or a fenced block, and does not close an
 * envelope.
 *
 * @param {string} text - the full text of the block.
 * @param {string} [contextText] - text of the request the block answers.
 * @param {object} [options] - classification options.
 * @param {boolean} [options.requireTerminalEnvelope] - when true (the default
 *   for assistant text), the envelope must be the last thing in the block. A
 *   reasoning block is not required to end there, because the model may keep
 *   thinking after emitting the native call.
 * @returns {{kind: 'leak'|'prose', toolName?: string, envelope?: string, reason?: string}}
 */
export function classifyBlock(text, contextText = '', options = {}) {
  const requireTerminalEnvelope = options.requireTerminalEnvelope !== false
  if (typeof text !== 'string' || text === '') return { kind: 'prose' }

  const markers = text.match(MARKER_ALL)
  // One marker is a mention; the native protocol repeats it before every tag.
  if (markers === null || markers.length < 2) return { kind: 'prose' }

  const envelope = INVOKE_ENVELOPE.exec(text)
  if (envelope === null) return { kind: 'prose' }
  if (!text.includes(CLOSE_TAG)) return { kind: 'prose' }
  // The native call is the last thing the model produced.
  if (requireTerminalEnvelope && !text.trimEnd().endsWith(CLOSE_TAG)) return { kind: 'prose' }
  // Quoted markup keeps its marker inside code formatting.
  if (text.includes('```')) return { kind: 'prose' }
  if (/`\]\u200b?<\]\u200b?minimax/.test(text)) return { kind: 'prose' }

  const start = MARKER_FIRST.exec(text)
  if (start === null) return { kind: 'prose' }
  const close = text.lastIndexOf(CLOSE_TAG)
  const native = text.slice(start.index, close + CLOSE_TAG.length)

  // The model quoting markup it was shown is not a gateway failure.
  //
  // The whole envelope must be present in the request, not a prefix of it: a
  // prefix is shared by every leak of the same tool, so a prefix probe vetoed
  // 10 of 32 genuine leaks in the corpus once an earlier leak of the same tool
  // had entered the history. Comparing the full envelope only matches when the
  // request really carries this exact native call.
  if (contextText !== '' && contextText.includes(native)) {
    return { kind: 'prose', reason: 'echo' }
  }

  return { kind: 'leak', toolName: envelope[1], envelope: native }
}

/**
 * Collect the readable text of a request, used to recognise echoed markup.
 *
 * @param {object} options - the `GenerateOptions` of the request.
 * @returns {string} every text block of the request, joined by newlines.
 */
export function requestContextText(options) {
  const parts = []
  if (options === undefined || options === null) return ''
  if (typeof options.system === 'string') parts.push(options.system)
  const messages = options.messages
  if (!Array.isArray(messages)) return parts.join('\n')
  for (const message of messages) {
    const content = message === undefined || message === null ? undefined : message.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block !== null && typeof block === 'object'
        && block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      }
    }
  }
  return parts.join('\n')
}

/**
 * Wrap one raw harness LLM chunk stream.
 *
 * @param {AsyncIterable<any>} source - the raw chunk stream.
 * @param {object} [options] - the `GenerateOptions` of the request.
 * @param {(message: string) => void} [warn] - diagnostic sink.
 */
export async function* guardStream(source, options = {}, warn = () => {}) {
  const contextText = requestContextText(options)

  /** The text or reasoning block currently being read. */
  let active
  /** A block carried a native tool call and was withheld. */
  let leaked = false

  const emit = function* (chunk, text) {
    if (text === '') return
    yield { ...chunk, text }
  }

  /**
   * Close the active block.
   *
   * @param {any} [end] - the `block-end` chunk, when the adapter sent one.
   * @param {string} [text] - the authoritative text of the block.
   */
  const closeBlock = function* (end, text) {
    if (active === undefined) {
      if (end !== undefined) yield end
      return
    }
    const block = active
    active = undefined
    const body = text ?? block.text
    const verdict = classifyBlock(body, contextText, {
      requireTerminalEnvelope: block.kind === 'text',
    })
    if (verdict.kind === 'leak') {
      // The markup is withheld and its block-end is dropped, so the block
      // assembles from the prose that preceded the marker.
      leaked = true
      if (typeof warn === 'function') {
        warn(`withheld a ${block.kind} block that leaked a native MiniMax tool call (${verdict.toolName})`)
      }
      return
    }
    // Ordinary prose: release everything that was held back.
    yield* emit({ type: `${block.kind}-delta`, index: block.index }, block.buf)
    if (end !== undefined) yield end
  }

  for await (const chunk of source) {
    if (chunk === null || typeof chunk !== 'object') {
      yield chunk
      continue
    }

    if (chunk.type === 'block-start'
      && (chunk.blockType === 'text' || chunk.blockType === 'reasoning')) {
      yield* closeBlock()
      active = {
        index: chunk.index,
        kind: chunk.blockType,
        buf: '',
        text: '',
        holding: false,
      }
      continue
    }

    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
      const kind = chunk.type === 'text-delta' ? 'text' : 'reasoning'
      if (active === undefined || active.index !== chunk.index || active.kind !== kind) {
        yield* closeBlock()
        active = { index: chunk.index, kind, buf: '', text: '', holding: false }
      }
      active.text += chunk.text
      if (active.holding) {
        // Everything after the marker is withheld until the block is judged.
        active.buf += chunk.text
        continue
      }
      active.buf += chunk.text
      const marker = MARKER_FIRST.exec(active.buf)
      if (marker !== null) {
        // The prose before the marker is real content; the marker onward is not.
        const before = active.buf.slice(0, marker.index)
        active.buf = active.buf.slice(marker.index)
        active.holding = true
        yield* emit(chunk, before)
        continue
      }
      const cut = active.buf.length - TAIL_WINDOW
      if (cut > 0) {
        const head = active.buf.slice(0, cut)
        active.buf = active.buf.slice(cut)
        yield* emit(chunk, head)
      }
      continue
    }

    if (chunk.type === 'block-end' && chunk.block !== undefined && chunk.block !== null
      && (chunk.block.type === 'text' || chunk.block.type === 'reasoning')) {
      if (active !== undefined && (active.index !== chunk.index || active.kind !== chunk.block.type)) {
        yield* closeBlock()
        yield chunk
        continue
      }
      yield* closeBlock(chunk, chunk.block.text)
      continue
    }

    if (chunk.type === 'finish') {
      yield* closeBlock()
      if (leaked && (chunk.reason?.kind === 'stop' || chunk.reason?.kind === 'tool-calls')) {
        if (typeof warn === 'function') {
          warn('the response leaked a native MiniMax tool call; retrying the request')
        }
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { message: FAILURE_MESSAGE, code: FAILURE_CODE } },
        }
        continue
      }
      yield chunk
      continue
    }

    yield chunk
  }

  // The stream ended mid-block: never swallow content silently.
  yield* closeBlock()
}

/**
 * Register the guard. Every LLM request stream produced below it passes through
 * {@link guardStream}.
 *
 * @param {object} ctx - the plugin context.
 */
export function apply(ctx) {
  let logger
  try {
    logger = ctx.logger ? ctx.logger('minimax-native-tool-leak-guard') : undefined
  } catch {
    logger = undefined
  }
  const warn = (message) => {
    try {
      logger?.warn?.(message)
    } catch {
      /* logging must never break a request */
    }
  }

  try {
    ctx.on('llm/stream', (options, next) => {
      const stream = next()
      if (stream === null || typeof stream !== 'object'
        || typeof stream[Symbol.asyncIterator] !== 'function') {
        return stream
      }
      return guardStream(stream, options, warn)
    }, { global: true })
  } catch (error) {
    warn(`could not register the llm/stream guard: ${error instanceof Error ? error.message : String(error)}`)
  }
}
