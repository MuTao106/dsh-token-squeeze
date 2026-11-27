import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collapseBlankLines,
  collapseRepeatedLines,
  denoise,
  estimateTokens,
  headTail,
  minifyJson,
  reshape,
  sampleRows,
  squeezeText,
  stripAnsi,
  tableRows,
  tabulateJsonLines,
  tabulateRecords,
} from '../lib/compress.js'

test('stripAnsi removes CSI, OSC and line endings', () => {
  const input = '\u001B[31merror\u001B[0m: bad\r\nprogress \u001B]0;title\u0007done\r'
  assert.equal(stripAnsi(input), 'error: bad\nprogress done\n')
})

test('collapseBlankLines keeps one blank line and trims trailing spaces', () => {
  assert.equal(collapseBlankLines('a   \n\n\n\nb\n\nc\n'), 'a\n\nb\n\nc\n')
})

test('collapseRepeatedLines keeps one copy plus the count', () => {
  const repeated = Array.from({ length: 200 }, () => 'warning: retrying request').join('\n')
  const collapsed = collapseRepeatedLines(repeated)
  assert.equal(collapsed.split('\n').length, 2)
  assert.match(collapsed, /repeated 199 more times/)
})

test('collapseRepeatedLines leaves short runs alone', () => {
  const text = 'a\nb\nb\nc'
  assert.equal(collapseRepeatedLines(text), text)
})

test('denoise applies all three lossless rules', () => {
  const input = '\u001B[2Jhead\n\n\n\nline one\nline one\nline one\nline one\n'
  const out = denoise(input)
  assert.equal(out, 'head\n\nline one\n[… previous line repeated 3 more times]\n')
})

test('estimateTokens uses four characters per token, one per CJK character', () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('12345678'), 2)
  assert.equal(estimateTokens('建模思路'), 4)
  assert.equal(estimateTokens('建模 ok'), 3)
})

test('tableRows parses aligned columns and rejects ragged input', () => {
  const table = ['NAME   SIZE', 'a      1', 'b      2', 'c      3', 'd      4', 'e      5', 'f      6', 'g      7'].join('\n')
  const rows = tableRows(table)
  assert.equal(rows.length, 8)
  assert.deepEqual(rows[1], ['a', '1'])
  assert.equal(tableRows('a  b\nc\nd  e'), null)
})

test('sampleRows keeps header, head, tail and reports the omission', () => {
  const rows = [['x', 'y'], ...Array.from({ length: 100 }, (_, i) => [`r${i}`, String(i)])]
  const rendered = sampleRows(rows, { head: 10, tail: 5, maxRows: 20 })
  assert.match(rendered, /^x \| y/)
  assert.match(rendered, /r0 \| 0/)
  assert.match(rendered, /r99 \| 99/)
  assert.match(rendered, /rows omitted/)
  assert.ok(rendered.split('\n').length <= 24)
})

test('sampleRows declines when there is nothing to gain', () => {
  const rows = [['x', 'y'], ['1', '2']]
  assert.equal(sampleRows(rows, { maxRows: 30 }), null)
})

test('tabulateRecords renders uniform objects', () => {
  const records = Array.from({ length: 12 }, (_, i) => ({ id: i, name: `item ${i}`, ok: true }))
  const table = tabulateRecords(records, { maxRows: 12 })
  assert.match(table, /^# 12 records × 3 fields/)
  assert.match(table, /id \| name \| ok/)
  assert.match(table, /11 \| item 11 \| true/)
})

test('tabulateRecords rejects ragged records and primitives', () => {
  assert.equal(tabulateRecords([{ a: 1, b: 2 }, { a: 3 }]), null)
  assert.equal(tabulateRecords([1, 2, 3, 4, 5, 6, 7, 8, 9]), null)
})

test('tabulateJsonLines parses JSONL and reports the source', () => {
  const jsonl = Array.from({ length: 10 }, (_, i) => JSON.stringify({ i, name: `n${i}` })).join('\n')
  const table = tabulateJsonLines(jsonl)
  assert.match(table, /^# 10 records × 2 fields/)
  assert.match(table, /# source: JSONL, 10 lines/)
})

test('minifyJson only wins for whitespace-heavy documents', () => {
  const pretty = JSON.stringify({ a: [1, 2, 3] }, null, 2)
  assert.equal(minifyJson(pretty), '{"a":[1,2,3]}')
  assert.equal(minifyJson('{"a":1}'), null)
  assert.equal(minifyJson('not json'), null)
})

test('reshape prefers tables over minification and never grows text', () => {
  const rows = [['id', 'value'], ...Array.from({ length: 40 }, (_, i) => [String(i), `v${i}`])]
  const wide = rows.map((cells) => cells.map((cell) => cell.padEnd(12)).join('')).join('\n')
  const out = reshape(wide)
  assert.ok(out.length < wide.length)
  assert.match(out, /rows omitted/)
})

test('headTail keeps both ends and counts the middle', () => {
  const text = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n')
  const out = headTail(text, 1000)
  assert.ok(out.length <= 1100)
  assert.match(out, /^line 0/)
  assert.match(out, /line 999$/)
  assert.match(out, /chars omitted/)
})

test('headTail is a no-op under budget', () => {
  assert.equal(headTail('short', 100), 'short')
})

test('squeezeText reports the steps it applied and whether it lost content', () => {
  const noisy = [`\u001B[32m${'x'.repeat(40)}\u001B[0m`, ...Array.from({ length: 400 }, (_, i) => `row ${i}`)].join('\n')
  const result = squeezeText(noisy, { budgetChars: 2000 })
  assert.equal(result.before, noisy.length)
  assert.ok(result.after < result.before)
  assert.equal(result.lossy, true)
  assert.deepEqual(result.steps, ['denoise', 'budget'])
})

test('squeezeText does not claim a lossy step for pure noise removal', () => {
  const noisy = `${Array.from({ length: 50 }, () => 'same line of output').join('\n')}\n`
  const result = squeezeText(noisy, { budgetChars: 0 })
  assert.equal(result.lossy, false)
  assert.deepEqual(result.steps, ['denoise'])
})

test('squeezeText is idempotent', () => {
  const input = `${Array.from({ length: 60 }, (_, i) => `  ${i}   value${i}`).join('\n')}`
  const once = squeezeText(input, { budgetChars: 500 }).text
  const twice = squeezeText(once, { budgetChars: 500 }).text
  assert.equal(twice, once)
})
