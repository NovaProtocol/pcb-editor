// A maker's SPICE model, pasted or opened by the user (or set by Sakura, or in a shared project), read
// before any of it reaches ngspice. ngspice can run commands and touch files from a netlist: a `.control`
// block (`shell`, `write`, `wrdata`, `source`...), `.include` and `.lib` of a path, code models that read
// files (XSPICE `A` devices with filesource, d_source, table models), compiled devices (OSDI). So nothing
// is passed on as it was typed: the text is cut into SPICE's own lines, and each line is kept only when
// it is one of the few things a model is made of (`.subckt`/`.ends`, `.model` of a plain device type,
// `.param`, `.func`, and inside a subcircuit the lines of plain elements). Anything else is refused with
// the line's command named, and the lines written into the netlist are the ones read here, one a line.

/** The most text a model may have: a maker's op-amp model is a few to a few tens of kilobytes. */
export const MAX_MODEL_CHARS = 64 * 1024

/** Element letters a subcircuit may hold: passives, mutual inductance, semiconductors, sources (B: behavioural), subcircuits, switches, a lossless line. */
const ELEMENTS = new Set("RCLKDQMJZVIEFGHBXSWT")
/** `.model` types: ngspice's own devices. Code models (XSPICE: filesource, d_source, table2d...) and anything else are refused. */
const MODEL_TYPES = new Set(["R", "C", "L", "D", "NPN", "PNP", "NJF", "PJF", "NMOS", "PMOS", "NMF", "PMF", "SW", "CSW", "VDMOS"])
/**
 * Element letters whose line names a `.model`, which must be one this text defines (ngspice stops outright on an unknown one),
 * and the word that names it: D n+ n- model; Q c b e [s] model; M d g s b model (a VDMOS: d g s model); J and Z d g s model;
 * S n+ n- nc+ nc- model; W n+ n- vname model.
 */
const MODEL_AT: Record<string, number[]> = { D: [3], Q: [4, 5], M: [4, 5], J: [4], Z: [4], S: [5], W: [4] }
/** A name SPICE reads as one word and that can't break the line it's written in. */
const NAME = /^[A-Za-z0-9_][\w.+\-#$]*$/
/** `.model` parameters LTspice reads as documentation and ngspice stops on: a maker, a kind, ratings. */
const LTSPICE_DOC = /^(?:mfg|type|iave|vpk|ipk|vceo|icrating)=/i
/** On a VDMOS, LTspice's ratings too (on a switch, `Ron` is ngspice's own on-resistance and stays). */
const LTSPICE_DOC_VDMOS = /^(?:mfg|type|iave|vpk|ipk|vceo|icrating|vds|ron|qg)=/i

/** Names the simulator's own models and subcircuits use: a maker's text can't define one. */
const RESERVED = /^cb_/i
/**
 * The most text the model's lines may come to once every `.func` is written out where it is called and every subcircuit
 * where it is placed: ngspice copies both, so a few lines of functions that each call the one before twice, or subcircuits
 * placed in subcircuits, would grow its memory past what a page or a server has.
 */
export const MAX_EXPANDED_CHARS = 2_000_000

/**
 * The most elements a subcircuit may expand to through the ones it calls. Each call is a copy, so a few hundred bytes of
 * subcircuits that call the next ten times each would be a trillion elements, and ngspice's memory (WebAssembly, outside a
 * worker's heap limit) would grow until the page or the server ran out. A maker's op-amp model is a few hundred.
 */
export const MAX_ELEMENTS = 20_000

export interface ModelSubckt {
  /** As written. */
  name: string
  /** Its ports, in order. */
  ports: string[]
  /** The parameters its `.subckt` line declares (lower case): the only ones a placement may give. */
  params: string[]
  /** What one placement of it comes to: elements, and characters with its functions written out. */
  elements: number
  chars: number
}

export interface CheckedModel {
  /** Its top-level `.param` and `.func` names (`param:x`, `func:f`): global in the netlist. */
  globals: string[]
  /** The lines to write into a netlist: one SPICE line each, comments dropped and continuations joined. */
  lines: string[]
  /** Subcircuits defined at the top of the text, by lower-case name. */
  subckts: Map<string, ModelSubckt>
  /** `.model`s defined at the top of the text, by lower-case name, with their device type (upper case). */
  models: Map<string, { name: string; type: string }>
}

/** Why a text can't be used, in a few plain words, naming the line where it helps. */
export type ModelError = { error: string }

const refuse = (error: string): ModelError => ({ error })

/** SPICE's logical lines of a text: comments dropped (`*` lines; `;`, `$ ` and `//` to the end), `+` lines joined to the one before. */
function logicalLines(text: string): { line: string; at: number }[] | ModelError {
  const out: { line: string; at: number }[] = []
  const raw = text.split(/\r\n|\r|\n/)
  for (let i = 0; i < raw.length; i++) {
    let l = raw[i]
    if (/^\s*\*/.test(l)) continue
    // As ngspice reads them: `;` and `//` to the end, and `$` to the end wherever a space is before it (`X1 a b s1 $x s2` calls s1).
    l = l.replace(/;.*$/, "").replace(/(^|\s)\$.*$/, "").replace(/\/\/.*$/, "").trim()
    if (!l) continue
    // A character ngspice can't read in a model (only plain ASCII, tabs as spaces), said with its line.
    const bad = /[^\x20-\x7e\t]/.exec(l)
    if (bad) return refuse(`Line ${i + 1} has a character SPICE doesn't read (${JSON.stringify(bad[0])}).`)
    l = l.replace(/\t/g, " ")
    if (l.startsWith("+")) {
      if (!out.length) return refuse(`Line ${i + 1} continues a line that isn't there.`)
      out[out.length - 1].line += ` ${l.slice(1).trim()}`
    } else out.push({ line: l, at: i + 1 })
  }
  return out
}

/**
 * The words of a line as SPICE reads them: an expression in braces or single quotes is one word whatever spaces it has
 * (`k={1 + 2}`), and `name = value` is one word `name=value`. One pass, in time linear in the line's length.
 */
function words(line: string): string[] {
  const raw: string[] = []
  let word = ""
  let depth = 0
  let quoted = false
  for (const ch of line) {
    if (ch === "'" && depth === 0) quoted = !quoted
    else if (!quoted && ch === "{") depth++
    else if (!quoted && ch === "}" && depth > 0) depth--
    if (ch === " " && depth === 0 && !quoted) {
      if (word) raw.push(word)
      word = ""
    } else word += ch
  }
  if (word) raw.push(word)
  const out: string[] = []
  for (const w of raw) {
    const last = out.length - 1
    if (last >= 0 && (w.startsWith("=") || out[last].endsWith("="))) out[last] += w
    else out.push(w)
  }
  return out
}

/**
 * Read a maker's model. Refuses (with why) anything that isn't plain subcircuits and models, any name the simulator keeps for
 * itself, a subcircuit that calls itself or one the text doesn't define, and a text over `MAX_MODEL_CHARS`.
 */
export function checkModel(text: string): CheckedModel | ModelError {
  if (text.length > MAX_MODEL_CHARS) return refuse(`The model is ${Math.round(text.length / 1024)} KB; the most is ${MAX_MODEL_CHARS / 1024} KB.`)
  const read = logicalLines(text)
  if ("error" in read) return read
  const lines: string[] = []
  const subckts = new Map<string, ModelSubckt>()
  const models = new Map<string, { name: string; type: string }>()
  /** Every subcircuit defined at any depth, and the subcircuits each one calls, to refuse one that calls itself. */
  const defined = new Set<string>()
  const definedModels = new Set<string>()
  const calls = new Map<string, string[]>()
  /** Each subcircuit's own elements other than calls, and its own lines (to measure them once functions are written out). */
  const own = new Map<string, number>()
  const ownLines = new Map<string, string[]>()
  const topLines: string[] = []
  /** `.func`s by lower-case name, with their line. */
  const funcs = new Map<string, string>()
  const modelUses: { at: number; names: string[]; scope: string }[] = []
  /** Where each subcircuit and model is defined (the path of subcircuits around it): a use sees its own scope and those around it. */
  const defScope = new Map<string, string>()
  /** Each model's scopes: the same name may be defined in several subcircuits. */
  const modelScopes = new Map<string, Set<string>>()
  /** Top-level `.param` and `.func` names: global in ngspice, so two makers' texts mustn't share one. */
  const globals: string[] = []
  const callScopes: { at: number; target: string; scope: string; nodes: number }[] = []
  /** Each subcircuit's number of ports, which a call must give as many nodes as. */
  const portCount = new Map<string, number>()
  /** Element names in each subcircuit (lower case), and the lines that name another element (K: two L; F, H, W: a V). */
  const elementsIn = new Map<string, Set<string>>()
  const elementRefs: { at: number; scope: string; names: string[]; letter: string }[] = []
  const stack: string[] = []
  /** The path of subcircuits the line is in, kept as the stack changes (joined once, not at every line). */
  let scope = ""
  for (const { line, at } of read) {
    const w = words(line)
    const head = w[0].toLowerCase()
    if (head.startsWith(".")) {
      switch (head) {
        case ".subckt": {
          const name = w[1]
          if (!name || !NAME.test(name)) return refuse(`Line ${at}: a .subckt needs a plain name.`)
          if (RESERVED.test(name)) return refuse(`Line ${at}: names starting with cb_ are the simulator's own.`)
          const paramAt = w.findIndex((x, i) => i > 1 && (x.toLowerCase() === "params:" || x.includes("=")))
          const ports = w.slice(2, paramAt < 0 ? undefined : paramAt)
          if (!ports.length || !ports.every((p) => NAME.test(p))) return refuse(`Line ${at}: the .subckt ${name} needs plain port names.`)
          if (defined.has(name.toLowerCase())) return refuse(`Line ${at}: ${name} is defined twice.`)
          portCount.set(name.toLowerCase(), ports.length)
          defined.add(name.toLowerCase())
          calls.set(name.toLowerCase(), [])
          own.set(name.toLowerCase(), 0)
          ownLines.set(name.toLowerCase(), [])
          const params = paramAt < 0 ? [] : w.slice(paramAt).filter((x) => x.includes("=")).map((x) => x.slice(0, x.indexOf("=")).toLowerCase())
          if (!stack.length) subckts.set(name.toLowerCase(), { name, ports, params, elements: 0, chars: 0 })
          defScope.set(name.toLowerCase(), scope)
          stack.push(name.toLowerCase())
          scope = stack.join("/")
          break
        }
        case ".ends":
          if (!stack.length) return refuse(`Line ${at}: an .ends with no .subckt.`)
          stack.pop()
          scope = stack.join("/")
          break
        case ".model": {
          // LTspice's published models carry documentation (mfg=OnSemi type=silicon Iave=200m Vpk=75), which ngspice stops on:
          // the parameters are read one by one and the line written again without those.
          const shape = /^([A-Za-z]+)(?=[\s(]|$)\s*(?:\((.*)\)|(.*))$/.exec(w.slice(2).join(" "))
          if (shape) {
            const docs = /^VDMOS$/i.test(shape[1]) ? LTSPICE_DOC_VDMOS : LTSPICE_DOC
            const kept = words(shape[2] ?? shape[3] ?? "").filter((p) => !docs.test(p))
            w.splice(2, w.length - 2, `${shape[1]}(${kept.join(" ")})`)
          }
          const name = w[1]
          // The type is the whole word before its parameters: `d_source(` and `d_state` are code models, not a D.
          const type = /^([A-Za-z]+)(?:\(|$)/.exec(w[2] ?? "")?.[1]?.toUpperCase()
          if (!name || !NAME.test(name)) return refuse(`Line ${at}: a .model needs a plain name.`)
          if (RESERVED.test(name)) return refuse(`Line ${at}: names starting with cb_ are the simulator's own.`)
          if (!type || !MODEL_TYPES.has(type)) return refuse(`Line ${at}: a .model of type ${type ?? "(none)"} isn't allowed; only ngspice's own devices (D, NPN, PNP, NMOS, PMOS, NJF, PJF, SW...) are.`)
          if (/["'`]/.test(line)) return refuse(`Line ${at}: a .model can't hold quoted text.`)
          // A model is its subcircuit's own: makers define the same one in several (ngspice scopes them), never twice in one.
          const scopes = modelScopes.get(name.toLowerCase()) ?? modelScopes.set(name.toLowerCase(), new Set()).get(name.toLowerCase())!
          if (scopes.has(scope)) return refuse(`Line ${at}: ${name} is defined twice.`)
          scopes.add(scope)
          definedModels.add(name.toLowerCase())
          if (!stack.length) models.set(name.toLowerCase(), { name, type })
          break
        }
        case ".param":
          if (!stack.length) for (const x of w.slice(1)) if (x.includes("=")) globals.push(`param:${x.slice(0, x.indexOf("=")).toLowerCase()}`)
          break
        case ".func": {
          const name = /^\.func\s+([A-Za-z_]\w*)\s*\(/i.exec(line)?.[1]?.toLowerCase()
          if (!name) return refuse(`Line ${at}: a .func needs a plain name and its arguments.`)
          if (funcs.has(name)) return refuse(`Line ${at}: the function ${name} is defined twice.`)
          funcs.set(name, line)
          if (!stack.length) globals.push(`func:${name}`)
          break
        }
        case ".end":
          // A file's own end, outside any subcircuit: dropped, as the netlist ends itself.
          if (stack.length) return refuse(`Line ${at}: .end inside a .subckt.`)
          continue
        case ".lib":
        case ".endl":
          return refuse(`Line ${at}: .lib sections aren't read; paste the .subckt or .model it holds.`)
        case ".include":
        case ".inc":
          return refuse(`Line ${at}: .include reads a file, which a model here can't; paste that file's text instead.`)
        case ".control":
        case ".endc":
          return refuse(`Line ${at}: a .control block runs commands, which a model can't.`)
        default:
          return refuse(`Line ${at}: ${w[0]} isn't part of a model (only .subckt, .ends, .model, .param and .func are).`)
      }
      lines.push(w.join(" "))
      ;(stack.length ? ownLines.get(stack.at(-1)!)! : topLines).push(line)
      continue
    }
    if (!stack.length) return refuse(`Line ${at}: parts outside a .subckt would join the board's own circuit; only .subckt, .model, .param and .func go there.`)
    const letter = head[0].toUpperCase()
    if (!ELEMENTS.has(letter)) return refuse(`Line ${at}: a ${letter} element isn't supported${letter === "A" ? " (code models can read files)" : ""}.`)
    if (!NAME.test(w[0])) return refuse(`Line ${at}: the element ${w[0]} needs a plain name.`)
    if (letter === "X") {
      // ngspice takes the word before the first parameter as the subcircuit; every word after it must be a parameter.
      const first = w.findIndex((x, i) => i > 0 && (x.toLowerCase() === "params:" || x.includes("=")))
      const target = first < 0 ? w.at(-1) : w[first - 1]
      if (!target || w.length < 3 || (first >= 0 && first < 3)) return refuse(`Line ${at}: ${w[0]} names no subcircuit.`)
      if (first >= 0 && w.slice(first).some((x) => x.toLowerCase() !== "params:" && !x.includes("="))) return refuse(`Line ${at}: ${w[0]} has words after its parameters.`)
      calls.get(stack.at(-1)!)!.push(target.toLowerCase())
      callScopes.push({ at, target: target.toLowerCase(), scope, nodes: (first < 0 ? w.length : first) - 2 })
    } else own.set(stack.at(-1)!, own.get(stack.at(-1)!)! + 1)
    const inScope = elementsIn.get(scope) ?? elementsIn.set(scope, new Set()).get(scope)!
    inScope.add(head)
    if (letter === "K") elementRefs.push({ at, scope, names: [w[1], w[2]].map((x) => (x ?? "").toLowerCase()), letter: "L" })
    // F and H name their controlling sources after a POLY(n) when they have one (the Boyle op-amp models makers ship).
    const poly = letter === "F" || letter === "H" ? /^poly\((\d+)\)$/i.exec(w[3] ?? "") : null
    if (poly) elementRefs.push({ at, scope, names: w.slice(4, 4 + Number(poly[1])).map((x) => x.toLowerCase()), letter: "V" })
    else if (letter === "F" || letter === "H" || letter === "W") elementRefs.push({ at, scope, names: [(w[3] ?? "").toLowerCase()], letter: "V" })
    // The model is at the place SPICE reads it: a node named like a model doesn't stand in for one.
    const modelAt = MODEL_AT[letter]
    if (modelAt) modelUses.push({ at, names: modelAt.map((i) => (w[i] ?? "").toLowerCase()), scope })
    lines.push(w.join(" "))
    ownLines.get(stack.at(-1)!)!.push(line)
  }
  if (stack.length) return refuse(`The .subckt ${stack.at(-1)} has no .ends.`)
  if (!subckts.size && !models.size) return refuse("There is no .subckt or .model in it.")
  // A name defined inside a subcircuit is that subcircuit's own (ngspice): a use sees the definitions of its scope and around it.
  const sees = (where: string, scope: string) => where === "" || scope === where || scope.startsWith(`${where}/`)
  const visible = (key: string, scope: string) => defScope.has(key) && sees(defScope.get(key)!, scope)
  // What ngspice stops on outright, so a run would never answer: a call with the wrong number of nodes, a coupling of inductors
  // or a current-controlled source naming an element its subcircuit doesn't have.
  for (const call of callScopes) {
    if (!defined.has(call.target)) return refuse(`Line ${call.at}: it calls ${call.target}, which the text doesn't define.`)
    if (!visible(call.target, call.scope)) return refuse(`Line ${call.at}: it calls ${call.target}, which is defined inside another subcircuit.`)
    if (portCount.get(call.target) !== call.nodes) return refuse(`Line ${call.at}: it gives ${call.target} ${call.nodes} nodes; it has ${portCount.get(call.target)} ports.`)
  }
  for (const ref of elementRefs) {
    const missing = ref.names.find((n) => !n.startsWith(ref.letter.toLowerCase()) || !elementsIn.get(ref.scope)?.has(n))
    if (missing !== undefined) return refuse(`Line ${ref.at}: it names ${missing || "an element"}, which isn't a${ref.letter === "L" ? "n inductor" : " voltage source"} of its subcircuit.`)
  }
  const seesModel = (n: string, scope: string) => [...(modelScopes.get(n) ?? [])].some((where) => sees(where, scope))
  for (const use of modelUses) if (!use.names.some((n) => seesModel(n, use.scope))) return refuse(`Line ${use.at}: it names a model the text doesn't define where this line can see it.`)
  // A subcircuit that calls itself, through others or not, never ends expanding.
  const visiting = new Set<string>()
  const done = new Set<string>()
  const cyclic = (s: string): boolean => {
    if (done.has(s)) return false
    if (visiting.has(s)) return true
    visiting.add(s)
    const found = [...(calls.get(s) ?? [])].some(cyclic)
    visiting.delete(s)
    done.add(s)
    return found
  }
  const loop = [...calls.keys()].find(cyclic)
  if (loop) return refuse(`${loop} calls itself.`)
  // With no loop, each subcircuit's size is its own elements and its calls' sizes; counting stops once past the most.
  const sizes = new Map<string, number>()
  const size = (s: string): number => {
    const known = sizes.get(s)
    if (known !== undefined) return known
    let n = own.get(s) ?? 0
    for (const callee of calls.get(s) ?? []) n = Math.min(n + size(callee), MAX_ELEMENTS + 1)
    sizes.set(s, n)
    return n
  }
  const big = [...calls.keys()].find((s) => size(s) > MAX_ELEMENTS)
  if (big) return refuse(`${big} expands to more than ${MAX_ELEMENTS.toLocaleString("en")} elements through the subcircuits it calls.`)
  // Functions are copied where they are called: one that calls itself never ends, and the text they come to is measured.
  // Every name followed by "(", kept when it is a function: one pass, whatever the number of functions.
  const callsIn = (text: string) => (funcs.size ? [...text.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1].toLowerCase()).filter((f) => funcs.has(f)) : [])
  const funcSizes = new Map<string, number>()
  const inFunc = new Set<string>()
  let funcLoop: string | null = null
  const funcSize = (f: string): number => {
    const known = funcSizes.get(f)
    if (known !== undefined) return known
    if (inFunc.has(f)) {
      funcLoop = f
      return Infinity
    }
    inFunc.add(f)
    const body = funcs.get(f)!
    // The definition names itself once: its calls are the others.
    const called = callsIn(body).slice(1)
    let n = body.length
    for (const g of called) n = Math.min(n + funcSize(g), MAX_EXPANDED_CHARS + 1)
    inFunc.delete(f)
    funcSizes.set(f, n)
    return n
  }
  const expanded = (text: string) => {
    let n = text.length
    for (const f of callsIn(text)) n = Math.min(n + funcSize(f), MAX_EXPANDED_CHARS + 1)
    return n
  }
  for (const f of funcs.keys()) funcSize(f)
  if (funcLoop) return refuse(`The function ${funcLoop} calls itself.`)
  // ngspice writes out every function, placed or not (one inside a subcircuit no one places too).
  const bigFunc = [...funcs.keys()].find((f) => funcSize(f) > MAX_EXPANDED_CHARS)
  if (bigFunc) return refuse(`The function ${bigFunc} would be more than ${MAX_EXPANDED_CHARS.toLocaleString("en")} characters written out.`)
  const chars = new Map<string, number>()
  const charsOf = (s: string): number => {
    const known = chars.get(s)
    if (known !== undefined) return known
    let n = (ownLines.get(s) ?? []).reduce((sum, l) => Math.min(sum + expanded(l), MAX_EXPANDED_CHARS + 1), 0)
    for (const callee of calls.get(s) ?? []) n = Math.min(n + charsOf(callee), MAX_EXPANDED_CHARS + 1)
    chars.set(s, n)
    return n
  }
  for (const [key, sub] of subckts) {
    sub.elements = size(key)
    sub.chars = charsOf(key)
  }
  const bigSub = [...calls.keys()].find((s) => charsOf(s) > MAX_EXPANDED_CHARS)
  if (bigSub) return refuse(`${bigSub} would be more than ${MAX_EXPANDED_CHARS.toLocaleString("en")} characters written out.`)
  const total = topLines.reduce((sum, l) => sum + expanded(l), 0) + [...subckts.keys()].reduce((sum, s) => sum + charsOf(s), 0)
  if (total > MAX_EXPANDED_CHARS) return refuse(`Written out (its functions where they are called, its subcircuits where they are placed) it would be more than ${MAX_EXPANDED_CHARS.toLocaleString("en")} characters.`)
  return { lines, subckts, models, globals }
}

/** A pin map as KiCad's `Sim.Pins` writes it: "1=IN+ 2=IN- 3=OUT", symbol pin number = model port. */
export function parsePinMap(text: string | undefined): Map<string, string> {
  const map = new Map<string, string>()
  for (const pair of (text ?? "").trim().split(/\s+/)) {
    const m = /^([^=\s]+)=([^=\s]+)$/.exec(pair)
    if (m) map.set(m[1], m[2])
  }
  return map
}

export const writePinMap = (map: Map<string, string>) => [...map].map(([pin, port]) => `${pin}=${port}`).join(" ")
