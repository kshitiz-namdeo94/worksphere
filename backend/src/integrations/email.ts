import nodemailer, { type Transporter } from 'nodemailer';
import type { Store } from '../db/types';

/**
 * Email integration (Assessment 08).
 *
 * Two modes — the handbook rule is that a partial/mocked integration must
 * be clearly identified and NEVER presented as completed production
 * integration, and nothing may fake delivery:
 *
 *  (a) REAL provider path — `SmtpEmailProvider`, used ONLY when SMTP is
 *      fully configured (SMTP_HOST + SMTP_USER + SMTP_PASS). It sends via
 *      nodemailer and returns delivered: true with the real messageId.
 *  (b) Honestly-labelled local/dev path — `LogEmailProvider`, the default
 *      when SMTP is not configured. It records the email in the
 *      store-backed outbox and returns delivered: false, mode: 'log'.
 *      The email is RECORDED, NOT SENT. Nothing in this mode claims
 *      delivery.
 *
 * `createEmailProvider(store)` picks (a) when SMTP is configured, else
 * (b). Both providers record every send attempt in the outbox, deduped
 * by idempotencyKey, so a retried job never records (or sends) twice.
 *
 * Env vars: SMTP_HOST, SMTP_PORT (default 587), SMTP_USER, SMTP_PASS,
 * SMTP_FROM (defaults to SMTP_USER).
 */

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  idempotencyKey: string;
}

export interface SendEmailResult {
  /** Provider message id for SMTP; the local outbox record id for log mode. Never a delivery claim on its own. */
  messageId: string;
  /** True ONLY when the SMTP provider accepted the message. Log mode always returns false. */
  delivered: boolean;
  mode: 'smtp' | 'log';
}

export interface EmailProvider {
  send(input: SendEmailInput): Promise<SendEmailResult>;
}

/** SMTP is configured only when host, user AND password are all set. */
export function isSmtpConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
}

export class SmtpEmailProvider implements EmailProvider {
  private transporter: Transporter;
  private from: string;

  constructor(env: NodeJS.ProcessEnv = process.env, private store?: Store) {
    // Short timeouts (5s): a slow mail server must never hang a request or a job.
    this.transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT ?? 587),
      secure: Number(env.SMTP_PORT ?? 587) === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 5000,
    });
    this.from = env.SMTP_FROM ?? env.SMTP_USER ?? '';
  }

  async send(input: SendEmailInput): Promise<SendEmailResult> {
    const info = await this.transporter.sendMail({
      from: this.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      headers: { 'X-WorkSphere-Idempotency-Key': input.idempotencyKey },
    });
    const messageId = typeof info.messageId === 'string' && info.messageId ? info.messageId : `smtp:${input.idempotencyKey}`;
    // Record the send in the outbox (deduped by idempotencyKey) so a
    // retried job can see this email was already sent.
    if (this.store) {
      await this.store.storeEmailOutbox({
        idempotencyKey: input.idempotencyKey, to: input.to, subject: input.subject,
        text: input.text, mode: 'smtp', messageId,
      });
    }
    return { messageId, delivered: true, mode: 'smtp' };
  }
}

export class LogEmailProvider implements EmailProvider {
  constructor(private store: Store) {}

  async send(input: SendEmailInput): Promise<SendEmailResult> {
    // DEV/LOG MODE ONLY: the email is recorded in the outbox, NOT sent.
    // delivered is always false here — this provider must never claim delivery.
    const entry = await this.store.storeEmailOutbox({
      idempotencyKey: input.idempotencyKey, to: input.to, subject: input.subject,
      text: input.text, mode: 'log',
    });
    return { messageId: entry.id, delivered: false, mode: 'log' };
  }
}

/** Pick the real SMTP provider when fully configured, else the honest log provider. */
export function createEmailProvider(store: Store, env: NodeJS.ProcessEnv = process.env): EmailProvider {
  if (isSmtpConfigured(env)) return new SmtpEmailProvider(env, store);
  return new LogEmailProvider(store);
}
