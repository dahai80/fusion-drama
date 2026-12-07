import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const root = new URL('..', import.meta.url)
const read = (path) => readFileSync(new URL(path, root), 'utf8')

test('issue #26: work ledger service exposes item/usage/fee/bill primitives', () => {
  const src = read('src/services/work-ledger.ts')

  assert.match(src, /export async function ensureWorkItem/)
  assert.match(src, /export async function recordLlmUsage/)
  assert.match(src, /export function parseChatUsage/)
  assert.match(src, /export function computeVideoFee/)
  assert.match(src, /export async function buildEpisodeBill/)
  assert.match(src, /export async function shotHasCompletedMedia/)
})

test('issue #26: work item identity — shot item, episode parent, retry chains land on the same item', () => {
  const src = read('src/services/work-ledger.ts')
  const gen = read('src/services/generation.ts')

  // shot work item keyed by storyboard id; episode item is the parent
  assert.match(src, /kind: 'shot'/)
  assert.match(src, /kind: 'episode'/)
  assert.match(src, /parentWorkItemId: parentId/)
  // generation attaches the work item from the storyboard (retryOf chains share the shot identity)
  assert.match(gen, /ensureWorkItem\(\{ kind: 'shot', dramaId: fields\.dramaId \?\? 0, episodeId, shotId: fields\.storyboardId \}\)/)
})

test('issue #26: status polling never creates ledger rows — sys_task insert exists only in createTask', () => {
  const gen = read('src/services/generation.ts')

  const inserts = gen.match(/db\.insert\(schema\.sysTask\)/g) || []
  assert.equal(inserts.length, 1, 'sys_task rows are created exactly once per submission (polling only updates status)')
})

test('issue #26: real money stays in dedicated fee columns, never folded into tokens', () => {
  const ledger = read('src/services/work-ledger.ts')
  const gen = read('src/services/generation.ts')
  const schema = read('src/db/schema.ts')

  assert.match(schema, /feeAmount: real\('fee_amount'\)/)
  assert.match(schema, /feeCurrency: text\('fee_currency'\)/)
  assert.match(schema, /workItemId: integer\('work_item_id'\)/)
  // fee computed from config unit price x video seconds; NULL when unpriced
  assert.match(gen, /computeVideoFee\(config\.settingsRaw, params\.duration as number \| undefined\)/)
  assert.match(ledger, /if \(!Number\.isFinite\(price\) \|\| price <= 0\) return undefined/)
})

test('issue #26: copywriting LLM usage captured at direct call sites, unknown kept unknown', () => {
  const novel = read('src/services/novel.ts')
  const sb = read('src/services/storyboard-breakdown.ts')
  const extraction = read('src/services/extraction.ts')
  const review = read('src/services/image-review.ts')
  const vp = read('src/services/video-prompts.ts')

  assert.match(novel, /source: `novel-\$\{label\}`/)
  assert.match(sb, /source: 'storyboard-breakdown'/)
  assert.match(extraction, /source: 'extraction-props'/)
  assert.match(review, /source: 'image-review'/)
  // agent multi-step path records an unknown-consumption row (NULL tokens, never zero)
  assert.match(vp, /recordLlmUsage\(\{ dramaId, episodeId, shotId: sb\.id, source: 'video-prompt-agent' \}\)/)
  assert.match(read('src/services/work-ledger.ts'), /promptTokens: input\.promptTokens \?\? null/)
})

test('issue #26: migration v9 creates work_items/llm_usage and sys_task fee columns', () => {
  const migrations = read('src/db/migrations.ts')

  assert.match(migrations, /version: 9, name: 'work-ledger'/)
  assert.match(migrations, /CREATE TABLE IF NOT EXISTS work_items/)
  assert.match(migrations, /CREATE TABLE IF NOT EXISTS llm_usage/)
  assert.match(migrations, /ALTER TABLE sys_task ADD COLUMN work_item_id INTEGER/)
  assert.match(migrations, /ALTER TABLE sys_task ADD COLUMN fee_amount REAL/)
  assert.match(migrations, /ALTER TABLE sys_task ADD COLUMN fee_currency TEXT/)
})

test('issue #26: work bill API mounted — episode bill + accept/reject with media check', () => {
  const entry = read('src/index.ts')
  const route = read('src/routes/workBill.ts')

  assert.match(entry, /api\.route\('\/work-bill', workBill\)/)
  assert.match(route, /app\.get\('\/dramas\/:dramaId\/episodes\/:episodeId\/work-bill'/)
  assert.match(route, /app\.post\('\/work-items\/:id\/accept'/)
  assert.match(route, /app\.post\('\/work-items\/:id\/reject'/)
  // acceptance = technical media check + editor selection; generation completion is not adoption
  assert.match(route, /shotHasCompletedMedia/)
  // rejection keeps the item and its consumption in the ledger
  assert.match(route, /status, note: note \?\? item\.note/)
})

test('issue #26: bill aggregates accepted final-cut minutes and never fakes zero cost', () => {
  const ledger = read('src/services/work-ledger.ts')

  assert.match(ledger, /acceptedVideoSeconds/)
  assert.match(ledger, /costPerAcceptedMinute/)
  // cost per accepted minute only when fees are complete and accepted seconds > 0
  assert.match(ledger, /if \(acceptedSeconds > 0 && knownFeeAttempts === allAttempts && allAttempts > 0\)/)
  // unknown usage is disclosed as a count, not merged into a zero total
  assert.match(ledger, /llmUnknownCalls: usageRows\.length - knownUsage\.length/)
})

test('issue #26: gateway task-context headers on submission only, never on polling', () => {
  const gen = read('src/services/generation.ts')

  // fusion-gateway#790 contract: work item / attempt / idempotency headers attribute
  // the generation request to the ledger entry; polling stays unattributed
  assert.match(gen, /'X-Fusion-Work-Item': String\(record\.workItemId\)/)
  assert.match(gen, /'X-Fusion-Attempt-Id': String\(record\.id\)/)
  assert.match(gen, /'X-Fusion-Idempotency-Key': `fusion-drama:sys-task:\$\{record\.id\}`/)
  // headers merged into the submission request only (poll fetch builds its own headers)
  assert.match(gen, /headers: \{ \.\.\.headers, \.\.\.taskContextHeaders \}/)
})

test('issue #26: ledger tables cleaned by drama and episode cascades', () => {
  const cascade = read('src/utils/cascade.ts')

  assert.match(cascade, /rows\.work_items = \(await db\.delete\(schema\.workItems\)\.where\(eq\(schema\.workItems\.dramaId, dramaId\)\)\)/)
  assert.match(cascade, /rows\.llm_usage = \(await db\.delete\(schema\.llmUsage\)\.where\(eq\(schema\.llmUsage\.dramaId, dramaId\)\)\)/)
  assert.match(cascade, /rows\.work_items = \(await db\.delete\(schema\.workItems\)\.where\(eq\(schema\.workItems\.episodeId, episodeId\)\)\)/)
  assert.match(cascade, /rows\.llm_usage = \(await db\.delete\(schema\.llmUsage\)\.where\(eq\(schema\.llmUsage\.episodeId, episodeId\)\)\)/)
})
