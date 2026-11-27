/**
 * dsh-token-squeeze — lossless-first tool-output compression for DeepSeek Harness.
 *
 * One `tools/post-execute` pass composes four mechanisms:
 *
 *   1. denoise  — terminal escapes, blank runs, repeated lines (no information lost)
 *   2. reshape  — JSONL / JSON / aligned console tables become compact records
 *   3. budget   — per-result character cap keeping head and tail; the full text
 *                 is spilled to disk first, so nothing is unrecoverable
 *   4. dedupe   — a byte-identical result already returned earlier in this
 *                 session collapses to a one-line pointer at that earlier call
 *
 * Every step is gated by "never worse": content is replaced only when the
 * result is strictly shorter, and the lossy steps must save at least
 * `minSavingChars` on their own.
 *
 * The hook only ever rewrites model-facing `content`. The programmatic `value`
 * of a tool call is never touched, so PTC programs keep exact data.
 *
 * @module dsh-token-squeeze
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { estimateTokens, squeezeText } from './compress.js'

/** Cordis plugin identity. */
export const name = 'token-squeeze'
/** Tool results arrive through the tool registry. */
export const inject = ['tools']

/** Everything the squeeze pass can be tuned by. */
export const Config = z.object({
  enabled: z.boolean().default(true).description('Master switch for the whole squeeze pass.'),
  denoise: z.boolean().default(true).description('Strip ANSI escapes, blank runs and repeated lines.'),
  reshape: z.boolean().default(true).description('Render JSON / JSONL / aligned tables as compact records.'),
  budget: z.boolean().default(true).description('Apply the per-result character cap.'),
  budgetChars: z.number().default(16000).description('Character cap per tool result; 0 disables the cap.'),
  errorBudgetChars: z.number().default(12000).description('Character floor for failed tool results (keep errors readable).'),
  minSavingChars: z.number().default(800).description('A lossy step must save at least this many characters.'),
  minChars: z.number().default(200).description('Results shorter than this are left untouched.'),
  skipTools: z.array(z.string()).default(['write', 'edit']).description('Tool names whose results are never rewritten.'),
  dedupe: z.boolean().default(true).description('Collapse byte-identical results seen earlier in the session.'),
  dedupeTtlMs: z.number().default(600000).description('How long a returned result stays dedupe-able.'),
  dedupeMinChars: z.number().default(400).description('Only dedupe results at least this long.'),
  spill: z.boolean().default(true).description('Write the original text to disk before dropping content.'),
  spillDir: z.string().default('').description('Spill directory; empty means ~/.dsh/token-squeeze/spill.'),
  spillMaxBytes: z.number().default(4000000).description('Do not spill originals larger than this.'),
  notice: z.boolean().default(true).description('Prefix a one-line savings notice to rewritten results.'),
  verbose: z.boolean().default(false).description('Log every rewrite to the plugin logger.'),
})

const TEXT_BLOCK = 'text'

/** Stable JSON for dedupe keys: sorted object keys, bounded size. */
function canonicalArgs(args) {
  if (args === undefined || args === null) return ''
  const seen = new WeakSet()
  const walk = (value) => {
    if (value === null || typeof value !== 'object') return value
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    if (Array.isArray(value)) return value.map(walk)
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = walk(value[key])
    return out
  }
  try {
    return JSON.stringify(walk(args)).slice(0, 4000)
  } catch {
    return ''
  }
}

/** Human-readable character count. */
function formatChars(count) {
  if (count < 10000) return String(count)
  return `${(count / 1000).toFixed(1)}k`
}

/** The call id a dedupe pointer can name, if the runtime exposes one. */
function callIdOf(exec) {
  const candidate = exec?.callId ?? exec?.call?.id ?? exec?.toolCallId ?? exec?.id
  return typeof candidate === 'string' && candidate !== '' ? candidate : null
}

/**
 * Mount the squeeze pass.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context providing `tools`.
 * @param {import('@deepseek-ai/schemastery').default} config - resolved plugin config.
 */
export function apply(ctx, config) {
  if (config.enabled === false) return

  const log = ctx.logger?.('token-squeeze')
  const spillRoot = String(config.spillDir ?? '').trim() || join(homedir(), '.dsh', 'token-squeeze', 'spill')
  const skipTools = new Set(config.skipTools ?? [])
  const minChars = Math.max(0, Number(config.minChars ?? 200))
  const dedupeTtlMs = Math.max(0, Number(config.dedupeTtlMs ?? 600000))
  const dedupeMinChars = Math.max(0, Number(config.dedupeMinChars ?? 400))
  const minSavingChars = Math.max(0, Number(config.minSavingChars ?? 800))

  /** Result fingerprints already returned in this process, keyed per session. */
  const seen = new Map()
  const stats = { results: 0, rewritten: 0, deduped: 0, beforeChars: 0, afterChars: 0, beforeTokens: 0, afterTokens: 0 }

  /** Persist the pre-squeeze text so a lossy rewrite stays recoverable. */
  async function spill(sessionKey, text) {
    if (config.spill === false) return null
    if (Buffer.byteLength(text, 'utf8') > Number(config.spillMaxBytes ?? 4000000)) return null
    const digest = createHash('sha1').update(text).digest('hex').slice(0, 16)
    const dir = join(spillRoot, sessionKey.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64))
    const file = join(dir, `${digest}.txt`)
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(file, text, 'utf8')
      return file
    } catch (error) {
      log?.warn?.(`could not spill tool result: ${String(error)}`)
      return null
    }
  }

  /** Drop expired dedupe entries once the table grows past a sane bound. */
  function pruneSeen(now) {
    if (seen.size < 512) return
    for (const [key, entry] of seen) {
      if (now - entry.at > dedupeTtlMs) seen.delete(key)
    }
  }

  /** The single text body of a result, or null when the result mixes in media. */
  function textBody(content) {
    if (!Array.isArray(content) || content.length === 0) return null
    const parts = []
    for (const block of content) {
      if (block === null || typeof block !== 'object') return null
      if (block.type !== TEXT_BLOCK) return null
      parts.push(String(block.text ?? ''))
    }
    return parts.join('\n')
  }

  /**
   * Rewrite one accepted tool result.
   * @returns {Promise<object>} the decision to hand back to the pipeline
   */
  async function rewrite(exec, result, decision) {
    if (decision === null || typeof decision !== 'object') return decision
    if (decision.kind !== 'accept') return decision
    // A PTC value path carries programmatic data; model-facing content is unused.
    if (Object.hasOwn(decision, 'value')) return decision

    const toolName = typeof exec?.name === 'string' ? exec.name : 'tool'
    if (skipTools.has(toolName)) return decision

    const body = textBody(decision.content ?? result?.content)
    if (body === null || body.length < minChars) return decision

    stats.results += 1
    const isError = result?.isError === true
    const beforeTokens = estimateTokens(body)
    const sessionId = exec?.agent?.session?.id
    const sessionKey = typeof sessionId === 'string' && sessionId !== '' ? sessionId : 'session'
    const digest = createHash('sha1').update(body).digest('hex')

    // 1. Dedupe: the same bytes from the same tool and arguments in one session.
    if (config.dedupe !== false && body.length >= dedupeMinChars) {
      const key = `${sessionKey}\u0000${toolName}\u0000${canonicalArgs(exec?.args)}\u0000${digest}`
      const now = Date.now()
      const previous = seen.get(key)
      if (previous !== undefined && now - previous.at <= dedupeTtlMs) {
        stats.deduped += 1
        stats.beforeChars += body.length
        const pointer = previous.callId === null
          ? 'an earlier call in this session'
          : `call ${previous.callId}`
        const stub = `[token-squeeze] identical result already returned by ${pointer} for ${toolName}; `
          + `content unchanged (${formatChars(body.length)} chars) — reuse that result instead of calling again.`
        stats.afterChars += stub.length
        stats.beforeTokens += beforeTokens
        stats.afterTokens += estimateTokens(stub)
        if (config.verbose) log?.info?.(`dedupe ${toolName}: ${body.length} -> ${stub.length} chars`)
        return { ...decision, content: [{ type: TEXT_BLOCK, text: stub }] }
      }
      pruneSeen(now)
      seen.set(key, { at: now, callId: callIdOf(exec) })
    }

    // 2. Squeeze: denoise, reshape, budget.
    const budgetChars = config.budget === false
      ? 0
      : Math.max(Number(config.budgetChars ?? 16000), isError ? Number(config.errorBudgetChars ?? 12000) : 0)
    const squeezed = squeezeText(body, {
      denoise: config.denoise !== false,
      reshape: config.reshape !== false,
      budgetChars,
    })
    if (squeezed.after >= squeezed.before) return decision

    const saved = squeezed.before - squeezed.after
    if (squeezed.lossy && saved < minSavingChars) return decision
    if (!squeezed.lossy && saved < minChars) return decision

    const spillPath = squeezed.lossy ? await spill(sessionKey, body) : null
    const percent = Math.round((saved / squeezed.before) * 100)
    const notice = config.notice === false || saved < 200
      ? ''
      : `[token-squeeze] ${toolName}: ${formatChars(squeezed.before)} -> ${formatChars(squeezed.after)} chars `
        + `(-${percent}%, ${squeezed.steps.join('+')}${spillPath === null ? '' : `; full text ${spillPath}`})\n\n`

    const text = `${notice}${squeezed.text}`
    stats.rewritten += 1
    stats.beforeChars += squeezed.before
    stats.afterChars += text.length
    stats.beforeTokens += beforeTokens
    stats.afterTokens += estimateTokens(text)
    if (config.verbose) {
      log?.info?.(
        `squeeze ${toolName}: ${squeezed.before} -> ${squeezed.after} chars `
        + `(${squeezed.steps.join('+') || 'noop'}, ~${Math.max(0, beforeTokens - estimateTokens(text))} tokens saved)`,
      )
    }
    if (stats.rewritten % 25 === 0) {
      log?.info?.(
        `session total: ${stats.rewritten} results rewritten, ${stats.deduped} deduped, `
        + `${formatChars(stats.beforeTokens - stats.afterTokens)} tokens `
        + `(~${formatChars(stats.beforeChars - stats.afterChars)} chars) saved`,
      )
    }
    return { ...decision, content: [{ type: TEXT_BLOCK, text }] }
  }

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      return await rewrite(exec, result, decision)
    } catch (error) {
      log?.warn?.(`squeeze skipped for this result: ${String(error)}`)
      return decision
    }
  }, { prepend: true })

  // A plugin reload or session teardown should not keep fingerprints alive.
  ctx.effect(() => () => seen.clear(), 'token-squeeze dedupe table')
}
