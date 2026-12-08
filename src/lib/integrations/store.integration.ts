/**
 * The credential store and the webhook inbox against a real Postgres.
 *
 * Collected only by `vitest.integration.config.ts`, and only with
 * TEST_DATABASE_URL set (`scripts/test-db/guard.ts` refuses anything that
 * could be production). The unit tests beside these mock Prisma, so they
 * cannot catch the things only a database does: the unique key the inbox
 * upserts on, the Bytes column round trip, a status the query filters by.
 *
 * These are the paths payments now depend on — `razorpayKeys()` reads the
 * store before `.env` (`runtime.ts`), and every Razorpay webhook is recorded
 * in the inbox before it is handled.
 */
import { randomBytes, randomUUID } from 'node:crypto'

import { afterAll, describe, expect, it } from 'vitest'

// Before the store is imported: it reads the key on every call, and a test
// key is the only one that can ever decrypt these rows.
process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString('hex')

const { prisma } = await import('@/lib/db')
const { encryptSecrets, readIntegrationKey } = await import('./crypto')
const { recordInbound } = await import('./inbox')
const { loadIntegration } = await import('./store')

const run = randomUUID().slice(0, 8)
const providerKey = `itest-${run}`
const eventId = `evt_itest_${run}`

afterAll(async () => {
  await prisma.integrationEvent.deleteMany({ where: { dedupeKey: `razorpay:${eventId}` } })
  await prisma.integration.deleteMany({ where: { key: providerKey } })
  await prisma.$disconnect()
})

describe('the integrations store', () => {
  it('reads a live row, ignores a disabled one, and ignores a blob sealed with another key', async () => {
    const key = readIntegrationKey(process.env.INTEGRATION_ENCRYPTION_KEY)
    await prisma.integration.create({
      data: {
        key: providerKey,
        name: 'Integration test',
        status: 'live',
        config: { region: 'ap-south-1' },
        secretsEncrypted: new Uint8Array(encryptSecrets({ keySecret: 'rzp_secret_itest' }, key)),
      },
    })

    expect(await loadIntegration(providerKey)).toEqual({
      config: { region: 'ap-south-1' },
      secrets: { keySecret: 'rzp_secret_itest' },
    })

    await prisma.integration.update({ where: { key: providerKey }, data: { status: 'disabled' } })
    expect(await loadIntegration(providerKey), 'a disabled row must fall back to .env').toBeNull()

    await prisma.integration.update({
      where: { key: providerKey },
      data: { status: 'live', secretsEncrypted: new Uint8Array(encryptSecrets({ keySecret: 'x' }, randomBytes(32))) },
    })
    expect(await loadIntegration(providerKey), 'a blob under another key must not throw').toBeNull()
  })
})

describe('the webhook inbox', () => {
  it("keeps one row per Razorpay event however often Razorpay retries it", async () => {
    const delivery = () =>
      new Request('https://www.ibgram.com/api/payment/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-event-id': eventId },
      })
    const rawBody = JSON.stringify({ event: 'payment.captured', payload: {} })

    const first = await recordInbound({ source: 'razorpay', request: delivery(), rawBody, signatureOk: true, kind: 'payment.captured' })
    const retry = await recordInbound({ source: 'razorpay', request: delivery(), rawBody, signatureOk: true, kind: 'payment.captured' })

    expect(first).not.toBeNull()
    expect(retry).toBe(first)
    expect(await prisma.integrationEvent.count({ where: { dedupeKey: `razorpay:${eventId}` } })).toBe(1)
  })
})
