import { createHmac, timingSafeEqual } from 'node:crypto'

export function sign(secret, rawBody, timestamp) {
  const digest = createHmac('sha256', Buffer.from(secret, 'ascii'))
    .update(String(timestamp) + '.', 'ascii').update(rawBody).digest('hex')
  return `t=${timestamp},v1=${digest}`
}

export function verify(secret, rawBody, header, now) {
  const match = /^t=(0|[1-9][0-9]{0,15}),v1=([0-9a-f]{64})$/.exec(header)
  if (!match || Math.abs(now - Number(match[1])) > 300) return false
  return timingSafeEqual(Buffer.from(header, 'ascii'), Buffer.from(sign(secret, rawBody, match[1]), 'ascii'))
}
