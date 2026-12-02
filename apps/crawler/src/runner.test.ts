import { describe, expect, it } from "bun:test"
import type { CrawlQueue, QueueItem } from "./queue"
import { type Collector, runNextJob } from "./runner"
import { Result } from "./scraper/model"

const job = { id: "job", poolId: "pool" }
const ok = (username: string) =>
  Result.parse({
    username,
    status: "complete",
    note: "",
    profile: null,
    videos: [],
    collectedAt: "2026-11-28T00:00:00.000Z",
  })

const fakeQueue = (usernames: readonly string[]) => {
  const pending: QueueItem[] = usernames.map((username) => ({ accountId: username, username }))
  const events: string[] = []
  const begun: string[] = []
  let claimed = false
  let cancelled = false
  const queue: CrawlQueue = {
    claim: async () => {
      if (claimed) return null
      claimed = true
      return job
    },
    heartbeat: async () => {},
    begin: async (_id, item) => {
      begun.push(item.username)
    },
    nextItem: async () => (cancelled ? null : (pending[0] ?? null)),
    save: async (_job, item, result) => {
      events.push(`save:${item.username}:${result.status}`)
      pending.splice(pending.indexOf(item), 1)
    },
    complete: async () => {
      events.push("complete")
    },
    fail: async (_id, note) => {
      events.push(`fail:${note}`)
    },
    release: async () => {
      events.push("release")
    },
    abandon: async (_id, item) => {
      events.push(`abandon:${item.username}`)
      pending.splice(pending.indexOf(item), 1)
    },
  }
  return {
    queue,
    events,
    begun,
    cancel: () => {
      cancelled = true
    },
  }
}

const options = (queue: CrawlQueue, openCollector: () => Promise<Collector>) => ({
  queue,
  startSession: () => openCollector,
  accountTimeoutMs: 5000,
  intervalMs: 1,
  heartbeatMs: 10_000,
  signal: new AbortController().signal,
  log: () => {},
})
const collector = (collect: Collector["collect"], onClose = () => {}): Collector => ({
  collect,
  close: async () => onClose(),
})

describe("runNextJob", () => {
  it("collects every account with one browser, closes it and completes the job", async () => {
    const { queue, events } = fakeQueue(["a", "b"])
    let opened = 0
    let closed = 0
    const run = options(queue, async () => {
      opened += 1
      return collector(
        async (name) => ok(name),
        () => {
          closed += 1
        },
      )
    })
    expect(await runNextJob(run)).toBe(true)
    expect(events).toEqual(["save:a:complete", "save:b:complete", "complete"])
    expect([opened, closed]).toEqual([1, 1])
    expect(await runNextJob(run)).toBe(false)
  })

  it("stops after the account in flight once the job is cancelled", async () => {
    const fake = fakeQueue(["a", "b"])
    await runNextJob(
      options(fake.queue, async () =>
        collector(async (name) => {
          fake.cancel()
          return ok(name)
        }),
      ),
    )
    expect(fake.events).toEqual(["save:a:complete", "complete"])
  })

  it("fails the job with a readable reason when no browser can start", async () => {
    const { queue, events } = fakeQueue(["a"])
    await runNextJob(
      options(queue, async () => {
        throw new Error("Executable doesn't exist")
      }),
    )
    expect(events).toHaveLength(1)
    expect(events[0]).toStartWith("fail:无法启动浏览器")
  })

  it("restarts a crashed browser, retries once, then records an error and moves on", async () => {
    const { queue, events } = fakeQueue(["a", "b", "c"])
    let opened = 0
    let crashedOnce = false
    await runNextJob(
      options(queue, async () => {
        opened += 1
        return collector(async (name) => {
          if (name === "a" && !crashedOnce) {
            crashedOnce = true
            throw new Error("Target closed")
          }
          if (name === "b") throw new Error("Target closed")
          return ok(name)
        })
      }),
    )
    expect(events).toEqual(["save:a:complete", "save:b:error", "save:c:complete", "complete"])
    expect(opened).toBe(4)
  })

  it("on shutdown closes the browser, discards the cut-off result and requeues", async () => {
    const { queue, events } = fakeQueue(["a", "b"])
    const controller = new AbortController()
    let closed = 0
    await runNextJob({
      ...options(queue, async () =>
        collector(
          async (name) => {
            controller.abort()
            return ok(name)
          },
          () => {
            closed += 1
          },
        ),
      ),
      signal: controller.signal,
    })
    expect(events).toEqual(["release"])
    expect(closed).toBeGreaterThan(0)
  })

  it("starts one session per job however often its browser restarts", async () => {
    const { queue } = fakeQueue(["a", "b"])
    let sessions = 0
    let opened = 0
    await runNextJob({
      ...options(queue, async () => collector(async (name) => ok(name))),
      startSession: () => {
        sessions += 1
        return async () => {
          opened += 1
          return collector(async () => {
            throw new Error("Target closed")
          })
        }
      },
    })
    expect(sessions).toBe(1)
    expect(opened).toBeGreaterThan(1)
  })

  it("gives up on a browser that stops answering, even one that will not close", async () => {
    const { queue, events } = fakeQueue(["a", "b"])
    await runNextJob({
      ...options(queue, async () => ({
        collect: (name) =>
          name === "a" ? new Promise<never>(() => {}) : Promise.resolve(ok(name)),
        close: () => new Promise<void>(() => {}),
      })),
      accountTimeoutMs: 30,
    })
    expect(events).toEqual(["save:a:error", "save:b:complete", "complete"])
  }, 10_000)

  it("does not wait forever for a browser that never starts", async () => {
    const { queue, events } = fakeQueue(["a"])
    await runNextJob({
      ...options(queue, () => new Promise<never>(() => {})),
      accountTimeoutMs: 30,
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toStartWith("fail:无法启动浏览器")
  }, 10_000)

  it("gives up on an account whose result cannot be saved and carries on", async () => {
    const fake = fakeQueue(["a", "b"])
    const save = fake.queue.save
    fake.queue.save = async (target, item, result) => {
      if (item.username === "a") throw new Error("invalid input syntax")
      await save(target, item, result)
    }
    await runNextJob(options(fake.queue, async () => collector(async (name) => ok(name))))
    expect(fake.events).toEqual(["abandon:a", "save:b:complete", "complete"])
  })

  it("marks each account as started before collecting it", async () => {
    const fake = fakeQueue(["a", "b"])
    const seen: string[] = []
    await runNextJob(
      options(fake.queue, async () =>
        collector(async (name) => {
          seen.push(`${name}:${fake.begun.includes(name)}`)
          return ok(name)
        }),
      ),
    )
    expect(seen).toEqual(["a:true", "b:true"])
    expect(fake.begun).toEqual(["a", "b"])
  })

  it("saves again once before giving up on a result", async () => {
    const fake = fakeQueue(["a"])
    const save = fake.queue.save
    let failures = 0
    fake.queue.save = async (target, item, result) => {
      if (failures === 0) {
        failures += 1
        throw new Error("deadlock detected")
      }
      await save(target, item, result)
    }
    await runNextJob(options(fake.queue, async () => collector(async (name) => ok(name))))
    expect(fake.events).toEqual(["save:a:complete", "complete"])
  })
})
