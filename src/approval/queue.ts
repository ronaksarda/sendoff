import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ApplyPack } from "../agent/applyPack.js";
import type { ImproveSignal, LearnedRule } from "../agent/selfImprove.js";
import { MISTAKES, type Mistake, type MistakeKind } from "../selfRepair/mistakes.js";
import type { Contact } from "../types.js";

export interface GenerationMetric {
  id: number;
  generation: number;
  company: string;
  qualityScore: number;
  slopCount: number;
  personalized: boolean;
  metricsCount: number;
  contactVerified: boolean;
  wordCount: number;
  traceId: string;
  createdAt: string;
}

export interface QueuedItem {
  id: number;
  company: string;
  postingUrl: string;
  to: string;
  provenance: Contact["source"];
  verificationNote: string;
  gatePass: boolean;
  gateReasons: string[];
  subject: string;
  body: string;
  applyPack: ApplyPack | null;
  /** The Sentry trace of the run that wrote this draft. Empty when there was none. */
  traceId: string;
  status: "pending" | "approved" | "rejected" | "sent";
  approvalToken: string | null;
  rejectionReason: string | null;
  gmailMessageId: string | null;
  queuedAt: string;
  decidedAt: string | null;
  /** Sendoff stopped while this email was on its way, so nobody knows whether it was sent. */
  sendUnclear: boolean;
  readerPost?: string;
  /** The text of a posting that no job reader has read. A person sees its words too. */
  postText?: string;
}

export interface EnqueueInput {
  company: string;
  postingUrl: string;
  to: string;
  provenance: Contact["source"];
  verificationNote: string;
  gatePass: boolean;
  gateReasons: string[];
  subject: string;
  body: string;
  applyPack?: ApplyPack | null;
  traceId?: string;
  /** The post as the job reader saw it, so that a mistake can become a test. */
  readerPost?: string;
  postText?: string;
}

/**
 * SQLite-backed live approval queue and 90-day company dedupe memory.
 */
export class LiveQueueStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string = path.resolve("data/live/sendoff.db")) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS company_memory (
        company_key TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        last_contacted_at TEXT,
        rejected INTEGER NOT NULL DEFAULT 0,
        rejection_reason TEXT
      );
      CREATE TABLE IF NOT EXISTS approval_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company TEXT NOT NULL,
        posting_url TEXT NOT NULL,
        recipient TEXT NOT NULL,
        provenance TEXT NOT NULL,
        verification_note TEXT NOT NULL,
        gate_pass INTEGER NOT NULL,
        gate_reasons TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        apply_pack_json TEXT,
        trace_id TEXT,
        reader_post TEXT,
        send_unclear TEXT,
        post_text TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        approval_token TEXT,
        rejection_reason TEXT,
        gmail_message_id TEXT,
        queued_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE TABLE IF NOT EXISTS mistakes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        queue_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (queue_id, kind)
      );
      CREATE TABLE IF NOT EXISTS send_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        queue_id INTEGER NOT NULL,
        sent_at TEXT NOT NULL,
        gmail_message_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS do_not_contact (
        target_key TEXT PRIMARY KEY,
        reason TEXT,
        added_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS learned_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        signal TEXT NOT NULL,
        rule_text TEXT NOT NULL,
        source_company TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS generation_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        generation INTEGER NOT NULL,
        company TEXT NOT NULL,
        quality_score INTEGER NOT NULL,
        slop_count INTEGER NOT NULL,
        personalized INTEGER NOT NULL,
        metrics_count INTEGER NOT NULL,
        contact_verified INTEGER NOT NULL,
        word_count INTEGER NOT NULL,
        trace_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    for (const column of ["apply_pack_json", "trace_id", "reader_post", "send_unclear", "post_text"]) {
      try {
        this.db.exec(`ALTER TABLE approval_queue ADD COLUMN ${column} TEXT`);
      } catch {
        // column already exists
      }
    }
  }

  addDoNotContact(target: string, reason = "user_blocked"): void {
    const key = target.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO do_not_contact (target_key, reason, added_at)
         VALUES (?, ?, ?)
         ON CONFLICT(target_key) DO UPDATE SET reason = excluded.reason`,
      )
      .run(key, reason, new Date().toISOString());
  }

  isDoNotContact(email: string): boolean {
    const clean = email.trim().toLowerCase();
    const domain = clean.split("@")[1] ?? "";
    const row = this.db
      .prepare(
        "SELECT target_key FROM do_not_contact WHERE target_key = ? OR target_key = ?",
      )
      .get(clean, domain) as { target_key: string } | undefined;
    return Boolean(row);
  }

  shouldSkipCompany(company: string, cooldownDays = 90): boolean {
    const key = company.trim().toLowerCase();
    const row = this.db
      .prepare(
        "SELECT last_contacted_at, rejected FROM company_memory WHERE company_key = ?",
      )
      .get(key) as
      | { last_contacted_at: string | null; rejected: number }
      | undefined;
    if (!row) return false;
    if (row.rejected === 1) return true;
    if (!row.last_contacted_at) return false;
    const ageMs = Date.now() - Date.parse(row.last_contacted_at);
    return ageMs < cooldownDays * 86_400_000;
  }

  /** A rejected draft does not block the company. Only a posting that is no internship stays away. */
  hasHandledPosting(company: string, postingUrl: string): boolean {
    const row = this.db
      .prepare(
        `SELECT id FROM approval_queue
         WHERE (status != 'rejected' AND (LOWER(company) = LOWER(?2) OR posting_url = ?1))
            OR (rejection_reason = 'not_an_internship' AND posting_url = ?1)
         LIMIT 1`,
      )
      .get(postingUrl.trim(), company.trim()) as { id: number } | undefined;
    return Boolean(row);
  }

  markCompanyContacted(company: string): void {
    const key = company.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO company_memory (company_key, company_name, last_contacted_at, rejected)
         VALUES (?, ?, ?, 0)
         ON CONFLICT(company_key) DO UPDATE SET last_contacted_at = excluded.last_contacted_at`,
      )
      .run(key, company.trim(), new Date().toISOString());
  }

  markCompanyRejected(company: string, reason: string): void {
    const key = company.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO company_memory (company_key, company_name, rejected, rejection_reason)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(company_key) DO UPDATE SET rejected = 1, rejection_reason = excluded.rejection_reason`,
      )
      .run(key, company.trim(), reason);
  }

  enqueueDraft(input: EnqueueInput): number {
    const res = this.db
      .prepare(
        `INSERT INTO approval_queue (
          company, posting_url, recipient, provenance, verification_note,
          gate_pass, gate_reasons, subject, body, apply_pack_json, trace_id, reader_post, post_text, status, queued_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        input.company,
        input.postingUrl,
        input.to,
        input.provenance,
        input.verificationNote,
        input.gatePass ? 1 : 0,
        JSON.stringify(input.gateReasons),
        input.subject,
        input.body,
        input.applyPack ? JSON.stringify(input.applyPack) : null,
        input.traceId ?? null,
        input.readerPost ?? null,
        input.postText ?? null,
        new Date().toISOString(),
      );
    return Number(res.lastInsertRowid);
  }

  listItems(status?: QueuedItem["status"]): QueuedItem[] {
    const sql = status
      ? "SELECT * FROM approval_queue WHERE status = ? ORDER BY id ASC"
      : "SELECT * FROM approval_queue ORDER BY id ASC";
    const rows = (
      status ? this.db.prepare(sql).all(status) : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      company: String(r.company),
      postingUrl: String(r.posting_url),
      to: String(r.recipient),
      provenance: String(r.provenance) as Contact["source"],
      verificationNote: String(r.verification_note),
      gatePass: Number(r.gate_pass) === 1,
      gateReasons: JSON.parse(String(r.gate_reasons)) as string[],
      subject: String(r.subject),
      body: String(r.body),
      applyPack: r.apply_pack_json
        ? (JSON.parse(String(r.apply_pack_json)) as ApplyPack)
        : null,
      traceId: r.trace_id ? String(r.trace_id) : "",
      ...(r.reader_post ? { readerPost: String(r.reader_post) } : {}),
      ...(r.post_text ? { postText: String(r.post_text) } : {}),
      status: String(r.status) as QueuedItem["status"],
      approvalToken: r.approval_token ? String(r.approval_token) : null,
      rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
      gmailMessageId: r.gmail_message_id ? String(r.gmail_message_id) : null,
      queuedAt: String(r.queued_at),
      decidedAt: r.decided_at ? String(r.decided_at) : null,
      sendUnclear: Boolean(r.send_unclear),
    }));
  }

  getItem(id: number): QueuedItem | undefined {
    return this.listItems().find((i) => i.id === id);
  }

  approveItem(
    id: number,
    subject: string,
    body: string,
  ): QueuedItem & { approvalToken: string } {
    const token = crypto.randomBytes(24).toString("hex");
    const decidedAt = new Date().toISOString();
    // One statement checks and claims the item, so two approvals at the same moment cannot both send.
    const claimed = this.db
      .prepare(
        `UPDATE approval_queue
         SET status = 'approved', subject = ?, body = ?, approval_token = ?, decided_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(subject, body, token, decidedAt, id);
    if (Number(claimed.changes) !== 1) throw new Error(`Queue item ${id} is not waiting for approval.`);
    const updated = this.getItem(id);
    if (!updated || !updated.approvalToken) {
      throw new Error(`Queue item ${id} not found.`);
    }
    return { ...updated, approvalToken: updated.approvalToken };
  }

  /**
   * Records what was wrong with a draft or a sent email. Returns false when the person said the same before.
   * A draft leaves the queue. Only "Not for me" blocks the company, and a wrong or dead address is not used again.
   */
  markWrong(id: number, kind: MistakeKind): boolean {
    const item = this.getItem(id);
    if (!item) throw new Error(`Queue item ${id} not found.`);
    const now = new Date().toISOString();
    const added = this.db.prepare("INSERT OR IGNORE INTO mistakes (queue_id, kind, created_at) VALUES (?, ?, ?)").run(id, kind, now);
    if (Number(added.changes) === 0) return false;
    this.db
      .prepare("UPDATE approval_queue SET status = 'rejected', rejection_reason = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(kind, now, id);
    if (kind === "not_for_me") this.markCompanyRejected(item.company, kind);
    if (kind === "wrong_person" || kind === "bounced") this.addDoNotContact(item.to, kind);
    return true;
  }

  /** Every mistake, oldest first, with the post when the job reader had read one. */
  listMistakes(): Array<Mistake & { queueId: number; readerPost: string | null }> {
    const rows = this.db
      .prepare("SELECT m.queue_id, m.kind, m.created_at, q.trace_id, q.reader_post FROM mistakes m JOIN approval_queue q ON q.id = m.queue_id ORDER BY m.id ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      queueId: Number(r.queue_id),
      kind: String(r.kind) as MistakeKind,
      step: MISTAKES[String(r.kind) as MistakeKind].step,
      traceId: r.trace_id ? String(r.trace_id) : "",
      createdAt: String(r.created_at),
      readerPost: r.reader_post ? String(r.reader_post) : null,
    }));
  }

  /** Returns an approved item to the queue when nothing was sent. Keeps the human edits and drops the approval. */
  returnToPending(id: number): void {
    this.db
      .prepare(
        `UPDATE approval_queue SET status = 'pending', approval_token = NULL, decided_at = NULL WHERE id = ? AND status = 'approved'`,
      )
      .run(id);
  }

  /** After a crash: emails that were on their way wait for a person again, with a warning. Nothing is sent again by itself. */
  recoverInterruptedSends(): number {
    return Number(
      this.db.prepare("UPDATE approval_queue SET status = 'pending', approval_token = NULL, decided_at = NULL, send_unclear = '1' WHERE status = 'approved'").run().changes,
    );
  }

  markSent(id: number, gmailMessageId: string): void {
    const item = this.getItem(id);
    if (!item) throw new Error(`Queue item ${id} not found.`);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE approval_queue SET status = 'sent', gmail_message_id = ?, approval_token = NULL WHERE id = ?`,
      )
      .run(gmailMessageId, id);
    this.db
      .prepare(
        `INSERT INTO send_log (queue_id, sent_at, gmail_message_id) VALUES (?, ?, ?)`,
      )
      .run(id, now, gmailMessageId);
    this.markCompanyContacted(item.company);
  }

  /** Approved items whose email is on its way right now. */
  listInFlight(): QueuedItem[] {
    return this.listItems("approved");
  }

  getTodaySendCount(): number {
    const todayPrefix = new Date().toISOString().slice(0, 10) + "%";
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM send_log WHERE sent_at LIKE ?")
      .get(todayPrefix) as { cnt: number };
    return Number(row.cnt);
  }

  addLearnedRule(input: {
    signal: ImproveSignal;
    ruleText: string;
    sourceCompany: string;
  }): number {
    const existing = this.db
      .prepare("SELECT id FROM learned_rules WHERE rule_text = ?")
      .get(input.ruleText) as { id: number } | undefined;
    if (existing) return existing.id;

    const res = this.db
      .prepare(
        `INSERT INTO learned_rules (signal, rule_text, source_company, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        input.signal,
        input.ruleText,
        input.sourceCompany,
        new Date().toISOString(),
      );
    return Number(res.lastInsertRowid);
  }

  recordGenerationMetric(input: Omit<GenerationMetric, "id" | "createdAt">): number {
    const res = this.db
      .prepare(
        `INSERT INTO generation_metrics
         (generation, company, quality_score, slop_count, personalized, metrics_count, contact_verified, word_count, trace_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.generation,
        input.company,
        input.qualityScore,
        input.slopCount,
        input.personalized ? 1 : 0,
        input.metricsCount,
        input.contactVerified ? 1 : 0,
        input.wordCount,
        input.traceId,
        new Date().toISOString(),
      );
    return Number(res.lastInsertRowid);
  }

  /** The newest ones, oldest first, so that a chart reads from left to right. */
  listGenerationMetrics(limit = 20): GenerationMetric[] {
    const rows = this.db
      .prepare(
        `SELECT id, generation, company, quality_score, slop_count, personalized, metrics_count, contact_verified, word_count, trace_id, created_at
         FROM (SELECT * FROM generation_metrics ORDER BY id DESC LIMIT ?) ORDER BY id ASC`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      generation: Number(r.generation),
      company: String(r.company),
      qualityScore: Number(r.quality_score),
      slopCount: Number(r.slop_count),
      personalized: Number(r.personalized) === 1,
      metricsCount: Number(r.metrics_count),
      contactVerified: Number(r.contact_verified) === 1,
      wordCount: Number(r.word_count),
      traceId: String(r.trace_id),
      createdAt: String(r.created_at),
    }));
  }

  listLearnedRules(limit = 10): LearnedRule[] {
    const rows = this.db
      .prepare(
        `SELECT id, signal, rule_text, source_company, created_at
         FROM learned_rules
         -- Older versions wrote rules about roles here. They have no use in the prompt that writes the email.
         WHERE rule_text NOT LIKE 'Avoid roles/drafts like: %' AND rule_text NOT LIKE 'Avoid roles like "%' AND rule_text NOT LIKE 'Prefer roles like "%'
         ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      signal: String(r.signal) as ImproveSignal,
      ruleText: String(r.rule_text),
      sourceCompany: String(r.source_company),
      createdAt: String(r.created_at),
    }));
  }

  deleteLearnedRule(id: number): void {
    this.db.prepare("DELETE FROM learned_rules WHERE id = ?").run(id);
  }

  close(): void {
    this.db.close();
  }
}
