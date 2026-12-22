// The page's ngspice, in a Web Worker: the engine is loaded here on the first run, started once,
// and runs one netlist at a time, in the order they come.
import { PRIMER_NETLIST, readResult, titled, type WorkerAnswer, type WorkerRequest } from "./engine"

type Sim = InstanceType<typeof import("eecircuit-engine").Simulation>

// ngspice prints every warning through `console.error` as well as keeping it (`getError`), which the
// panel shows in words: the page's console stays for faults.
console.error = () => {}

let started: Promise<Sim> | null = null
let chain: Promise<void> = Promise.resolve()
/** Runs the page gave up on while the engine downloaded: skipped when their turn comes, so none can hold the runs after it. */
const cancelled = new Set<number>()

function engine(): Promise<Sim> {
  started ??= import("eecircuit-engine").then(async ({ Simulation }) => {
    const sim = new Simulation()
    await sim.start()
    sim.setNetList(PRIMER_NETLIST)
    await sim.runSim()
    return sim
  })
  return started
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

async function run(id: number, netlist: string): Promise<WorkerAnswer | null> {
  let sim: Sim
  try {
    sim = await engine()
  } catch (err) {
    started = null
    return cancelled.delete(id) ? null : { id, ok: false, kind: "load", message: message(err) }
  }
  if (cancelled.delete(id)) return null
  // The run's own deadline starts now: the download and start before it have theirs (`browserEngine.ts`).
  self.postMessage({ id, running: true } satisfies WorkerAnswer)
  try {
    sim.setNetList(titled(id, netlist))
    const out = await sim.runSim()
    return { id, ok: true, result: readResult(out, sim.getError(), id) }
  } catch (err) {
    return { id, ok: false, kind: "crashed", message: message(err) }
  }
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const request = e.data
  if ("cancel" in request) {
    cancelled.add(request.cancel)
    return
  }
  const { id, netlist } = request
  // The engine runs one netlist at a time: a run that comes while another is going waits for it.
  chain = chain
    .then(async () => {
      const answer = await run(id, netlist)
      if (answer) self.postMessage(answer)
    })
    // An answer that couldn't be posted must not stop the runs after it; the page's deadline ends this one.
    .catch(() => undefined)
}
