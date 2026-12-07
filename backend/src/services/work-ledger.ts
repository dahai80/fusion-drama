// Issue #26 task-efficiency: work item ledger for the drama factory.
//
// A shot is one work item; the episode is its parent item (rollups live on the parent,
// the parent is never double-counted as a sample). Generation submissions attach to the
// item via sys_task.work_item_id; retryOf chains land on the same item because the shot
// identity (storyboard_id) is stable across retries. Status polling never creates ledger
// rows — one sys_task row = one submission = one consumption event, so 12 polls on one
// generation still count as one generation. Discarded/failed versions stay in the bill.
//
// Real money (supplier/GPU fees) is kept in dedicated columns and never folded into
// tokens; video-model consumption is never estimated in tokens.
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, getInsertId } from '../db/index.js'
import * as schema from '../db/schema.js'
import { now } from '../utils/response.js'

const logLabel = 'WorkLedger'

export interface EnsureWorkItemInput {
    kind: 'shot' | 'episode'
    dramaId: number
    episodeId?: number
    shotId?: number
}

/** Create-if-missing work item; returns the item id. Shot items link their episode parent item. */
export async function ensureWorkItem(input: EnsureWorkItemInput): Promise<number | undefined> {
    try {
        if (input.kind === 'shot') {
            if (!input.shotId) return undefined
            const [existing] = await db.select({ id: schema.workItems.id }).from(schema.workItems)
                .where(and(eq(schema.workItems.kind, 'shot'), eq(schema.workItems.shotId, input.shotId)))
            if (existing) return existing.id
            const parentId = input.episodeId ? await ensureWorkItem({ kind: 'episode', dramaId: input.dramaId, episodeId: input.episodeId }) : undefined
            const ts = now()
            const res = await db.insert(schema.workItems).values({
                kind: 'shot',
                dramaId: input.dramaId,
                episodeId: input.episodeId,
                shotId: input.shotId,
                parentWorkItemId: parentId,
                status: 'open',
                createdAt: ts,
                updatedAt: ts,
            })
            const id = getInsertId(res)
            console.log(`[${logLabel}] work-item created`, { id, kind: 'shot', shotId: input.shotId, parentId })
            return id
        }
        if (!input.episodeId) return undefined
        const [existing] = await db.select({ id: schema.workItems.id }).from(schema.workItems)
            .where(and(eq(schema.workItems.kind, 'episode'), eq(schema.workItems.episodeId, input.episodeId), isNull(schema.workItems.shotId)))
        if (existing) return existing.id
        const ts = now()
        const res = await db.insert(schema.workItems).values({
            kind: 'episode',
            dramaId: input.dramaId,
            episodeId: input.episodeId,
            status: 'open',
            createdAt: ts,
            updatedAt: ts,
        })
        const id = getInsertId(res)
        console.log(`[${logLabel}] work-item created`, { id, kind: 'episode', episodeId: input.episodeId })
        return id
    } catch (err: any) {
        // Ledger failure must never block the business flow (generation proceeds unlinked;
        // the bill discloses what it could not attribute)
        console.error(`[${logLabel}] ensureWorkItem failed`, { input, error: err?.message })
        return undefined
    }
}

export interface LlmUsageInput {
    dramaId?: number
    episodeId?: number
    shotId?: number
    source: string
    model?: string
    /** NULL tokens = the call produced no final usage (agent paths, dropped streams) — kept unknown, never zero */
    promptTokens?: number | null
    completionTokens?: number | null
}

/** Best-effort LLM usage ledger write; never throws into the caller. */
export async function recordLlmUsage(input: LlmUsageInput): Promise<void> {
    try {
        await db.insert(schema.llmUsage).values({
            dramaId: input.dramaId,
            episodeId: input.episodeId,
            shotId: input.shotId,
            source: input.source,
            model: input.model,
            promptTokens: input.promptTokens ?? null,
            completionTokens: input.completionTokens ?? null,
            createdAt: now(),
        })
    } catch (err: any) {
        console.error(`[${logLabel}] recordLlmUsage failed`, { source: input.source, error: err?.message })
    }
}

/** Extract OpenAI-style usage from a chat/completions response body; undefined when absent. */
export function parseChatUsage(result: unknown): { promptTokens?: number; completionTokens?: number } | undefined {
    const usage = (result as any)?.usage
    if (!usage || typeof usage !== 'object') return undefined
    const promptTokens = Number(usage.prompt_tokens)
    const completionTokens = Number(usage.completion_tokens)
    return {
        promptTokens: Number.isFinite(promptTokens) ? promptTokens : undefined,
        completionTokens: Number.isFinite(completionTokens) ? completionTokens : undefined,
    }
}

/**
 * Supplier fee for a video submission: video seconds x unit price from the pinned AI
 * config `settings` JSON (`price_per_video_second` + optional `currency`, default CNY).
 * Local fusion-mlx configs have no price entry — fee stays NULL (unknown, not zero).
 */
export function computeVideoFee(configSettings: string | null | undefined, durationSeconds: number | undefined): { amount: number; currency: string } | undefined {
    if (!configSettings || !durationSeconds || durationSeconds <= 0) return undefined
    try {
        const settings = JSON.parse(configSettings) as { price_per_video_second?: unknown; currency?: unknown }
        const price = Number(settings.price_per_video_second)
        if (!Number.isFinite(price) || price <= 0) return undefined
        const currency = typeof settings.currency === 'string' && settings.currency ? settings.currency : 'CNY'
        // Round to 4 decimals: fee is informational bookkeeping, not billing
        return { amount: Math.round(durationSeconds * price * 10000) / 10000, currency }
    } catch {
        return undefined
    }
}

export interface EpisodeBillAttempt {
    taskId: number
    providerTaskId: string | null
    type: string
    status: string
    retryOf: number | null
    provider: string | null
    model: string | null
    videoSeconds: number | null
    feeAmount: number | null
    feeCurrency: string | null
    createdAt: string
    completedAt: string | null
}

export interface EpisodeBillShot {
    workItemId: number
    shotId: number
    storyboardNumber: number | null
    title: string | null
    status: string
    acceptedAt: string | null
    note: string | null
    imageCount: number
    videoSeconds: number
    feeAmount: number
    feeComplete: boolean
    attempts: EpisodeBillAttempt[]
}

export interface EpisodeBill {
    dramaId: number
    episodeId: number
    episodeWorkItemId: number
    shots: EpisodeBillShot[]
    totals: {
        imageCount: number
        videoSeconds: number
        llmPromptTokens: number
        llmCompletionTokens: number
        llmUnknownCalls: number
        feeAmount: number
        feeComplete: boolean
        feeCurrency: string | null
        acceptedVideoSeconds: number
    }
    /** Real-money cost per accepted final-cut minute; undefined when fees or accepted minutes are unknown — never a fake zero */
    costPerAcceptedMinute: { amount: number; currency: string } | undefined
}

function attemptVideoSeconds(paramsRaw: string | null): number | null {
    if (!paramsRaw) return null
    try {
        const duration = Number(JSON.parse(paramsRaw)?.duration)
        return Number.isFinite(duration) && duration > 0 ? duration : null
    } catch {
        return null
    }
}

/** Acceptance is technical media check + editor selection: require one completed media file on the shot. */
export async function shotHasCompletedMedia(shotId: number): Promise<boolean> {
    const tasks = await db.select({ type: schema.sysTask.type, localPath: schema.sysTask.localPath, resultUrl: schema.sysTask.resultUrl })
        .from(schema.sysTask).where(and(eq(schema.sysTask.storyboardId, shotId), eq(schema.sysTask.status, 'completed')))
    return tasks.some(t => (t.localPath || t.resultUrl) && (t.type === 'video' || t.type === 'image'))
}

/** Episode work bill: per-shot work items with every generation attempt, LLM token ledger and real-money fees. */
export async function buildEpisodeBill(dramaId: number, episodeId: number): Promise<EpisodeBill> {
    const episodeItemId = await ensureWorkItem({ kind: 'episode', dramaId, episodeId })

    // Lazy backfill: tasks created before the ledger existed (or via paths bypassing
    // createTask) get their shot work item on first read, so no consumption is lost
    const unlinked = await db.select({ id: schema.sysTask.id, storyboardId: schema.sysTask.storyboardId })
        .from(schema.sysTask)
        .where(and(
            eq(schema.sysTask.dramaId, dramaId),
            eq(schema.sysTask.episodeId, episodeId),
            isNull(schema.sysTask.workItemId),
        ))
    for (const t of unlinked) {
        if (!t.storyboardId) continue
        const itemId = await ensureWorkItem({ kind: 'shot', dramaId, episodeId, shotId: t.storyboardId })
        if (itemId) {
            await db.update(schema.sysTask).set({ workItemId: itemId }).where(eq(schema.sysTask.id, t.id))
        }
    }

    const items = await db.select().from(schema.workItems)
        .where(and(eq(schema.workItems.dramaId, dramaId), eq(schema.workItems.episodeId, episodeId)))
    const shotItems = items.filter(i => i.kind === 'shot')
    const shotIds = shotItems.map(i => i.shotId!).filter(Boolean)

    const sbs = shotIds.length
        ? await db.select({ id: schema.storyboards.id, storyboardNumber: schema.storyboards.storyboardNumber, title: schema.storyboards.title, duration: schema.storyboards.duration })
            .from(schema.storyboards).where(inArray(schema.storyboards.id, shotIds))
        : []
    const sbById = new Map(sbs.map(s => [s.id, s]))

    const tasks = await db.select().from(schema.sysTask)
        .where(and(eq(schema.sysTask.dramaId, dramaId), eq(schema.sysTask.episodeId, episodeId)))

    const usageRows = await db.select().from(schema.llmUsage)
        .where(and(eq(schema.llmUsage.dramaId, dramaId), eq(schema.llmUsage.episodeId, episodeId)))

    const shots: EpisodeBillShot[] = shotItems.map(item => {
        const shotId = item.shotId!
        const own = tasks.filter(t => t.storyboardId === shotId)
        const attempts: EpisodeBillAttempt[] = own.map(t => ({
            taskId: t.id,
            providerTaskId: t.taskId,
            type: t.type,
            status: t.status ?? 'processing',
            retryOf: t.retryOf,
            provider: t.provider,
            model: t.model,
            videoSeconds: t.type === 'video' ? attemptVideoSeconds(t.params) : null,
            feeAmount: t.feeAmount,
            feeCurrency: t.feeCurrency,
            createdAt: t.createdAt,
            completedAt: t.completedAt,
        }))
        const feeKnown = attempts.filter(a => a.feeAmount != null)
        const sb = sbById.get(shotId)
        return {
            workItemId: item.id,
            shotId,
            storyboardNumber: sb?.storyboardNumber ?? null,
            title: sb?.title ?? null,
            status: item.status ?? 'open',
            acceptedAt: item.acceptedAt,
            note: item.note,
            imageCount: attempts.filter(a => a.type === 'image').length,
            videoSeconds: attempts.reduce((s, a) => s + (a.videoSeconds ?? 0), 0),
            feeAmount: feeKnown.reduce((s, a) => s + (a.feeAmount ?? 0), 0),
            feeComplete: feeKnown.length === attempts.length,
            attempts,
        }
    })
    shots.sort((a, b) => (sbById.get(a.shotId)?.storyboardNumber ?? 0) - (sbById.get(b.shotId)?.storyboardNumber ?? 0))

    const knownUsage = usageRows.filter(u => u.promptTokens != null || u.completionTokens != null)
    const feePairs = shots.flatMap(s => s.attempts.map(a => ({ amount: a.feeAmount, currency: a.feeCurrency })))
        .filter((f): f is { amount: number; currency: string | null } => f.amount != null)
    const feeAmounts = feePairs.map(f => f.amount)
    const feeCurrencies = [...new Set(feePairs.map(f => f.currency ?? 'CNY'))]
    let acceptedSeconds = 0
    for (const s of shots) {
        if (s.status !== 'accepted') continue
        const adopted = s.attempts
            .filter(a => a.type === 'video' && a.status === 'completed')
            .sort((a, b) => (a.completedAt ?? '').localeCompare(b.completedAt ?? ''))
            .at(-1)
        acceptedSeconds += adopted?.videoSeconds ?? 0
    }
    const totalFee = feeAmounts.reduce((s, f) => s + f, 0)
    const allAttempts = shots.reduce((n, s) => n + s.attempts.length, 0)
    const knownFeeAttempts = shots.reduce((n, s) => n + s.attempts.filter(a => a.feeAmount != null).length, 0)

    const bill: EpisodeBill = {
        dramaId,
        episodeId,
        episodeWorkItemId: episodeItemId ?? 0,
        shots,
        totals: {
            imageCount: shots.reduce((n, s) => n + s.imageCount, 0),
            videoSeconds: shots.reduce((s, x) => s + x.videoSeconds, 0),
            llmPromptTokens: knownUsage.reduce((s, u) => s + (u.promptTokens ?? 0), 0),
            llmCompletionTokens: knownUsage.reduce((s, u) => s + (u.completionTokens ?? 0), 0),
            llmUnknownCalls: usageRows.length - knownUsage.length,
            feeAmount: totalFee,
            feeComplete: knownFeeAttempts === allAttempts,
            feeCurrency: feeCurrencies[0] ?? null,
            acceptedVideoSeconds: acceptedSeconds,
        },
        costPerAcceptedMinute: undefined,
    }
    if (acceptedSeconds > 0 && knownFeeAttempts === allAttempts && allAttempts > 0) {
        const minutes = acceptedSeconds / 60
        bill.costPerAcceptedMinute = { amount: Math.round((totalFee / minutes) * 10000) / 10000, currency: bill.totals.feeCurrency ?? 'CNY' }
    }
    return bill
}
