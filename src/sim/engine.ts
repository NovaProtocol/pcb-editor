// Where a netlist is run: ngspice compiled to WebAssembly (`eecircuit-engine`, MIT; ngspice is
// BSD-3 with a few LGPL, MPL and GPL-2+ parts, all fine beside AGPL-3.0). The engine is 20 MB
// of JavaScript and sets `globalThis.window` to read its input, so it never loads on a page's
// own thread or in a server's process: the page runs it in a Web Worker (`browserEngine.ts`), a
// server in a worker thread of its own (the website's MCP host passes one in, `ToolContext.simulator`).

/** What ngspice gave back: each vector by its lowercase name (`v(n1)`, `i(vs1)`, `time`, `frequency`). */
export interface EngineResult {
  vectors: Record<string, number[]>
  /** The imaginary parts of an AC run's vectors; absent for a real run. */
  imag?: Record<string, number[]>
  /** What ngspice wrote as warnings and errors, line by line. */
  log: string[]
}

/** `busy`: a server already running as many simulations as it allows. */
export type EngineFailure = "load" | "timeout" | "crashed" | "busy"

export class SimEngineError extends Error {
  readonly kind: EngineFailure
  constructor(kind: EngineFailure, message: string) {
    super(message)
    this.name = "SimEngineError"
    this.kind = kind
  }
}

export interface SimEngine {
  /** Run one netlist. Rejects with a `SimEngineError` when the engine can't load, takes too long or stops. */
  run(netlist: string, signal?: AbortSignal): Promise<EngineResult>
}

/** How long one run may take before its worker is ended. A run of the editor's size takes well under a second. */
export const RUN_TIMEOUT_MS = 10_000

/** How long an engine may take to download and start (6 MB on a page, about 2 s to start) before the run is given up. */
export const LOAD_TIMEOUT_MS = 60_000

/**
 * A circuit that always solves, run once when an engine starts. eecircuit-engine reads ngspice's answer from the file a
 * run writes and never settles a run that writes none, which a failed first run doesn't; after this one the file is
 * there, and a failed run hands back an earlier answer, which `readResult` tells apart by its title.
 */
export const PRIMER_NETLIST = "cherryblossom-primer\nV1 a 0 1\nR1 a 0 1\n.op\n.end\n"

/** The title line put before a run's netlist: ngspice writes it into its answer, so an answer left from an earlier run isn't read as this one's. */
export const runTitle = (id: number) => `cherryblossom-run-${id}`

/** The netlist a run is given: its own first line, which SPICE reads as the title, replaced by the run's. */
export const titled = (id: number, netlist: string) => `${runTitle(id)}\n${netlist.slice(netlist.indexOf("\n") + 1)}`

/** What the page posts to its worker: a run, or that it gave up on one still waiting for the engine (not to be run). */
export type WorkerRequest = { id: number; netlist: string } | { cancel: number }

/** What a worker posts for one run: `running` once the engine is loaded and the run starts, then its answer. */
export type WorkerAnswer =
  | { id: number; running: true }
  | { id: number; ok: true; result: EngineResult }
  | { id: number; ok: false; kind: EngineFailure; message: string }

/** What `Simulation.runSim()` answers (`eecircuit-engine`). */
type EngineOutput = Awaited<ReturnType<InstanceType<typeof import("eecircuit-engine").Simulation>["runSim"]>>

/**
 * ngspice's answer to run `id`, with its log (`Simulation.getError()`): what a worker posts, the page's and a server's
 * alike. A run that failed hands back an earlier run's answer: it has another title, and is read as no answer, which
 * `simulate.ts` reports with the log.
 */
export function readResult(out: EngineOutput, log: string[], id: number): EngineResult {
  const vectors: Record<string, number[]> = {}
  let imag: Record<string, number[]> | undefined
  const lines = log.filter((l) => l.trim() !== "")
  if (!out.header.startsWith(`Title: ${runTitle(id)}\n`)) return { vectors, log: lines }
  if (out.dataType === "complex") {
    imag = {}
    for (const d of out.data) {
      vectors[d.name] = d.values.map((v) => v.real)
      imag[d.name] = d.values.map((v) => v.img)
    }
  } else for (const d of out.data) vectors[d.name] = d.values
  return { vectors, ...(imag && { imag }), log: lines }
}

let pageEngine: (() => Promise<SimEngine>) | null = null

/**
 * Where the page's engine is loaded from, said by the editor's entry (`src/index.ts`) rather than
 * imported here, as `look`'s renderer is: the tools that use this module also run on a server.
 */
export function registerBrowserSimEngine(load: () => Promise<SimEngine>) {
  pageEngine = load
}

/** The engine to run on: the host's (a server's), else the page's when there is a page, else none. */
export async function simEngine(host?: SimEngine): Promise<SimEngine | null> {
  if (host) return host
  if (typeof document === "undefined" || !pageEngine) return null
  return pageEngine()
}
