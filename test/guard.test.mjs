/**
 * Regression tests for the MiniMax native tool-call leak guard.
 *
 * The corpus samples are taken verbatim from real DSH session transcripts
 * (the zstd-compressed JSONL files under `~/.dsh/sessions`), where the marker
 * is the MiniMax tokenizer special token id 200058.
 *
 * Run with: node --test plugins/minimax-native-tool-leak-guard/
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classifyBlock, guardStream, requestContextText } from '../lib/index.mjs'

const MARKER = '\u005d\u003c\u005dminimax\u005b\u003e\u005b'

/** A real leaked native call, truncated to the shape that matters. */
const LEAK = `${MARKER}<invoke name="run_code">${MARKER}<code>const r = await tools.bash({ command: "ls" })</code>${MARKER}</invoke>`

/** The same leak with a prose lead-in, as most corpus samples have. */
const LEAK_WITH_PROSE = `Both relaunched. Let me verify the shell agent's work while they run.${LEAK}`

/** Real corpus prose that only mentions the marker. */
const PROSE_MENTION = 'I\'ll investigate where that `\u005d\u003c\u005dminimax\u005b\u003e\u005b` delimiter comes from.'

async function collect(source) {
  const chunks = []
  for await (const chunk of source) chunks.push(chunk)
  return chunks
}

function textOf(chunks) {
  return chunks
    .filter(chunk => chunk.type === 'text-delta')
    .map(chunk => chunk.text)
    .join('')
}

function textStream(text, { splitAt = Infinity } = {}) {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    if (splitAt < text.length) {
      yield { type: 'text-delta', index: 0, text: text.slice(0, splitAt) }
      yield { type: 'text-delta', index: 0, text: text.slice(splitAt) }
    } else {
      yield { type: 'text-delta', index: 0, text }
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

test('classifyBlock flags a native tool call', () => {
  const verdict = classifyBlock(LEAK)
  assert.equal(verdict.kind, 'leak')
  assert.equal(verdict.toolName, 'run_code')
})

test('classifyBlock flags a native tool call after prose', () => {
  assert.equal(classifyBlock(LEAK_WITH_PROSE).kind, 'leak')
})

test('classifyBlock accepts prose that only mentions the marker', () => {
  assert.equal(classifyBlock(PROSE_MENTION).kind, 'prose')
})

test('classifyBlock accepts markup quoted inside backticks', () => {
  const quoted = `The malformed output looked like \`${LEAK}\``
  assert.equal(classifyBlock(quoted).kind, 'prose')
})

test('classifyBlock accepts markup quoted inside a fenced code block', () => {
  const fenced = `Reproduction:\n\`\`\`\n${LEAK}\n\`\`\`\n`
  assert.equal(classifyBlock(fenced).kind, 'prose')
})

test('classifyBlock accepts a single marker with no envelope', () => {
  assert.equal(classifyBlock(`the marker is ${MARKER} here`).kind, 'prose')
})

test('classifyBlock accepts markup the request already contained', () => {
  const verdict = classifyBlock(LEAK, `here is the broken output: ${LEAK}`)
  assert.equal(verdict.kind, 'prose')
  assert.equal(verdict.reason, 'echo')
})

test('classifyBlock does not veto a leak because the request held the same tool', () => {
  // A 40-character prefix of the envelope is shared by every leak of the same
  // tool, so a prefix probe vetoed 10 of 32 genuine leaks in the corpus once an
  // earlier leak of that tool had entered the history. Only the whole envelope
  // counts as an echo.
  const earlier = LEAK.replace('const r =', 'const q =')
  const verdict = classifyBlock(LEAK, `earlier attempt produced: ${earlier}`)
  assert.equal(verdict.kind, 'leak')
})

test('classifyBlock accepts a reasoning envelope that is not terminal', () => {
  const reasoning = `I should call the tool now.${LEAK} Then I will check the result.`
  const verdict = classifyBlock(reasoning, '', { requireTerminalEnvelope: false })
  assert.equal(verdict.kind, 'leak')
})

test('classifyBlock rejects a non-terminal envelope in assistant text', () => {
  const trailing = `Tool call follows.${LEAK} And then some prose.`
  assert.equal(classifyBlock(trailing).kind, 'prose')
})

test('a leaked block is withheld and the request is retried', async () => {
  const chunks = await collect(guardStream(textStream(LEAK_WITH_PROSE)))
  assert.equal(textOf(chunks), 'Both relaunched. Let me verify the shell agent\'s work while they run.')
  const finish = chunks.at(-1)
  assert.equal(finish.type, 'finish')
  assert.equal(finish.reason.kind, 'error')
  assert.equal(finish.reason.failure.code, 'MALFORMED_RESPONSE')
  // The leaked markup never reaches the consumer.
  assert.equal(textOf(chunks).includes(MARKER), false)
})

test('a marker split across two deltas is still detected', async () => {
  const splitAt = LEAK.indexOf(MARKER) + 3
  const chunks = await collect(guardStream(textStream(LEAK, { splitAt })))
  assert.equal(textOf(chunks).includes(MARKER), false)
  assert.equal(chunks.at(-1).reason.kind, 'error')
})

test('prose that mentions the marker passes through unchanged', async () => {
  const chunks = await collect(guardStream(textStream(PROSE_MENTION)))
  assert.equal(textOf(chunks), PROSE_MENTION)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('a clean response is passed through untouched', async () => {
  const prose = 'All checks passed. The landing page renders the new palette.'
  const chunks = await collect(guardStream(textStream(prose)))
  assert.equal(textOf(chunks), prose)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('a real tool call alongside the leak still runs', async () => {
  const source = (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: LEAK }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: LEAK } }
    yield { type: 'block-start', index: 1, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 1, id: 'call_1', name: 'bash', argumentsDelta: '{}' }
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call_1', name: 'bash', arguments: '{}' } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })()
  const chunks = await collect(guardStream(source))
  assert.equal(textOf(chunks), '')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'MALFORMED_RESPONSE')
  // The real tool call survives, so the attempt is not silently lost.
  assert.equal(chunks.some(chunk => chunk.type === 'tool-call-delta'), true)
})

test('a native call hidden in a reasoning block is withheld', async () => {
  // The harness replays reasoning to the provider, so a native call hidden
  // there would enter the history just the same.
  const source = (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    yield { type: 'reasoning-delta', index: 0, text: `I will call it now.${LEAK}` }
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: `I will call it now.${LEAK}` } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const chunks = await collect(guardStream(source))
  const reasoning = chunks
    .filter(chunk => chunk.type === 'reasoning-delta')
    .map(chunk => chunk.text)
    .join('')
  assert.equal(reasoning.includes(MARKER), false)
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'MALFORMED_RESPONSE')
})

test('ordinary reasoning is passed through unchanged', async () => {
  const thinking = 'The user wants a file read, so I will call the tool with a short program.'
  const source = (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    yield { type: 'reasoning-delta', index: 0, text: thinking }
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: thinking } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const chunks = await collect(guardStream(source))
  const reasoning = chunks
    .filter(chunk => chunk.type === 'reasoning-delta')
    .map(chunk => chunk.text)
    .join('')
  assert.equal(reasoning, thinking)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('an error finish is left alone', async () => {
  const source = (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: LEAK }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: LEAK } }
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'upstream', code: 'SERVER' } } }
  })()
  const chunks = await collect(guardStream(source))
  assert.equal(chunks.at(-1).reason.failure.code, 'SERVER')
})

test('requestContextText collects user and system text', () => {
  const text = requestContextText({
    system: 'be brief',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'x', name: 'bash', arguments: '{}' }] },
    ],
  })
  assert.equal(text.includes('be brief'), true)
  assert.equal(text.includes('hello'), true)
  assert.equal(text.includes('tool-call'), false)
})

test('the guard never throws on a malformed chunk', async () => {
  const source = (async function* () {
    yield null
    yield 'not-an-object'
    yield { type: 'text-delta', index: 0 }
    yield { type: 'block-end', index: 0, block: { type: 'text' } }
    yield { type: 'finish' }
  })()
  const chunks = await collect(guardStream(source))
  assert.equal(chunks.length, 5)
})
