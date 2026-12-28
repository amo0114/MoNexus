#!/usr/bin/env node
/**
 * Minimal loopback-only SMTP capture receiver for Playwright E2E suites.
 *
 * - Binds strictly to 127.0.0.1 (never 0.0.0.0).
 * - Decodes plain, quoted-printable, base64, and multipart MIME payloads into
 *   clean UTF-8 `text` / `html` fields without writing credentials to stdout.
 * - Exposes a local HTTP control API on 127.0.0.1:${E2E_SMTP_CAPTURE_PORT}
 *   for polling captured emails (`GET /health`, `GET /messages`, `DELETE /messages`).
 */

import http from 'node:http'
import net from 'node:net'

const BIND_HOST = '127.0.0.1'
const SMTP_PORT = Number(process.env.E2E_SMTP_PORT || 3108)
const CAPTURE_PORT = Number(process.env.E2E_SMTP_CAPTURE_PORT || 3109)
const MAX_MESSAGES = 500

/** @type {Array<{ id: number; from: string; to: string[]; subject: string; text: string; html: string; receivedAt: number }>} */
const messages = []
let nextId = 1

function decodeQuotedPrintableBytes(input) {
  const unwrapped = input.replace(/=\r?\n/g, '')
  const bytes = []
  for (let i = 0; i < unwrapped.length; i += 1) {
    if (unwrapped[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unwrapped.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(unwrapped.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      const buf = Buffer.from(unwrapped[i], 'utf8')
      for (const b of buf) bytes.push(b)
    }
  }
  return Buffer.from(bytes)
}

function decodeQuotedPrintable(input) {
  return decodeQuotedPrintableBytes(input).toString('utf8')
}

function decodeMimeWord(value) {
  // RFC 2047 §6.2: linear whitespace between adjacent encoded-words is ignored.
  const collapsed = value.replace(/(\?=)[ \t]+(=\?)/g, '$1$2')
  // Decode consecutive runs of encoded-words into a single UTF-8 buffer so
  // multi-byte characters split across encoded-word boundaries decode cleanly.
  return collapsed.replace(/(?:=\?[^?]+\?[BQ]\?[^?]*\?=)+/gi, (run) => {
    /** @type {Buffer[]} */
    const chunks = []
    run.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_match, _charset, encoding, encoded) => {
      try {
        if (encoding.toUpperCase() === 'B') {
          chunks.push(Buffer.from(encoded, 'base64'))
        } else {
          chunks.push(decodeQuotedPrintableBytes(encoded.replace(/_/g, ' ')))
        }
      } catch {
        chunks.push(Buffer.from(encoded, 'utf8'))
      }
      return ''
    })
    return Buffer.concat(chunks).toString('utf8')
  })
}

function parseHeaders(headerBlock) {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ')
  /** @type {Record<string, string>} */
  const headers = {}
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const val = line.slice(idx + 1).trim()
    headers[key] = headers[key] ? `${headers[key]}, ${val}` : val
  }
  return headers
}

function decodePartBody(body, transferEncoding) {
  const enc = (transferEncoding || '').trim().toLowerCase()
  if (enc === 'base64') {
    try {
      return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
    } catch {
      return body
    }
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintable(body)
  }
  return body
}

function extractTextAndHtml(rawMessage) {
  const sepIdx = rawMessage.search(/\r?\n\r?\n/)
  const headerBlock = sepIdx >= 0 ? rawMessage.slice(0, sepIdx) : rawMessage
  const bodyBlock = sepIdx >= 0 ? rawMessage.slice(sepIdx).replace(/^\r?\n\r?\n/, '') : ''
  const headers = parseHeaders(headerBlock)
  const contentType = headers['content-type'] || 'text/plain; charset=utf-8'
  const subject = decodeMimeWord(headers.subject || '')

  let text = ''
  let html = ''

  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  if (boundaryMatch) {
    const boundary = boundaryMatch[1] || boundaryMatch[2]
    const delimiter = `--${boundary}`
    const sections = bodyBlock.split(delimiter).slice(1)
    for (const section of sections) {
      if (section.startsWith('--')) break
      const trimmedSection = section.replace(/^\r?\n/, '').replace(/\r?\n$/, '')
      const subSep = trimmedSection.search(/\r?\n\r?\n/)
      if (subSep < 0) continue
      const partHeaders = parseHeaders(trimmedSection.slice(0, subSep))
      const partBody = trimmedSection.slice(subSep).replace(/^\r?\n\r?\n/, '')
      const partType = (partHeaders['content-type'] || 'text/plain').toLowerCase()
      const decoded = decodePartBody(partBody, partHeaders['content-transfer-encoding'])
      if (partType.includes('text/html')) {
        html = html ? `${html}\n${decoded}` : decoded
      } else if (partType.includes('text/plain')) {
        text = text ? `${text}\n${decoded}` : decoded
      } else if (partType.includes('multipart/')) {
        const nested = extractTextAndHtml(trimmedSection)
        if (nested.text) text = text ? `${text}\n${nested.text}` : nested.text
        if (nested.html) html = html ? `${html}\n${nested.html}` : nested.html
      }
    }
  } else {
    const decoded = decodePartBody(bodyBlock, headers['content-transfer-encoding'])
    if (contentType.toLowerCase().includes('text/html')) {
      html = decoded
    } else {
      text = decoded
    }
  }

  return { subject, text, html }
}

function extractAddress(arg) {
  const angle = arg.match(/<([^>]+)>/)
  if (angle) return angle[1].trim().toLowerCase()
  return arg.split(/\s+/)[0].trim().toLowerCase()
}

const smtpServer = net.createServer((socket) => {
  socket.setEncoding('utf8')
  socket.write('220 loopback-smtp.local ESMTP ready\r\n')

  let buffer = ''
  let inData = false
  let from = ''
  /** @type {string[]} */
  let recipients = []
  /** @type {string[]} */
  let dataLines = []

  function resetEnvelope() {
    from = ''
    recipients = []
    dataLines = []
  }

  function handleLine(rawLine) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (inData) {
      if (line === '.') {
        inData = false
        const rawMessage = dataLines.join('\r\n')
        const parsed = extractTextAndHtml(rawMessage)
        messages.push({
          id: nextId++,
          from,
          to: [...recipients],
          subject: parsed.subject,
          text: parsed.text,
          html: parsed.html,
          receivedAt: Date.now(),
        })
        while (messages.length > MAX_MESSAGES) messages.shift()
        resetEnvelope()
        socket.write('250 2.0.0 Message accepted for test capture\r\n')
        return
      }
      dataLines.push(line.startsWith('..') ? line.slice(1) : line)
      return
    }

    const upper = line.toUpperCase()
    if (upper.startsWith('EHLO')) {
      socket.write('250-loopback-smtp.local\r\n250-SIZE 10485760\r\n250 8BITMIME\r\n')
    } else if (upper.startsWith('HELO')) {
      socket.write('250 loopback-smtp.local\r\n')
    } else if (upper.startsWith('MAIL FROM:')) {
      resetEnvelope()
      from = extractAddress(line.slice(10))
      socket.write('250 2.1.0 OK\r\n')
    } else if (upper.startsWith('RCPT TO:')) {
      const addr = extractAddress(line.slice(8))
      if (addr) recipients.push(addr)
      socket.write('250 2.1.5 OK\r\n')
    } else if (upper === 'DATA') {
      inData = true
      dataLines = []
      socket.write('354 End data with <CR><LF>.<CR><LF>\r\n')
    } else if (upper === 'RSET') {
      resetEnvelope()
      socket.write('250 2.0.0 OK\r\n')
    } else if (upper === 'NOOP') {
      socket.write('250 2.0.0 OK\r\n')
    } else if (upper.startsWith('AUTH')) {
      socket.write('235 2.7.0 Authentication succeeded\r\n')
    } else if (upper === 'QUIT') {
      socket.write('221 2.0.0 Bye\r\n')
      socket.end()
    } else {
      socket.write('250 2.0.0 OK\r\n')
    }
  }

  socket.on('data', (chunk) => {
    buffer += chunk
    let idx = buffer.indexOf('\n')
    while (idx !== -1) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      handleLine(line)
      idx = buffer.indexOf('\n')
    }
  })

  socket.on('error', () => {
    // Ignore client disconnects during teardown.
  })
})

const httpServer = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${BIND_HOST}:${CAPTURE_PORT}`)

  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, smtpPort: SMTP_PORT, capturePort: CAPTURE_PORT }))
    return
  }

  if (req.method === 'GET' && url.pathname === '/messages') {
    const toFilter = url.searchParams.get('to')?.trim().toLowerCase() || ''
    const since = Number(url.searchParams.get('since') || 0)
    const filtered = messages.filter((msg) => {
      if (since > 0 && msg.receivedAt < since) return false
      if (toFilter && !msg.to.includes(toFilter)) return false
      return true
    })
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ messages: filtered }))
    return
  }

  if (req.method === 'DELETE' && url.pathname === '/messages') {
    messages.length = 0
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ cleared: true }))
    return
  }

  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: 'Not found' }))
})

function shutdown() {
  smtpServer.close()
  httpServer.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2_000).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

smtpServer.listen(SMTP_PORT, BIND_HOST, () => {
  httpServer.listen(CAPTURE_PORT, BIND_HOST, () => {
    process.stdout.write(`Loopback SMTP listening on ${BIND_HOST}:${SMTP_PORT} (capture HTTP :${CAPTURE_PORT})\n`)
  })
})
