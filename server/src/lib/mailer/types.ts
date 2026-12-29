/**
 * Shared wall-clock deadline for SmtpMailer socket teardown. Defined here so
 * background mail workers can statically assert lease > deadline without
 * eagerly loading nodemailer at process boot.
 */
export const SMTP_TOTAL_DEADLINE_MS = 30_000

export interface MailMessage {
  to: string
  subject: string
  text: string
  html?: string
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>
}
