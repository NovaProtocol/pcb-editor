import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LOAD_TIMEOUT_MS, type SimEngine, type WorkerAnswer, type WorkerRequest } from "../src/sim/engine"

// The page's engine when the download is slow: a run that waited past its load deadline is skipped by the worker rather than
// run later unwatched, and a worker held by such a run anyway is ended, so a run ngspice never finishes can't hold every run
// after it until the page is reloaded.

const engineState = vi.hoisted(() => {
  let release = () => {}
  const ready = new Promise<void>((go) => (release = go))
  return { ready, release: () => release(), netlists: [] as string[] }
})

vi.mock("eecircuit-engine", () => ({
  Simulation: class {
    async start() {
      await engineState.ready
    }
    setNetList(text: string) {
      engineState.netlists.push(text)
    }
    async runSim() {
      return { header: `Title: ${engineState.netlists.at(-1)!.split("\n")[0]}\n`, dataType: "real", data: [] }
    }
    getError() {
      return []
    }
  },
}))

class FakeWorker {
  static made: FakeWorker[] = []
  posted: WorkerRequest[] = []
  terminated = false
  private listeners = new Set<(e: { data: WorkerAnswer }) => void>()
  constructor() {
    FakeWorker.made.push(this)
  }
  addEventListener(type: string, fn: (e: { data: WorkerAnswer }) => void) {
    if (type === "message") this.listeners.add(fn)
  }
  removeEventListener(type: string, fn: (e: { data: WorkerAnswer }) => void) {
    if (type === "message") this.listeners.delete(fn)
  }
  postMessage(request: WorkerRequest) {
    this.posted.push(request)
  }
  terminate() {
    this.terminated = true
  }
  answer(data: WorkerAnswer) {
    for (const fn of [...this.listeners]) fn({ data })
  }
}

describe("the page's engine past its load deadline", () => {
  let engine: SimEngine
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal("Worker", FakeWorker)
    FakeWorker.made = []
    vi.resetModules()
    engine = (await import("../src/sim/browserEngine")).browserSimEngine
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const timedOut = async (run: Promise<unknown>) => {
    const outcome = run.then(
      () => null,
      (err: unknown) => err,
    )
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS)
    // The module is loaded afresh for each test, with its own error class: read by name.
    const err = (await outcome) as { name?: string; kind?: string; message: string } | null
    expect(err).toMatchObject({ name: "SimEngineError", kind: "timeout" })
    return err!.message
  }

  it("keeps a worker still downloading, and tells it to skip the run that gave up", async () => {
    expect(await timedOut(engine.run("* a\n.op\n"))).toMatch(/still downloading/)
    const [w] = FakeWorker.made
    expect(w.terminated).toBe(false)
    expect(w.posted).toEqual([{ id: 1, netlist: "* a\n.op\n" }, { cancel: 1 }])
    // The engine comes up for the next run, on the same worker.
    const next = engine.run("* b\n.op\n")
    await vi.advanceTimersByTimeAsync(0)
    w.answer({ id: 2, running: true })
    w.answer({ id: 2, ok: true, result: { vectors: { "v(n1)": [1] }, log: [] } })
    expect(await next).toEqual({ vectors: { "v(n1)": [1] }, log: [] })
    expect(FakeWorker.made).toHaveLength(1)
  })

  it("ends a worker whose engine is up but held by an earlier run, and starts a new one", async () => {
    await timedOut(engine.run("* a\n.op\n"))
    const [w] = FakeWorker.made
    // Run 1 had started as its deadline passed, before the worker read the cancel, and never ends.
    w.answer({ id: 1, running: true })
    expect(await timedOut(engine.run("* b\n.op\n"))).toMatch(/stuck on an earlier run/)
    expect(w.terminated).toBe(true)
    const next = engine.run("* c\n.op\n")
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeWorker.made).toHaveLength(2)
    FakeWorker.made[1].answer({ id: 3, running: true })
    FakeWorker.made[1].answer({ id: 3, ok: true, result: { vectors: {}, log: [] } })
    expect(await next).toEqual({ vectors: {}, log: [] })
  })
})

describe("the page's worker", () => {
  it("skips a run the page gave up on while the engine downloaded, and runs the next", async () => {
    const posted: WorkerAnswer[] = []
    const scope: { postMessage: (m: WorkerAnswer) => void; onmessage: ((e: { data: WorkerRequest }) => void) | null } = { postMessage: (m) => posted.push(m), onmessage: null }
    vi.stubGlobal("self", scope)
    const consoleError = console.error
    vi.resetModules()
    await import("../src/sim/sim.worker")
    console.error = consoleError
    scope.onmessage!({ data: { id: 1, netlist: "* a\n.op\n" } })
    scope.onmessage!({ data: { cancel: 1 } })
    scope.onmessage!({ data: { id: 2, netlist: "* b\n.op\n" } })
    engineState.release()
    await vi.waitFor(() => expect(posted.some((m) => m.id === 2 && "ok" in m)).toBe(true))
    expect(posted.map((m) => m.id)).toEqual([2, 2])
    // The primer, then run 2: run 1's netlist never reached ngspice.
    expect(engineState.netlists.map((n) => n.split("\n")[0])).toEqual(["cherryblossom-primer", "cherryblossom-run-2"])
    vi.unstubAllGlobals()
  })
})
