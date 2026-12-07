import { Hono } from 'hono'
import { and, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, badRequest, now } from '../utils/response.js'
import { buildEpisodeBill, shotHasCompletedMedia } from '../services/work-ledger.js'
import { logTaskError } from '../utils/task-logger.js'

const app = new Hono()

// GET /dramas/:dramaId/episodes/:episodeId/work-bill — episode work bill (issue #26):
// per-shot work items with every generation attempt (retryOf chains included, discarded
// versions kept), copywriting LLM token ledger, and real-money supplier fees.
// Status polling never appears here: one sys_task row = one submission.
app.get('/dramas/:dramaId/episodes/:episodeId/work-bill', async (c) => {
  const dramaId = Number(c.req.param('dramaId'))
  const episodeId = Number(c.req.param('episodeId'))
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId))
  if (!ep || ep.dramaId !== dramaId) return badRequest(c, 'Episode not found in this drama')
  try {
    const bill = await buildEpisodeBill(dramaId, episodeId)
    return success(c, toSnake(bill))
  } catch (err: any) {
    logTaskError('WorkBill', 'episode-bill', { episodeId, error: err?.message })
    return badRequest(c, err?.message || 'failed to build work bill')
  }
})

// POST /work-items/:id/accept — editor acceptance of a shot work item (issue #26:
// generation completion is not adoption; acceptance = technical media check + editor
// selection record). Rejection keeps the item in the ledger with its consumption.
async function setWorkItemStatus(c: any, status: 'accepted' | 'rejected') {
  const id = Number(c.req.param('id'))
  const [item] = await db.select().from(schema.workItems).where(eq(schema.workItems.id, id))
  if (!item) return badRequest(c, 'Work item not found')
  let note: string | undefined
  try {
    const body = await c.req.json()
    note = typeof body?.note === 'string' ? body.note.slice(0, 500) : undefined
  } catch { /* no body */ }
  if (status === 'accepted' && item.kind === 'shot' && item.shotId) {
    // technical media check: the shot must have at least one completed media file
    const hasMedia = await shotHasCompletedMedia(item.shotId)
    if (!hasMedia) return badRequest(c, 'Shot has no completed media file; cannot accept')
  }
  const ts = now()
  await db.update(schema.workItems)
    .set({ status, note: note ?? item.note, acceptedAt: status === 'accepted' ? ts : item.acceptedAt, updatedAt: ts })
    .where(and(eq(schema.workItems.id, id)))
  return success(c, { id, status, accepted_at: status === 'accepted' ? ts : item.acceptedAt })
}

app.post('/work-items/:id/accept', (c) => setWorkItemStatus(c, 'accepted'))
app.post('/work-items/:id/reject', (c) => setWorkItemStatus(c, 'rejected'))

// GET /work-items/:id — single item with its attempts (shot detail view of the bill)
app.get('/work-items/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [item] = await db.select().from(schema.workItems).where(eq(schema.workItems.id, id))
  if (!item) return badRequest(c, 'Work item not found')
  const attempts = item.kind === 'shot' && item.shotId
    ? await db.select().from(schema.sysTask).where(eq(schema.sysTask.storyboardId, item.shotId))
    : []
  return success(c, toSnake({ ...item, attempts }))
})

/** camelCase → snake_case for the API surface (repo convention) */
function toSnake(obj: any): any {
  if (Array.isArray(obj)) return obj.map(toSnake)
  if (obj && typeof obj === 'object' && !(obj instanceof Date)) {
    const out: any = {}
    for (const [k, v] of Object.entries(obj)) {
      const key = k.replace(/[A-Z]/g, ch => `_${ch.toLowerCase()}`)
      out[key] = toSnake(v)
    }
    return out
  }
  return obj
}

export default app
