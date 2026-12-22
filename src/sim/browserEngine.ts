import { LOAD_TIMEOUT_MS, RUN_TIMEOUT_MS, SimEngineError, type EngineResult, type SimEngine, type WorkerAnswer, type WorkerRequest } from "./engine"

/**
 * The page's engine: one worker, one run at a time. A run past `RUN_TIMEOUT_MS`, or stopped, ends the worker (the
 * only way to stop ngspice mid-run) and the next run starts a new one, which loads the engine again.
 * The first run also waits for the engine to download and start, which has its own, longer deadline.
 */
let worker: Worker | null = null
/** The worker's engine has started a run: a run past its load deadline then isn't waiting for a download. */
let loaded = false
let next = 1
let queue: Promise<unknown> = Promise.resolve()

function start(): Worker {
  if (!worker) {
    // The literal `new Worker(new URL(..., import.meta.url))` is what the bundler looks for.
    worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" })
    worker.addEventListener("message", (e: MessageEvent<WorkerAnswer>) => {
      if ("running" in e.data) loaded = true
    })
  }
  return worker
}

function stop() {
  worker?.terminate()
  worker = null
  loaded = false
}

const post = (w: Worker, request: WorkerRequest) => w.postMessage(request)

function runOnce(netlist: string, signal?: AbortSignal): Promise<EngineResult> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  const w = start()
  const id = next++
  return new Promise<EngineResult>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      w.removeEventListener("message", onMessage)
      w.removeEventListener("error", onError)
      signal?.removeEventListener("abort", onAbort)
    }
    const fail = (err: unknown) => {
      done()
      reject(err)
    }
    // Past the load deadline while the engine downloads, the worker is kept (the next run finds it ready instead of starting
    // the download again) and told to skip this run: run later, unwatched, a run ngspice never finishes would hold every run
    // after it. Past it with the engine up, an earlier run holds the worker (one that started as its own deadline passed):
    // it is ended, as past a run's own deadline.
    let timer = setTimeout(() => {
      if (loaded) {
        stop()
        return fail(new SimEngineError("timeout", "The simulator was stuck on an earlier run and has been restarted; it runs on your next change."))
      }
      post(w, { cancel: id })
      fail(new SimEngineError("timeout", "The simulator is still downloading; it runs on your next change."))
    }, LOAD_TIMEOUT_MS)
    const onMessage = (e: MessageEvent<WorkerAnswer>) => {
      const answer = e.data
      if (answer.id !== id) return
      if ("running" in answer) {
        clearTimeout(timer)
        timer = setTimeout(() => {
          stop()
          fail(new SimEngineError("timeout", `The simulation took longer than ${RUN_TIMEOUT_MS / 1000} s.`))
        }, RUN_TIMEOUT_MS)
        return
      }
      done()
      if (answer.ok) return resolve(answer.result)
      // An engine that threw may be left broken: the next run starts a new one.
      if (answer.kind === "crashed") stop()
      reject(new SimEngineError(answer.kind, answer.message))
    }
    const onError = (e: ErrorEvent) => {
      stop()
      fail(new SimEngineError("load", e.message || "The simulator couldn't start."))
    }
    // A stopped run ends its worker too: left running, it would hold the next run behind it with no deadline of its own.
    const onAbort = () => {
      stop()
      fail(signal?.reason)
    }
    w.addEventListener("message", onMessage)
    w.addEventListener("error", onError)
    signal?.addEventListener("abort", onAbort, { once: true })
    post(w, { id, netlist })
  })
}

export const browserSimEngine: SimEngine = {
  run(netlist, signal) {
    const run = queue.then(() => runOnce(netlist, signal))
    queue = run.catch(() => undefined)
    if (!signal) return run
    // Stopped while it waits behind another run: the caller hears at once, and the run is skipped when its turn comes.
    return new Promise<EngineResult>((resolve, reject) => {
      const onAbort = () => reject(signal.reason)
      signal.addEventListener("abort", onAbort, { once: true })
      run.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort))
    })
  },
}
