// The delivery log belongs to the local runtime. Payloads stay in their
// existing stores. No message bodies, files or access tokens in this table.
import { createHash, randomUUID } from 'node:crypto'
const hash = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const terminal = ['done', 'failed', 'cancelled']
export function createInbox(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS openlife_inbox(
      id TEXT PRIMARY KEY, bot TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
      created INTEGER NOT NULL, available INTEGER NOT NULL,
      status TEXT NOT NULL, task TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      finished INTEGER, automatic INTEGER NOT NULL, scope TEXT
    );
    CREATE INDEX IF NOT EXISTS inbox_ready ON openlife_inbox(status,available,bot);
    CREATE INDEX IF NOT EXISTS inbox_task ON openlife_inbox(task);
    CREATE INDEX IF NOT EXISTS inbox_ref ON openlife_inbox(bot,kind,ref,status);
  `)
  const add = db.prepare(`INSERT OR IGNORE INTO openlife_inbox
    (id,bot,kind,ref,created,available,status,task,automatic,scope) VALUES(?,?,?,?,?,?,?,?,?,?)`)
  const pending = db.prepare(
    "SELECT * FROM openlife_inbox WHERE status='pending' AND available<=? ORDER BY created,rowid",
  )
  const bind = db.prepare(
    "UPDATE openlife_inbox SET status='queued',task=? WHERE id=? AND status='pending' AND bot=?",
  )
  const next =
    db.prepare(`SELECT c.payload FROM openlife_inbox e JOIN items c ON c.id=e.task AND c.kind='cards'
    WHERE e.status='queued' GROUP BY e.task ORDER BY min(e.automatic),min(e.created),min(e.rowid)`)
  const keyFor = ({ bot, kind, ref, token }) => hash([bot, kind, ref, token])
  const api = {
    // Callers use source versions for sync, stable occurrence times for timers
    // and unique ids for local commits. Duplicate source deliveries are inert.
    post({ bot, kind, ref, token = randomUUID(), now = Date.now(), delay = 0, scope = null }) {
      const id = keyFor({ bot, kind, ref, token })
      const r = add.run(id, bot, kind, ref, now, now + delay, 'pending', null, 1, scope)
      if (!r.changes) return false
      // Keep one pending edit per local object. Never modify a claimed batch.
      if (['entries', 'notes', 'goals', 'progress', 'decision', 'conversation', 'feature'].includes(kind)) {
        db.prepare(
          "DELETE FROM openlife_inbox WHERE status='pending' AND kind=? AND bot=? AND ref=? AND id!=?",
        ).run(kind, bot, ref, id)
      }
      return true
    },
    matches(row, token) {
      return row.id === keyFor({ ...row, token })
    },
    scheduled(job) {
      return !!db
        .prepare('SELECT 1 FROM openlife_inbox WHERE id=?')
        .get(keyFor({ bot: job.bot, kind: 'schedule', ref: job.id, token: job.next }))
    },
    due(now) {
      return pending.all(now)
    },
    batch(task) {
      return db
        .prepare(
          "SELECT * FROM openlife_inbox WHERE task=? AND automatic=1 AND kind!='review' ORDER BY created,rowid",
        )
        .all(task)
    },
    bind(rows, card) {
      for (const e of rows)
        if (!bind.run(card.id, e.id, card.bot).changes) throw Error('事件已领取，请重新检查')
    },
    // Release only inputs still owned by the worker. Revoked rows stay
    // cancelled. A transient model failure is retried at most once.
    release(task, now, retry) {
      db.prepare(
        `UPDATE openlife_inbox SET status='pending',task=NULL,available=?
        WHERE task=? AND automatic=1 AND kind!='review' AND status IN ('queued','running')
        AND (attempts<2 OR ?=0)`,
      ).run(now, task, retry ? 1 : 0)
    },
    finish(task, status, now = Date.now()) {
      if (!terminal.includes(status)) throw Error('事件状态无效')
      db.prepare(
        "UPDATE openlife_inbox SET status=?,finished=? WHERE task=? AND status IN ('queued','running')",
      ).run(status, now, task)
    },
    discard(rows, now = Date.now()) {
      const stop = db.prepare(
        "UPDATE openlife_inbox SET status='cancelled',finished=? WHERE id=? AND status='pending'",
      )
      for (const e of rows) stop.run(now, e.id)
    },
    revoke(bot = null, kind = null) {
      // Preserve existing timer obligations and the review worker that
      // cleans up its own card. Access to fresh external inputs is revoked.
      db.prepare(
        `UPDATE openlife_inbox SET status='cancelled',finished=? WHERE automatic=1
       AND kind NOT IN ('review','follow','goalReview','upcoming') AND status IN ('pending','queued','running')
       AND (? IS NULL OR bot=?) AND (? IS NULL OR kind=?)`,
      ).run(Date.now(), bot, bot, kind, kind)
    },
    // A queued card holds the input, including any later owner supplements.
    // Link and transition it in the same SQLite transaction as the card.
    track(card, old) {
      if (!['queued', 'running'].includes(card.state)) {
        if (old && ['queued', 'running'].includes(old.state))
          api.finish(
            card.id,
            card.state === 'error' ? 'failed' : card.state === 'cancelled' ? 'cancelled' : 'done',
          )
        return
      }
      const kind = card.review ? 'review' : card.trigger || 'owner'
      const scheduled = kind === 'schedule' && card.jobId && card.scheduledAt
      const id = scheduled
        ? keyFor({ bot: card.bot, kind, ref: card.jobId, token: card.scheduledAt })
        : 'task/' + card.id
      const created = card.created || Date.now()
      const inserted = add.run(
        id,
        card.bot,
        kind,
        scheduled ? card.jobId : card.id,
        created,
        created,
        'queued',
        card.id,
        card.review && !card.review.manual ? 1 : 0,
        null,
      )
      if (
        !inserted.changes &&
        scheduled &&
        db.prepare('SELECT task FROM openlife_inbox WHERE id=?').get(id).task !== card.id
      )
        throw Error('该次日程已经入队')
      db.prepare(
        `UPDATE openlife_inbox SET status=?,attempts=attempts+CASE WHEN status='queued' AND ?='running' THEN 1 ELSE 0 END
        WHERE task=? AND status IN ('queued','running')`,
      ).run(card.state, card.state, card.id)
    },
    next() {
      return next
        .all()
        .map((r) => JSON.parse(r.payload))
        .filter((c) => c.state === 'queued')
    },
    prune(now) {
      db.prepare('DELETE FROM openlife_inbox WHERE finished IS NOT NULL AND finished<?').run(
        now - 30 * 86400000,
      )
    },
  }
  return api
}
