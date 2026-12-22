import { describe, expect, it } from 'vitest'
import { createPgRowLeaseWorker } from './pgRowLeaseWorker.js'

describe('pgRowLeaseWorker thin stateless primitive (M3a)', () => {
  it('validates listenChannel identifier and executes bounded runOnce', async () => {
    expect(() =>
      createPgRowLeaseWorker({
        name: 'bad-channel',
        listenChannel: 'bad; DROP TABLE x',
        claimNext: async () => null,
        process: async () => undefined,
      }),
    ).toThrow(/Invalid pgRowLeaseWorker listenChannel/)

    const seen: number[] = []
    const queue = [101, 102]
    const inflightHistory: number[] = []
    const worker = createPgRowLeaseWorker<number>({
      name: 'unit-run-once',
      skipInTest: false,
      claimNext: async () => queue.shift() ?? null,
      process: async (id) => {
        seen.push(id)
      },
      onInflightChange: (n) => inflightHistory.push(n),
    })

    expect(await worker.runOnce()).toBe(true)
    expect(await worker.runOnce()).toBe(true)
    expect(await worker.runOnce()).toBe(false)
    expect(seen).toEqual([101, 102])
    expect(inflightHistory).toEqual([1, 0, 1, 0])
  })

  it('respects concurrency, signals AbortSignal on stop(), and drains both active claimNext and in-flight process within shutdownDrainMs', async () => {
    let claimCount = 0
    let releaseClaim!: () => void
    const claimBlocked = new Promise<void>((resolve) => {
      releaseClaim = resolve
    })
    let processStarted!: () => void
    const processRunning = new Promise<void>((resolve) => {
      processStarted = resolve
    })
    let observedAbort = false
    let claimFinished = false
    let processFinished = false

    const worker = createPgRowLeaseWorker<number>({
      name: 'unit-drain',
      skipInTest: false,
      pollIntervalMs: 50,
      jitterRatio: 0,
      concurrency: 2,
      shutdownDrainMs: 2_000,
      claimNext: async () => {
        claimCount += 1
        if (claimCount === 1) return 1
        if (claimCount === 2) {
          await claimBlocked
          claimFinished = true
          return null
        }
        return null
      },
      process: async (_item, signal) => {
        processStarted()
        await new Promise<void>((resolve) => {
          if (signal.aborted) {
            observedAbort = true
            resolve()
            return
          }
          signal.addEventListener(
            'abort',
            () => {
              observedAbort = true
              setTimeout(resolve, 25)
            },
            { once: true },
          )
        })
        processFinished = true
      },
    })

    worker.start()
    await processRunning

    // Initiate graceful stop while both job #1 is in-flight AND claim #2 is awaiting.
    const stopPromise = worker.stop()
    expect(worker.isRunning()).toBe(false)
    releaseClaim()
    await stopPromise

    expect(observedAbort).toBe(true)
    expect(claimFinished).toBe(true)
    expect(processFinished).toBe(true)
    expect(worker.inflightCount()).toBe(0)
  })

  it('caps stop() strictly at shutdownDrainMs even if an in-flight job ignores AbortSignal', async () => {
    let started!: () => void
    const jobStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    let releaseHung!: () => void
    const hung = new Promise<void>((resolve) => {
      releaseHung = resolve
    })

    const worker = createPgRowLeaseWorker<number>({
      name: 'unit-cap',
      skipInTest: false,
      pollIntervalMs: 50,
      jitterRatio: 0,
      concurrency: 1,
      shutdownDrainMs: 120,
      claimNext: async () => 1,
      process: async () => {
        started()
        await hung
      },
    })

    worker.start()
    await jobStarted
    const t0 = Date.now()
    await worker.stop()
    const elapsed = Date.now() - t0
    expect(elapsed).toBeGreaterThanOrEqual(100)
    expect(elapsed).toBeLessThan(1_000)
    releaseHung()
  })
})
