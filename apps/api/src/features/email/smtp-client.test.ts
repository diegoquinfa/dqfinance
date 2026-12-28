import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sendViaSmtp, type SmtpMessage, type SmtpSocket } from './smtp-client.ts'

const message: SmtpMessage = {
  host: 'smtp.example.com',
  port: 465,
  user: 'user',
  password: 'pass',
  from: 'DQ <dq@example.com>',
  to: 'to@example.com',
  subject: 'Reset',
  text: 'hello',
}

function scriptedSocket(replies: string[], hooks: Partial<SmtpSocket> = {}): SmtpSocket {
  const queue = [...replies]
  return {
    async readLine() {
      const line = queue.shift()
      if (line === undefined) return new Promise<string>(() => {})
      return line
    },
    async write() {},
    ...hooks,
  }
}

test('times out when connect hangs and closes the late socket', async () => {
  let lateClosed = false
  let releaseConnect!: (socket: SmtpSocket) => void
  const connect = () =>
    new Promise<SmtpSocket>((resolve) => {
      releaseConnect = resolve
    })

  await assert.rejects(() => sendViaSmtp(message, connect, 30), /timed out after 30ms/)

  releaseConnect(
    scriptedSocket([], {
      async close() {
        lateClosed = true
      },
    }),
  )
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(lateClosed, true)
})

test('times out when greeting hangs and closes the socket', async () => {
  let closed = false
  const socket = scriptedSocket([], {
    async close() {
      closed = true
    },
  })

  await assert.rejects(() => sendViaSmtp(message, async () => socket, 30), /timed out after 30ms/)
  assert.equal(closed, true)
})

test('times out when STARTTLS hangs and closes the late upgraded socket', async () => {
  let lateUpgradedClosed = false
  let releaseTls!: (socket: SmtpSocket) => void
  const plain = scriptedSocket(['220 ready', '250 hello', '220 go ahead'], {
    startTls: () =>
      new Promise<SmtpSocket>((resolve) => {
        releaseTls = resolve
      }),
  })

  await assert.rejects(
    () => sendViaSmtp({ ...message, port: 587 }, async () => plain, 30),
    /timed out after 30ms/,
  )

  releaseTls(
    scriptedSocket([], {
      async close() {
        lateUpgradedClosed = true
      },
    }),
  )
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(lateUpgradedClosed, true)
})

test('succeeds without failing if QUIT hangs past the deadline after acceptance', async () => {
  let closed = false
  // No reply queued for QUIT, so QUIT hangs forever.
  const socket = scriptedSocket(
    [
      '220 ready',
      '250 hello',
      '235 authenticated',
      '250 sender ok',
      '250 recipient ok',
      '354 go ahead',
      '250 queued',
    ],
    {
      async close() {
        closed = true
      },
    },
  )

  await sendViaSmtp(message, async () => socket, 30)
  assert.equal(closed, true)
})

test('normal SMTP send completes cleanly within deadline', async () => {
  let closed = false
  const socket = scriptedSocket(
    [
      '220 ready',
      '250 hello',
      '235 authenticated',
      '250 sender ok',
      '250 recipient ok',
      '354 go ahead',
      '250 queued',
      '221 bye',
    ],
    {
      async close() {
        closed = true
      },
    },
  )

  await sendViaSmtp(message, async () => socket, 5000)
  assert.equal(closed, true)
})
