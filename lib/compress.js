/**
 * Pure text transforms for dsh-token-squeeze.
 *
 * Nothing in this file touches DSH or the filesystem, so every rule can be
 * exercised with plain `node --test`. The plugin composes these steps; each one
 * only ever runs when it makes the text strictly shorter.
 */

/** Coarse character-per-token ratio for prose and source code. */
export const CHARS_PER_TOKEN = 4

/** Code points that tokenizers spend roughly one token each on (CJK, Hangul). */
const WIDE_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g

/**
 * Estimate the tokens a text will cost once it reaches the model.
 *
 * Latin text and code run about four characters per token; CJK and full-width
 * punctuation cost closer to one token per character, so they are counted
 * separately instead of making a hidden 4x underestimate.
 *
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (text.length === 0) return 0
  const wide = text.match(WIDE_CHAR)?.length ?? 0
  return wide + Math.ceil((text.length - wide) / CHARS_PER_TOKEN)
}

const ANSI_CSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g
const ANSI_OSC = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g
const ANSI_SINGLE = /\u001B[@-Z\\-_]/g

/**
 * Remove terminal escape sequences and normalize line endings.
 * Progress bars, colored diffs and spinner output drop from hundreds of bytes
 * per line to the text that actually carries information.
 * @param {string} text
 * @returns {string}
 */
export function stripAnsi(text) {
  return text
    .replace(ANSI_OSC, '')
    .replace(ANSI_CSI, '')
    .replace(ANSI_SINGLE, '')
    .replace(/\r\n?/g, '\n')
}

/**
 * Collapse runs of blank lines into one and strip trailing whitespace.
 * @param {string} text
 * @returns {string}
 */
export function collapseBlankLines(text) {
  const lines = text.split('\n')
  const out = []
  let blanks = 0
  for (const line of lines) {
    if (line.trim() === '') {
      blanks += 1
      if (blanks > 1) continue
      out.push('')
      continue
    }
    blanks = 0
    out.push(line.replace(/[ \t]+$/, ''))
  }
  return out.join('\n')
}

/**
 * Replace runs of identical consecutive lines with one copy plus a count.
 * A 400-line log that repeats one warning keeps both the warning and the count.
 * @param {string} text
 * @param {{ minRun?: number, minLength?: number }} [options]
 * @returns {string}
 */
export function collapseRepeatedLines(text, options = {}) {
  const minRun = options.minRun ?? 4
  const minLength = options.minLength ?? 8
  const lines = text.split('\n')
  const out = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    let run = 1
    while (index + run < lines.length && lines[index + run] === line) run += 1
    const worthCollapsing = line.trim() !== '' && (line.length >= minLength || /[A-Za-z0-9]/.test(line))
    if (run >= minRun && worthCollapsing) {
      out.push(line, `[… previous line repeated ${run - 1} more time${run - 1 === 1 ? '' : 's'}]`)
      index += run
      continue
    }
    out.push(line)
    index += 1
  }
  return out.join('\n')
}

/**
 * Lossless-ish pass: escapes, blank runs, repeated lines.
 * @param {string} text
 * @returns {string}
 */
export function denoise(text) {
  return collapseRepeatedLines(collapseBlankLines(stripAnsi(text)))
}

const COLUMN_GAP = /[ \t]{2,}/

/**
 * Split aligned console tables into rows of cells.
 * @param {string} text
 * @returns {string[][] | null}
 */
export function tableRows(text) {
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  if (lines.length < 8) return null
  const first = lines[0].trim().split(COLUMN_GAP)
  if (first.length < 2) return null
  const rows = []
  for (const line of lines) {
    const cells = line.trim().split(COLUMN_GAP)
    if (cells.length !== first.length) return null
    rows.push(cells)
  }
  return rows
}

/**
 * Render `rows` as header + sampled body, keeping counts visible.
 * @param {string[][]} rows
 * @param {{ head?: number, tail?: number, maxRows?: number }} [options]
 * @returns {string | null}
 */
export function sampleRows(rows, options = {}) {
  const head = options.head ?? 12
  const tail = options.tail ?? 8
  const maxRows = options.maxRows ?? 30
  if (rows.length <= maxRows) return null
  const header = rows[0]
  const body = rows.slice(1)
  if (body.length <= head + tail) return null
  const kept = []
  for (let i = 0; i < head && i < body.length; i += 1) kept.push(body[i])
  const stride = Math.max(1, Math.floor((body.length - head - tail) / Math.max(1, maxRows - head - tail)))
  if (stride > 1) {
    for (let i = head; i < body.length - tail; i += stride) kept.push(body[i])
  }
  for (let i = Math.max(head, body.length - tail); i < body.length; i += 1) kept.push(body[i])
  const omitted = body.length - kept.length
  const render = (cells) => cells.join(' | ')
  const lines = [render(header), '---', ...kept.map(render)]
  lines.push(`[… ${omitted} of ${body.length} rows omitted, stride ${stride}]`)
  return lines.join('\n')
}

/**
 * Minify a JSON document when the whitespace is pure overhead.
 * @param {string} text
 * @returns {string | null}
 */
export function minifyJson(text) {
  const trimmed = text.trim()
  if (!/^[[{]/.test(trimmed)) return null
  try {
    const value = JSON.parse(trimmed)
    const minified = JSON.stringify(value)
    return minified.length < trimmed.length * 0.9 ? minified : null
  } catch {
    return null
  }
}

const escapeCell = (value) => String(value).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')

/**
 * Turn an array of uniform objects into a compact `key | key` table.
 * @param {unknown} value
 * @param {{ maxRows?: number }} [options]
 * @returns {string | null}
 */
export function tabulateRecords(value, options = {}) {
  const maxRows = options.maxRows ?? 30
  if (!Array.isArray(value) || value.length < 8) return null
  const keys = Object.keys(value[0] ?? {})
  if (keys.length < 2) return null
  for (const record of value) {
    if (record === null || typeof record !== 'object' || Array.isArray(record)) return null
    const recordKeys = Object.keys(record)
    if (recordKeys.length !== keys.length) return null
    for (const key of keys) if (!(key in record)) return null
  }
  const rows = [keys, ...value.map((record) => keys.map((key) => escapeCell(record[key])))]
  const sampled = sampleRows(rows, { head: maxRows - 10, tail: 6, maxRows })
  const rendered = sampled ?? rows.map((cells) => cells.join(' | ')).join('\n')
  return `# ${value.length} records × ${keys.length} fields\n${rendered}`
}

/**
 * Parse newline-delimited JSON into the same compact table.
 * @param {string} text
 * @param {{ maxRows?: number }} [options]
 * @returns {string | null}
 */
export function tabulateJsonLines(text, options = {}) {
  const lines = text.trim().split('\n')
  if (lines.length < 8) return null
  const records = []
  try {
    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed === '') return null
      records.push(JSON.parse(trimmed))
    }
  } catch {
    return null
  }
  const table = tabulateRecords(records, options)
  return table === null ? null : `${table}\n# source: JSONL, ${lines.length} lines`
}

/**
 * Apply the structural pass: JSON tables, JSONL tables, console tables, minified JSON.
 * @param {string} text
 * @param {{ maxRows?: number, jsonMaxChars?: number }} [options]
 * @returns {string}
 */
export function reshape(text, options = {}) {
  const maxRows = options.maxRows ?? 30
  const jsonMaxChars = options.jsonMaxChars ?? 200000
  if (text.length > jsonMaxChars) return text
  const rows = tableRows(text)
  if (rows !== null) {
    const sampled = sampleRows(rows, { maxRows })
    if (sampled !== null && sampled.length < text.length) return sampled
  }
  const jsonLines = tabulateJsonLines(text, { maxRows })
  if (jsonLines !== null && jsonLines.length < text.length) return jsonLines
  const minified = minifyJson(text)
  if (minified !== null && minified.length < text.length) return minified
  const trimmed = text.trim()
  if (/^\[/.test(trimmed)) {
    try {
      const table = tabulateRecords(JSON.parse(trimmed), { maxRows })
      if (table !== null && table.length < text.length) return table
    } catch {
      /* not JSON: fall through */
    }
  }
  return text
}

/** Count the lines in a slice of text. */
function countLines(text) {
  if (text === '') return 0
  let count = 1
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) count += 1
  return count
}

/**
 * Cut `text` to `length` characters, preferring a line boundary.
 * @param {string} text
 * @param {number} length
 * @param {'head' | 'tail'} side
 * @returns {string}
 */
export function clipToLines(text, length, side) {
  if (length <= 0) return ''
  if (text.length <= length) return text
  if (side === 'head') {
    const slice = text.slice(0, length)
    const boundary = slice.lastIndexOf('\n')
    return boundary > length * 0.5 ? slice.slice(0, boundary) : slice
  }
  const slice = text.slice(text.length - length)
  const boundary = slice.indexOf('\n')
  return boundary >= 0 && boundary < length * 0.5 ? slice.slice(boundary + 1) : slice
}

/**
 * Keep the head and tail of a text, replacing the middle with a count.
 * @param {string} text
 * @param {number} budgetChars
 * @param {{ headRatio?: number }} [options]
 * @returns {string}
 */
export function headTail(text, budgetChars, options = {}) {
  if (budgetChars <= 0 || text.length <= budgetChars) return text
  const headRatio = options.headRatio ?? 0.65
  const head = clipToLines(text, Math.floor(budgetChars * headRatio), 'head')
  const tail = clipToLines(text, budgetChars - head.length, 'tail')
  const middle = text.slice(head.length, text.length - tail.length)
  return `${head}\n… [${countLines(middle)} lines / ${middle.length} chars omitted] …\n${tail}`
}

/**
 * Full squeeze pipeline for one tool result.
 *
 * `lossy` is true when the budget step dropped content, which is why the caller
 * spills the original to disk before using the result.
 * @param {string} input
 * @param {{
 *   denoise?: boolean,
 *   reshape?: boolean,
 *   budgetChars?: number,
 *   maxRows?: number,
 *   jsonMaxChars?: number,
 * }} [options]
 * @returns {{ text: string, steps: string[], before: number, after: number, lossy: boolean }}
 */
export function squeezeText(input, options = {}) {
  const before = input.length
  let text = input
  const steps = []

  if (options.denoise !== false) {
    const next = denoise(text)
    if (next.length < text.length) {
      text = next
      steps.push('denoise')
    }
  }

  if (options.reshape !== false) {
    const next = reshape(text, { maxRows: options.maxRows, jsonMaxChars: options.jsonMaxChars })
    if (next.length < text.length) {
      text = next
      steps.push('reshape')
    }
  }

  let lossy = false
  const budgetChars = options.budgetChars ?? 0
  if (budgetChars > 0 && text.length > budgetChars) {
    const next = headTail(text, budgetChars)
    if (next.length < text.length) {
      text = next
      steps.push('budget')
      lossy = true
    }
  }

  return { text, steps, before, after: text.length, lossy }
}
