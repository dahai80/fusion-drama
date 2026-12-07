<template>
  <div class="bill-page">
    <header class="bill-topbar">
      <button class="btn" @click="navigateTo(`/drama/${dramaId}/episode/${episodeNumber}`)">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>
        </svg>
        {{ t('episode.bill.back') }}
      </button>
    </header>

    <div v-if="loading" class="bill-state">
      <Loader2 :size="24" class="animate-spin" style="color:var(--accent)" />
      <div class="bill-state-text">{{ t('common.loading') }}</div>
    </div>

    <div v-else-if="loadError" class="bill-state">
      <div class="bill-state-text is-error">{{ loadError }}</div>
      <button class="btn btn-primary" @click="loadBill">{{ t('episode.bill.retry') }}</button>
    </div>

    <template v-else-if="bill">
      <!-- ===== HEADER（prototype: badge + title + source line） ===== -->
      <section class="card bill-card bill-head">
        <div class="bill-kicker">
          <ReceiptText :size="15" />
          <span>{{ t('episode.bill.badge') }} · DR-{{ bill.drama_id }} / EP-{{ bill.episode_id }}</span>
        </div>
        <h1 class="bill-title">{{ headerTitle }}</h1>
        <p class="bill-source">{{ t('episode.bill.source') }}</p>
      </section>

      <!-- ===== THREE STAT CARDS ===== -->
      <section class="bill-stats">
        <div class="card bill-stat">
          <p class="bill-stat-label">{{ t('episode.bill.statConsumption') }}</p>
          <p class="bill-stat-value mono">{{ tokenPartial ? '≥ ' : '' }}{{ fmtNum(tokenTotal) }}</p>
          <span class="bill-stat-note">
            {{ t('episode.bill.unitTokens') }}
            <template v-if="tokenPartial"> · {{ t('episode.bill.unknownCalls', { n: totals.llm_unknown_calls }) }}</template>
            <template v-else> · {{ t('episode.bill.usageComplete') }}</template>
          </span>
        </div>
        <div class="card bill-stat">
          <p class="bill-stat-label"><ClipboardCheck :size="13" /> {{ t('episode.bill.statOutcome') }}</p>
          <p class="bill-stat-value bill-stat-outcome">
            {{ t('episode.bill.outcomeSummary', { accepted: acceptedCount, rejected: rejectedCount, open: openCount }) }}
          </p>
          <span class="bill-stat-note">{{ t('episode.bill.outcomeUnit') }}</span>
        </div>
        <div class="card bill-stat">
          <p class="bill-stat-label"><Timer :size="13" /> {{ t('episode.bill.statDuration') }}</p>
          <p class="bill-stat-value">{{ wallClockText }}</p>
          <span class="bill-stat-note">{{ t('episode.bill.wallClockNote') }}</span>
        </div>
      </section>

      <!-- ===== REAL MONEY + PHYSICAL LEDGER（fees never fold into tokens, never shown as fake zero） ===== -->
      <section class="card bill-card bill-ledger">
        <div class="bill-ledger-row is-money">
          <span class="bill-ledger-label">{{ t('episode.bill.realMoneyLabel') }}</span>
          <strong class="bill-ledger-fee mono">{{ feeText }}</strong>
        </div>
        <div class="bill-ledger-row">
          <span class="bill-ledger-label">{{ t('episode.bill.physicalLedger') }}</span>
          <span class="bill-ledger-value">{{ t('episode.bill.physicalLine', { gens: videoGenCount, seconds: totals.video_seconds, accepted: totals.accepted_video_seconds, images: totals.image_count }) }}</span>
        </div>
        <div class="bill-ledger-row">
          <span class="bill-ledger-label">{{ t('episode.bill.costPerMinuteLabel') }}</span>
          <span class="bill-ledger-value mono">{{ costPerMinuteText }}</span>
        </div>
      </section>

      <!-- ===== PER-SHOT LIST ===== -->
      <section class="card bill-card">
        <div class="bill-shots-head">
          <h3 class="bill-shots-title"><Layers3 :size="16" /> {{ t('episode.bill.shotListTitle') }}</h3>
          <label class="bill-range">
            <span>{{ t('episode.bill.viewRange') }}</span>
            <select v-model="range" class="input" aria-label="view range">
              <option value="all">{{ t('episode.bill.rangeAll') }}</option>
              <option value="success">{{ t('episode.bill.rangeSuccess') }}</option>
              <option value="discarded">{{ t('episode.bill.rangeDiscarded') }}</option>
            </select>
          </label>
        </div>

        <div v-if="!visibleShots.length" class="bill-empty-shots">{{ t('episode.bill.noShots') }}</div>

        <div v-for="shot in visibleShots" :key="shot.work_item_id" class="bill-shot">
          <div class="bill-shot-main">
            <div class="bill-shot-id">
              <p class="bill-shot-meta">
                {{ t('episode.bill.shotLabel', { n: shot.storyboard_number ?? shot.shot_id }) }}
                <span class="bill-shot-status" :class="'is-' + shot.status">{{ statusText(shot.status) }}</span>
              </p>
              <strong class="bill-shot-title">{{ shot.title || t('episode.bill.shotLabel', { n: shot.storyboard_number ?? shot.shot_id }) }}</strong>
            </div>
            <div class="bill-shot-nums">
              <span class="mono">{{ t('episode.bill.imageCountUnit', { n: shot.image_count }) }} · {{ t('episode.bill.videoSecondsUnit', { s: shot.video_seconds }) }}</span>
              <span class="bill-shot-fee mono">{{ shotFeeText(shot) }}</span>
              <button class="btn btn-sm" :aria-expanded="expanded === shot.work_item_id" @click="toggleExpand(shot.work_item_id)">
                {{ expanded === shot.work_item_id ? t('episode.bill.collapse') : t('episode.bill.attemptsToggle') }}
              </button>
            </div>
          </div>

          <div class="bill-shot-accept">
            <input
              v-model="noteDrafts[shot.work_item_id]"
              class="input bill-note-input"
              :placeholder="t('episode.bill.notePlaceholder')"
            />
            <button class="btn btn-sm bill-accept-btn" :disabled="actionBusy === shot.work_item_id" @click="setWorkItemStatus(shot, 'accept')">
              <Loader2 v-if="actionBusy === shot.work_item_id" :size="11" class="animate-spin" />
              {{ t('episode.bill.acceptBtn') }}
            </button>
            <button class="btn btn-sm" :disabled="actionBusy === shot.work_item_id" @click="setWorkItemStatus(shot, 'reject')">
              {{ t('episode.bill.rejectBtn') }}
            </button>
          </div>
          <p v-if="shot.accepted_at" class="bill-shot-accepted-at">
            {{ t('episode.bill.acceptedAtLine', { time: fmtTime(shot.accepted_at) }) }}
          </p>
          <p v-if="shot.note" class="bill-shot-note">{{ shot.note }}</p>

          <div v-if="expanded === shot.work_item_id" class="bill-attempts">
            <div v-if="!visibleAttempts(shot).length" class="bill-attempt-empty">{{ t('episode.bill.noAttemptsInRange') }}</div>
            <div v-for="att in visibleAttempts(shot)" :key="att.task_id" class="bill-attempt">
              <div class="bill-attempt-head">
                <span class="bill-attempt-type">{{ typeText(att.type) }} · {{ statusText(att.status) }}</span>
                <span class="bill-attempt-sec mono">{{ att.video_seconds != null ? t('episode.bill.videoSecondsUnit', { s: att.video_seconds }) : '' }}</span>
              </div>
              <div class="bill-attempt-lines">
                <span class="mono">{{ t('episode.bill.taskIdLine', { id: att.task_id }) }}</span>
                <span v-if="att.provider_task_id" class="mono">{{ t('episode.bill.providerTaskLine', { id: att.provider_task_id }) }}</span>
                <span v-if="att.retry_of">{{ t('episode.bill.retryOf', { n: att.retry_of }) }}</span>
                <span v-if="att.model">{{ att.provider || '' }}{{ att.provider && att.model ? ' / ' : '' }}{{ att.model }}</span>
                <span>{{ att.fee_amount != null ? t('episode.bill.attemptFee', { amount: fmtFee(att.fee_amount), currency: att.fee_currency || 'CNY' }) : t('episode.bill.attemptFeeUnknown') }}</span>
              </div>
            </div>
          </div>
        </div>

        <p class="bill-subtotal">
          {{ t('episode.bill.rangeSubtotal', { n: subtotal.count, seconds: subtotal.seconds }) }}<template v-if="subtotal.feePartial">{{ t('episode.bill.rangeSubtotalFee', { amount: fmtFee(subtotal.fee), currency: subtotal.currency }) }}</template><template v-else-if="subtotal.fee > 0"> · {{ t('episode.bill.feeExact', { amount: fmtFee(subtotal.fee), currency: subtotal.currency }) }}</template>
        </p>
      </section>

      <!-- ===== FOOTER: acceptance evidence + metering notes ===== -->
      <section class="card bill-card bill-footer">
        <h3 class="bill-footer-title">{{ t('episode.bill.footerTitle') }}</h3>
        <p v-if="notedShots.length" class="bill-footer-evidence">
          <span v-for="s in notedShots" :key="s.work_item_id" class="bill-footer-note">
            {{ t('episode.bill.shotNoteLine', { n: s.storyboard_number ?? s.shot_id, note: s.note }) }}
          </span>
        </p>
        <p v-else class="bill-footer-evidence dim">{{ t('episode.bill.footerEvidenceEmpty') }}</p>
        <p class="bill-footer-note-line">{{ t('episode.bill.footerFeeNote') }}</p>
        <p class="bill-footer-note-line">{{ t('episode.bill.footerPollingNote') }}</p>
      </section>
    </template>
  </div>
</template>

<script setup>
import { toast } from 'vue-sonner'
import { useI18n } from 'vue-i18n'
import { Loader2, ReceiptText, Layers3, Timer, ClipboardCheck } from 'lucide-vue-next'
import { api, dramaAPI } from '~/composables/useApi'

definePageMeta({ layout: 'studio' })

const { t } = useI18n()
const route = useRoute()
const dramaId = Number(route.params.id)
const episodeNumber = Number(route.params.episodeNumber)

const bill = ref(null)
const drama = ref(null)
const episode = ref(null)
const loading = ref(true)
const loadError = ref('')
const range = ref('all')
const expanded = ref(null)
const noteDrafts = reactive({})
const actionBusy = ref(null)

async function loadBill() {
  loading.value = true
  loadError.value = ''
  try {
    const d = await dramaAPI.get(dramaId)
    drama.value = d
    const ep = (d?.episodes || []).find(e => (e.episode_number || e.episodeNumber) === episodeNumber)
    if (!ep) throw new Error(t('episode.bill.loadFailed'))
    episode.value = ep
    bill.value = await api.get(`/work-bill/dramas/${dramaId}/episodes/${ep.id}/work-bill`)
  } catch (e) {
    loadError.value = e?.message || t('episode.bill.loadFailed')
  } finally {
    loading.value = false
  }
}
onMounted(loadBill)

const headerTitle = computed(() => {
  const epLabel = t('episode.topbar.episodeN', { n: episodeNumber })
  return drama.value?.title ? `${drama.value.title} · ${epLabel}` : epLabel
})
const totals = computed(() => bill.value?.totals || {})
const tokenTotal = computed(() => Number(totals.value.llm_prompt_tokens || 0) + Number(totals.value.llm_completion_tokens || 0))
const tokenPartial = computed(() => Number(totals.value.llm_unknown_calls || 0) > 0)

const shots = computed(() => bill.value?.shots || [])
const acceptedCount = computed(() => shots.value.filter(s => s.status === 'accepted').length)
const rejectedCount = computed(() => shots.value.filter(s => s.status === 'rejected').length)
const openCount = computed(() => shots.value.filter(s => s.status !== 'accepted' && s.status !== 'rejected').length)

// wall clock: earliest submission to latest acceptance (per-attempt sums are not wall time)
const wallClockText = computed(() => {
  const created = shots.value.flatMap(s => s.attempts.map(a => a.created_at)).filter(Boolean).sort()
  const accepted = shots.value.map(s => s.accepted_at).filter(Boolean).sort()
  if (!created.length || !accepted.length) return t('episode.bill.durationNA')
  const sec = Math.max(0, Math.round((new Date(accepted[accepted.length - 1]) - new Date(created[0])) / 1000))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return h > 0
    ? t('episode.bill.durationHm', { h, m })
    : t('episode.bill.durationMs', { m, s })
})

// real-money line: partial fees show a floor (≥), fully unpriced shows "not provided" — never a zero
const feeText = computed(() => {
  const fee = Number(totals.value.fee_amount || 0)
  const currency = totals.value.fee_currency || 'CNY'
  if (fee > 0 && !totals.value.fee_complete) return t('episode.bill.feePartial', { amount: fmtFee(fee), currency })
  if (fee > 0) return t('episode.bill.feeExact', { amount: fmtFee(fee), currency })
  return t('episode.bill.feeNone')
})

const videoGenCount = computed(() => shots.value.reduce((n, s) => n + s.attempts.filter(a => a.type === 'video').length, 0))

const costPerMinuteText = computed(() => {
  const cpm = bill.value?.cost_per_accepted_minute
  if (!cpm) return t('episode.bill.costPerMinuteNA')
  return t('episode.bill.costPerMinuteValue', { amount: fmtFee(Number(cpm.amount)), currency: cpm.currency || 'CNY' })
})

// view range: all attempts / completed only / discarded (failed + cancelled kept in the ledger)
function visibleAttempts(shot) {
  if (range.value === 'success') return shot.attempts.filter(a => a.status === 'completed')
  if (range.value === 'discarded') return shot.attempts.filter(a => a.status === 'failed' || a.status === 'cancelled')
  return shot.attempts
}
const visibleShots = computed(() => {
  if (range.value === 'all') return shots.value
  return shots.value.filter(s => visibleAttempts(s).length > 0)
})

const subtotal = computed(() => {
  const all = visibleShots.value.flatMap(s => visibleAttempts(s))
  const fees = all.filter(a => a.fee_amount != null)
  const currency = fees[0]?.fee_currency || totals.value.fee_currency || 'CNY'
  return {
    count: all.length,
    seconds: all.reduce((n, a) => n + (a.video_seconds ?? 0), 0),
    fee: fees.reduce((n, a) => n + a.fee_amount, 0),
    feePartial: fees.length < all.length,
    currency,
  }
})

const notedShots = computed(() => shots.value.filter(s => s.note))

function toggleExpand(id) {
  expanded.value = expanded.value === id ? null : id
}

function statusText(status) {
  const map = {
    open: 'episode.bill.statusOpen',
    accepted: 'episode.bill.statusAccepted',
    rejected: 'episode.bill.statusRejected',
    completed: 'episode.bill.statusCompleted',
    failed: 'episode.bill.statusFailed',
    cancelled: 'episode.bill.statusCancelled',
    processing: 'episode.bill.statusProcessing',
  }
  return t(map[status] || 'episode.bill.statusProcessing')
}

function typeText(type) {
  const map = { image: 'episode.bill.attemptTypeImage', video: 'episode.bill.attemptTypeVideo', extract: 'episode.bill.attemptTypeExtract' }
  return t(map[type] || type)
}

function shotFeeText(shot) {
  if (shot.fee_amount > 0) {
    const base = t('episode.bill.feeExact', { amount: fmtFee(Number(shot.fee_amount)), currency: shot.fee_currency || 'CNY' })
    return shot.fee_complete ? base : `≥ ${base}`
  }
  return t('episode.bill.feeNone')
}

async function setWorkItemStatus(shot, action) {
  actionBusy.value = shot.work_item_id
  try {
    const note = (noteDrafts[shot.work_item_id] || '').trim()
    await api.post(`/work-bill/work-items/${shot.work_item_id}/${action}`, { note: note || undefined })
    toast.success(t(action === 'accept' ? 'episode.bill.actionAccepted' : 'episode.bill.actionRejected'))
    await loadBill()
  } catch (e) {
    // 400 carries the backend reason (e.g. media check failed) — surface it verbatim
    toast.error(e?.message || t('episode.bill.actionFailed'))
  } finally {
    actionBusy.value = null
  }
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US')
}

function fmtFee(n) {
  return Number(n.toFixed(4)).toLocaleString('en-US', { maximumFractionDigits: 4 })
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}
</script>

<style scoped>
.bill-page {
  max-width: 880px;
  margin: 0 auto;
  padding: 20px 16px 48px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-height: 100vh;
  background: var(--bg-base);
  color: var(--text-0);
}
.bill-topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.bill-state {
  display: flex; flex-direction: column; align-items: center; gap: 12px;
  padding: 64px 0; color: var(--text-2);
}
.bill-state-text { font-size: 13px; }
.bill-state-text.is-error { color: var(--text-1); }

.bill-card { padding: 20px; }
.bill-head { border-top: 2px solid var(--accent); }
.bill-kicker {
  display: flex; align-items: center; gap: 6px;
  font-size: 12px; color: var(--accent-text);
}
.bill-title { margin-top: 8px; font-size: 22px; font-weight: 650; }
.bill-source { margin-top: 8px; font-size: 13px; color: var(--text-2); }

.bill-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.bill-stat { padding: 16px; display: flex; flex-direction: column; gap: 6px; }
.bill-stat-label {
  display: flex; align-items: center; gap: 5px;
  font-size: 12px; color: var(--text-2);
}
.bill-stat-value { font-size: 24px; font-weight: 650; font-variant-numeric: tabular-nums; }
.bill-stat-outcome { font-size: 15px; line-height: 1.5; }
.bill-stat-note { font-size: 12px; color: var(--text-3); }

.bill-ledger { display: flex; flex-direction: column; gap: 10px; }
.bill-ledger-row {
  display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px;
  font-size: 13px;
}
.bill-ledger-row.is-money {
  padding-bottom: 10px; margin-bottom: 2px;
  border-bottom: 1px dashed var(--border);
}
.bill-ledger-label { color: var(--text-2); min-width: 140px; }
.bill-ledger-fee { color: var(--accent-text); font-size: 17px; font-weight: 650; }
.bill-ledger-value { color: var(--text-1); }

.bill-shots-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  flex-wrap: wrap; margin-bottom: 14px;
}
.bill-shots-title { display: flex; align-items: center; gap: 7px; font-size: 15px; font-weight: 650; }
.bill-range { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-2); }
.bill-range .input { padding: 5px 10px; font-size: 13px; }

.bill-empty-shots { padding: 28px 0; text-align: center; font-size: 13px; color: var(--text-3); }

.bill-shot {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 14px;
  display: flex; flex-direction: column; gap: 8px;
}
.bill-shot + .bill-shot { margin-top: 10px; }
.bill-shot-main {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.bill-shot-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-2); }
.bill-shot-status {
  padding: 1px 8px; border-radius: 999px; font-size: 11px;
  background: var(--bg-2); color: var(--text-2);
}
.bill-shot-status.is-accepted { background: var(--accent-bg); color: var(--accent-text); }
.bill-shot-status.is-rejected { background: var(--bg-3); color: var(--text-3); }
.bill-shot-title { font-size: 14px; font-weight: 600; }
.bill-shot-nums { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 13px; color: var(--text-1); }
.bill-shot-fee { color: var(--text-2); }

.bill-shot-accept { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.bill-note-input { flex: 1; min-width: 180px; padding: 5px 10px; font-size: 13px; }
.bill-accept-btn { background: var(--accent-bg); color: var(--accent-text); border-color: var(--accent); }
.bill-shot-accepted-at { font-size: 12px; color: var(--text-3); }
.bill-shot-note { font-size: 12px; color: var(--text-2); }

.bill-attempts {
  border-top: 1px solid var(--border);
  padding-top: 10px;
  display: flex; flex-direction: column; gap: 8px;
}
.bill-attempt-empty { font-size: 12px; color: var(--text-3); }
.bill-attempt {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px 10px;
  font-size: 12px;
  background: var(--surface-soft);
}
.bill-attempt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.bill-attempt-type { font-weight: 600; color: var(--text-1); }
.bill-attempt-sec { color: var(--text-2); }
.bill-attempt-lines {
  margin-top: 4px;
  display: flex; flex-wrap: wrap; gap: 4px 14px;
  color: var(--text-3);
}

.bill-subtotal { margin-top: 14px; text-align: right; font-size: 13px; color: var(--text-1); }

.bill-footer { display: flex; flex-direction: column; gap: 8px; }
.bill-footer-title { font-size: 14px; font-weight: 650; }
.bill-footer-evidence { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--text-1); }
.bill-footer-note-line { font-size: 12px; color: var(--text-3); }

@media (max-width: 720px) {
  .bill-stats { grid-template-columns: 1fr; }
  .bill-ledger-label { min-width: 0; }
}
</style>
