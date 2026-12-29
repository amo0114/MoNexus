import { maskEmailAddress } from '../emailMask.js'
import { Mailer, MailMessage } from './types.js'

// Dev/test fallback. Logs only redacted delivery metadata so local runs make
// the send path visible without exposing recipient emails, tokens, or secrets.
export class ConsoleMailer implements Mailer {
  async send(msg: MailMessage): Promise<void> {
    console.log(
      `\n[mailer] console fallback\n[mailer] to: ${maskEmailAddress(msg.to)}\n[mailer] subject: ${msg.subject}\n[mailer] text_bytes: ${Buffer.byteLength(msg.text, 'utf8')}\n[mailer] html: ${msg.html ? 'yes' : 'no'}\n`
    )
  }
}
