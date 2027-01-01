import type { MailMessage } from '../types.js'
import {
  renderBookingReminder,
  type BookingReminderVars,
} from './kinds/bookingReminder.js'
import {
  renderEmailVerification,
  type EmailVerificationVars,
} from './kinds/emailVerification.js'
import {
  renderLowStock,
  type LowStockVars,
} from './kinds/lowStock.js'
import {
  renderMailTest,
  type MailTestVars,
} from './kinds/mailTest.js'
import {
  renderPasswordReset,
  type PasswordResetVars,
} from './kinds/passwordReset.js'
import {
  renderRegistrationConfirm,
  type RegistrationConfirmVars,
} from './kinds/registrationConfirm.js'
import {
  renderRegistrationExistingAccount,
  type RegistrationExistingAccountVars,
} from './kinds/registrationExistingAccount.js'
import {
  renderProvisionDegraded,
  type ProvisionDegradedVars,
} from './kinds/provisionDegraded.js'
import {
  renderProvisionOtp,
  type ProvisionOtpVars,
} from './kinds/provisionOtp.js'
import {
  renderChatBindOtp,
  type ChatBindOtpVars,
} from './kinds/chatBindOtp.js'
import {
  renderSlaOverdue,
  type SlaOverdueVars,
} from './kinds/slaOverdue.js'
import {
  renderSupportBanAppealUpdate,
  type SupportBanAppealUpdateVars,
} from './kinds/supportBanAppealUpdate.js'
import {
  renderSubscriptionExpired,
  renderSubscriptionExpiring,
  type SubscriptionMailVars,
} from './kinds/subscription.js'
import {
  renderNewYearTrafficResetGrant,
  type NewYearTrafficResetGrantVars,
} from './kinds/newYearTrafficResetGrant.js'

export type MailTemplateKind =
  | 'email_verification'
  | 'password_reset'
  | 'registration_confirm'
  | 'registration_existing_account_notice'
  | 'provision_email_otp'
  | 'mail_delivery_test'
  | 'low_stock'
  | 'sla_overdue'
  | 'booking_reminder'
  | 'subscription_expiring'
  | 'subscription_expired'
  | 'provision_degraded'
  | 'chat_bind_otp'
  | 'support_ban_appeal_update'
  | 'newyear_2027_traffic_reset_grant'

export type MailTemplateVarsMap = {
  email_verification: EmailVerificationVars
  password_reset: PasswordResetVars
  registration_confirm: RegistrationConfirmVars
  registration_existing_account_notice: RegistrationExistingAccountVars
  provision_email_otp: ProvisionOtpVars
  mail_delivery_test: MailTestVars
  low_stock: LowStockVars
  sla_overdue: SlaOverdueVars
  booking_reminder: BookingReminderVars
  subscription_expiring: SubscriptionMailVars
  subscription_expired: SubscriptionMailVars
  provision_degraded: ProvisionDegradedVars
  chat_bind_otp: ChatBindOtpVars
  support_ban_appeal_update: SupportBanAppealUpdateVars
  newyear_2027_traffic_reset_grant: NewYearTrafficResetGrantVars
}

/**
 * Render a branded transactional mail payload. Pure function: no I/O.
 * Callers still own rate limits, token minting, and transport.
 */
export function renderMail<K extends MailTemplateKind>(
  kind: K,
  vars: MailTemplateVarsMap[K],
): MailMessage {
  switch (kind) {
    case 'email_verification':
      return renderEmailVerification(vars as EmailVerificationVars)
    case 'password_reset':
      return renderPasswordReset(vars as PasswordResetVars)
    case 'registration_confirm':
      return renderRegistrationConfirm(vars as RegistrationConfirmVars)
    case 'registration_existing_account_notice':
      return renderRegistrationExistingAccount(vars as RegistrationExistingAccountVars)
    case 'provision_email_otp':
      return renderProvisionOtp(vars as ProvisionOtpVars)
    case 'mail_delivery_test':
      return renderMailTest(vars as MailTestVars)
    case 'low_stock':
      return renderLowStock(vars as LowStockVars)
    case 'sla_overdue':
      return renderSlaOverdue(vars as SlaOverdueVars)
    case 'booking_reminder':
      return renderBookingReminder(vars as BookingReminderVars)
    case 'subscription_expiring':
      return renderSubscriptionExpiring(vars as SubscriptionMailVars)
    case 'subscription_expired':
      return renderSubscriptionExpired(vars as SubscriptionMailVars)
    case 'provision_degraded':
      return renderProvisionDegraded(vars as ProvisionDegradedVars)
    case 'chat_bind_otp':
      return renderChatBindOtp(vars as ChatBindOtpVars)
    case 'support_ban_appeal_update':
      return renderSupportBanAppealUpdate(vars as SupportBanAppealUpdateVars)
    case 'newyear_2027_traffic_reset_grant':
      return renderNewYearTrafficResetGrant(vars as NewYearTrafficResetGrantVars)
    default: {
      const _exhaustive: never = kind
      throw new Error(`Unknown mail template kind: ${String(_exhaustive)}`)
    }
  }
}
