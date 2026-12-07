import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeVideoFee, parseChatUsage } from '../src/services/work-ledger'

test('computeVideoFee: video seconds x unit price from config settings', () => {
  const settings = JSON.stringify({ price_per_video_second: 0.2, currency: 'CNY' })
  assert.deepEqual(computeVideoFee(settings, 8), { amount: 1.6, currency: 'CNY' })
  // 4-decimal rounding: informational bookkeeping, not billing
  assert.deepEqual(computeVideoFee(JSON.stringify({ price_per_video_second: 0.13 }), 5), { amount: 0.65, currency: 'CNY' })
  // no currency declared defaults to CNY
  assert.equal(computeVideoFee(JSON.stringify({ price_per_video_second: 1 }), 3)?.currency, 'CNY')
})

test('computeVideoFee: unknown stays unknown — never a fake zero', () => {
  assert.equal(computeVideoFee(null, 8), undefined)
  assert.equal(computeVideoFee(undefined, 8), undefined)
  assert.equal(computeVideoFee('not-json', 8), undefined)
  assert.equal(computeVideoFee('{}', 8), undefined)
  assert.equal(computeVideoFee(JSON.stringify({ price_per_video_second: 0 }), 8), undefined)
  assert.equal(computeVideoFee(JSON.stringify({ price_per_video_second: -1 }), 8), undefined)
  assert.equal(computeVideoFee(JSON.stringify({ price_per_video_second: 0.2 }), 0), undefined)
  assert.equal(computeVideoFee(JSON.stringify({ price_per_video_second: 0.2 }), undefined), undefined)
})

test('parseChatUsage: OpenAI-style usage extraction, absent usage returns undefined', () => {
  assert.deepEqual(parseChatUsage({ usage: { prompt_tokens: 800, completion_tokens: 200 } }), { promptTokens: 800, completionTokens: 200 })
  assert.equal(parseChatUsage({}), undefined)
  assert.equal(parseChatUsage({ usage: null }), undefined)
  const nonNumeric = parseChatUsage({ usage: { prompt_tokens: 'x' } })
  assert.equal(nonNumeric?.promptTokens, undefined)
  assert.equal(nonNumeric?.completionTokens, undefined)
})
