// ngspice for the tests, in the test file's own worker: the engine sets `globalThis.window`, which no
// other test file sees. The page runs it in a Web Worker and a server in a worker thread instead.
import { Simulation } from "eecircuit-engine"
import { PRIMER_NETLIST, readResult, titled, type EngineResult, type SimEngine } from "../src/sim/engine"

let started: Promise<Simulation> | null = null
// One netlist at a time, as the page's worker runs them: ngspice can't take a second while one runs.
let queue: Promise<unknown> = Promise.resolve()
let next = 1

async function runOnce(netlist: string): Promise<EngineResult> {
  started ??= (async () => {
    const sim = new Simulation()
    await sim.start()
    sim.setNetList(PRIMER_NETLIST)
    await sim.runSim()
    return sim
  })()
  const sim = await started
  const id = next++
  sim.setNetList(titled(id, netlist))
  return readResult(await sim.runSim(), sim.getError(), id)
}

export const testSimEngine: SimEngine = {
  run(netlist) {
    const run = queue.then(() => runOnce(netlist))
    queue = run.catch(() => undefined)
    return run
  },
}
