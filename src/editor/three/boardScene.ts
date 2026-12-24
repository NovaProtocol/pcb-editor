import * as THREE from "three"
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js"
import { pcbCourtyard } from "../../model/instances"
import { componentModel } from "../../model/models3d"
import { naturalCompare } from "../../lib/natural"
import type { ZoneFill } from "../../model/pour"
import { boardFinish, finishMetal } from "../../model/board"
import { copperLayers, kicadLayerName } from "../../model/stack"
import type { ComponentInstance, CopperLayer, Model3D, Project } from "../../model/types"
import { bigBoard, projectFileOf } from "../../store/analysis"
import { disposeShapes, packFills, shapesFrom, type BoardBuildReply, type BoardBuildRequest } from "./boardTransfer"
import { buildExplodedStack, type ExplodedStackBuild } from "./explodeStack"
import {
  COPPER_BOTTOM_MESH,
  COPPER_TOP_MESH,
  EXPLODE_XRAY_COLOR,
  MASK_BOTTOM_MESH,
  MASK_TOP_MESH,
  PARTS_BOTTOM_MESH,
  PARTS_TOP_MESH,
  explodeLayers,
  explodeOffset,
  explodeStackPlan,
  type ExplodeLayerId,
  type ExplodeMeshPlan,
} from "./explodeLayers"
import { netHighlightGeometry, type NetHighlightInput } from "./netHighlight"
import {
  assembleBoard,
  boardShapes,
  buildParts,
  createSharedMaterials,
  disposeGeometries,
  disposeSharedMaterials,
  partModel,
  placedComponents,
  type BoardBuild,
  type BoardShapes,
  type SharedMaterials,
} from "./buildBoard"
import { partBox, setContactShadowBoard } from "./contactShadow"
import { modelLibrary } from "./files/library"
import { placeModel } from "./files/place"
import { frameBox } from "./framing"
import { BACKDROP, FIT_MARGIN, FIT_MIN_RADIUS, FOV, HOME_DIR } from "./home"
import { StudioFloor } from "./studio"
import { createStudioEnvironment, type EnvironmentPreset } from "./studioEnvironment"
import { ViewCube } from "./viewCube"

export type CameraPreset = "home" | "top" | "bottom"

/** How the parts' model files are doing, for the 3D view's status line. */
export interface ModelStatus {
  /** Model files the board uses. */
  total: number
  loading: number
  /** Files that couldn't be drawn, by name, with why; their parts show only their pads. */
  failed: { name: string; error: string }[]
  /** Designators of the placed parts with no model at all, in order: only their pads are drawn. */
  missing: string[]
}

const TWEEN_MS = 480
const KEY_DIR = new THREE.Vector3(-0.42, -0.62, 1.25).normalize()

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

interface Tween {
  fromDir: THREE.Vector3
  rotation: THREE.Quaternion
  fromDist: number
  toDist: number
  fromTarget: THREE.Vector3
  toTarget: THREE.Vector3
  start: number
}

// ---------- A big board's shapes, made in a worker ----------
//
// Made on the page, CERN's Macbeth's board held it for seconds each time, and the drawing of its faces then kept the graphics process from drawing
// the view: the worker makes both (`boardBuild.worker.ts`), and the page puts the meshes together.

/** A worker that could not start, or stopped, is not started again: big boards are then made on the page. */
let workersOff = false

/** Owns the renderer, camera, lights and floor; rebuilds board and part meshes when the project changes. */
export class BoardScene {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 4000)
  private controls: OrbitControls
  private envTexture: THREE.Texture
  private key: THREE.DirectionalLight
  private shared: SharedMaterials = createSharedMaterials()
  private content = new THREE.Group()
  private board: BoardBuild | null = null
  private parts: THREE.Group | null = null
  private floor: StudioFloor | null = null
  private floorKey = ""
  private floorZ = 0
  private selectionBox: THREE.Box3Helper | null = null
  private selectedId: string | null = null
  private partsVisible = true
  private modelsFrame = 0
  private stopModels: () => void
  private gridVisible = true
  private renderPreset: EnvironmentPreset = "editor"
  private fitKey = ""
  private bounds = new THREE.Box3(new THREE.Vector3(-25, -20, -1), new THREE.Vector3(25, 20, 1))
  private boardRect = { x: 0, y: 0, width: 50, height: 40 }
  private last: { project: Project; fills: ZoneFill[] } | null = null
  private frame = 0
  private tween: Tween | null = null
  // Exploded view (explodeLayers.ts): how far apart the layers sit (0 collapsed, 1 fully apart), which ones (if any) are
  // isolated (every layer outside the set hidden, like a mixing console's solo buttons - more than one can be on at once),
  // which are hidden by their own eye toggle, and the selected net's highlight geometry.
  private explode = 0
  private explodeTween: { from: number; to: number; start: number } | null = null
  private isolatedLayers = new Set<ExplodeLayerId>()
  private hiddenLayers = new Set<ExplodeLayerId>()
  // The stackup plan (explodeLayers.ts) depends only on the board, not on the explode amount or what's isolated/hidden, but
  // applyExplode reads it on every tick of the explode tween and every pixel of a slider drag: cached by the board object
  // (same reference until something about the stackup itself changes), not recomputed on every one of those.
  private planFor: Project["board"] | null = null
  private plan: ExplodeMeshPlan[] = []
  private planMaxRank = 0
  // The layers the board's default, collapsed build has no mesh for (every dielectric, every inner copper layer):
  // built once, the first time the exploded view is actually used on a board (`ensureExplodedStack`), and cached by
  // the board and fills it was built from, so a board nobody explodes never pays for it.
  private explodedStack: ExplodedStackBuild | null = null
  private explodedStackFor: { board: Project["board"]; fills: ZoneFill[] } | null = null
  // The exploded view's X-ray look: mask-top, mask-bottom, copper-top and copper-bottom swap from their real materials to
  // one warm gold tone while the stack is shown pulled apart (`applyExplode`'s `breakdown`), reusing the board's own
  // textures so the silkscreen and copper pattern still read, just tinted. Built once per board build (`xrayFor`, keyed by
  // the `BoardBuild` itself, which is fresh every rebuild) and disposed with it.
  private xray: { maskTop: THREE.Material; maskBottom: THREE.Material; copper: THREE.Material } | null = null
  private xrayFor: BoardBuild | null = null
  private highlightNet: NetHighlightInput | null = null
  private highlightGroup = new THREE.Group()
  private highlightMaterial = new THREE.MeshBasicMaterial({ color: "#6f97ff", toneMapped: false })
  private observer: ResizeObserver
  private cube: ViewCube | null = null
  private raycaster = new THREE.Raycaster()
  private downAt: { x: number; y: number } | null = null
  private reducedMotion = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

  /** Called with a component id when a part is clicked, null for empty space. */
  onPickPart: ((id: string | null) => void) | null = null
  /** Called whenever the model files' progress changes. */
  onModelStatus: ((status: ModelStatus) => void) | null = null
  /** Called when a big board starts being made in the worker, and when it is done. */
  onBoardBuilding: ((building: boolean) => void) | null = null
  /** Called once, when the first frame with the board in it is drawn. */
  onFirstBoard: (() => void) | null = null

  constructor(
    private host: HTMLElement,
    cubeHost: HTMLElement | null,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.toneMapping = THREE.NeutralToneMapping
    this.renderer.toneMappingExposure = 1.08
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    const canvas = this.renderer.domElement
    canvas.style.display = "block"
    canvas.style.width = "100%"
    canvas.style.height = "100%"
    canvas.style.touchAction = "none"
    host.appendChild(canvas)

    this.envTexture = createStudioEnvironment(this.renderer)
    this.scene.environment = this.envTexture
    this.scene.environmentIntensity = 1

    this.scene.add(new THREE.HemisphereLight("#f4f1ff", "#2a2633", 0.35))
    this.key = new THREE.DirectionalLight("#fff6ea", 2.1)
    this.key.castShadow = true
    this.key.shadow.mapSize.set(2048, 2048)
    this.key.shadow.radius = 5
    this.key.shadow.bias = -0.0004
    this.key.shadow.normalBias = 0.02
    this.scene.add(this.key, this.key.target)
    const rim = new THREE.DirectionalLight("#dfe6ff", 0.55)
    rim.position.set(0.7, 1.1, 0.6)
    // Lights only faces pointing down, i.e. the underside in bottom views.
    const under = new THREE.DirectionalLight("#f3f0ff", 1.5)
    under.position.set(-0.3, -0.6, -1)
    this.scene.add(rim, under)
    this.scene.add(this.content)
    this.highlightGroup.name = "net-highlight"
    this.content.add(this.highlightGroup)

    // Board lies in the XY plane with Z up, matching PCB coordinates.
    this.camera.up.set(0, 0, 1)
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.12
    this.controls.screenSpacePanning = true
    this.controls.zoomToCursor = true
    this.controls.rotateSpeed = 0.8
    this.controls.addEventListener("change", this.requestRender)
    this.controls.addEventListener("start", () => {
      this.tween = null
      this.requestRender()
    })

    if (cubeHost) {
      this.cube = new ViewCube(
        cubeHost,
        (dir) => this.viewDirection(dir),
        (dx, dy) => this.orbitBy(dx, dy),
      )
    }

    canvas.addEventListener("pointerdown", this.onPointerDown)
    canvas.addEventListener("pointerup", this.onPointerUp)

    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    if (cubeHost) this.observer.observe(cubeHost)
    this.resize()

    // A model file read anywhere on the page (another view, an export) is one this board may use.
    this.stopModels = modelLibrary.subscribe(() => {
      if (!this.modelsFrame && !this.disposed) this.modelsFrame = requestAnimationFrame(this.refreshModels)
    })
  }

  get maxAnisotropy() {
    return this.renderer.capabilities.getMaxAnisotropy()
  }

  /** Rebuild what changed. Returns the number of parts on the board. */
  setProject(project: Project | null, fills: ZoneFill[]): number {
    if (!project) {
      // A board still being made is not shown.
      this.boardAsked++
      this.stopBuilding()
      this.clearBoard()
      this.clearExplodedStack()
      this.clearXray()
      this.clearParts()
      this.last = null
      this.requestRender()
      return 0
    }
    const prev = this.last
    const b = project.board
    const pb = prev?.project.board
    const partsChanged =
      !prev || !this.parts || prev.project.components !== project.components || prev.project.models !== project.models || pb?.thickness !== b.thickness
    const boardChanged =
      !prev ||
      // A board still being made in the worker is the one asked for.
      !(this.board || this.building) ||
      partsChanged ||
      prev.project.traces !== project.traces ||
      prev.project.vias !== project.vias ||
      prev.project.texts !== project.texts ||
      prev.project.graphics !== project.graphics ||
      prev.project.properties !== project.properties ||
      prev.project.board !== project.board ||
      // Mask expansion and tented vias change what the board shows.
      prev.project.rules !== project.rules ||
      prev.fills !== fills
    this.last = { project, fills }

    if (boardChanged) this.buildBoard(project, fills)
    if (partsChanged) this.rebuildParts(project)

    this.boardRect = { x: b.x, y: b.y, width: b.width, height: b.height }
    setContactShadowBoard(this.shared.contact, b)
    this.updateBounds()
    this.updateFloor(project)
    this.fitShadow()

    const key = `${b.width}x${b.height}@${b.x},${b.y}`
    if (key !== this.fitKey) {
      const first = this.fitKey === ""
      this.fitKey = key
      this.view("home", !first)
    }
    // Once the floor and its shadow are in too, so every shader the next frame needs is among those compiled.
    if (boardChanged || partsChanged) this.compileFirst()
    this.requestRender()
    return this.board?.placedCount ?? 0
  }

  /**
   * The scene's worker for big boards, and the build it is making: a newer build, or the scene's end, stops it (and ends the worker, whose next
   * build starts another), so no build that will not be shown is waited for, an edit's or that of a view closed at once (React's development
   * mode opens each view twice).
   */
  private builder: Worker | null = null
  private building: { ask: number; done: (reply: BoardBuildReply | null) => void } | null = null
  /** The build to wait for (`boardReady`), and the builds asked for, counted. */
  private boardBuilding: Promise<void> | null = null
  private boardAsked = 0

  private boardWorker(): Worker | null {
    if (this.builder || workersOff || typeof Worker !== "function" || typeof OffscreenCanvas !== "function") return this.builder
    try {
      const worker = new Worker(new URL("./boardBuild.worker.ts", import.meta.url), { type: "module" })
      worker.onmessage = (e: MessageEvent<BoardBuildReply>) => {
        if (this.building?.ask === e.data.job) this.building.done(e.data)
        else if ("shapes" in e.data) disposeShapes(shapesFrom(e.data.shapes))
      }
      // What it was making is made on the page. Handled, so not also reported to the page as uncaught.
      worker.onerror = worker.onmessageerror = (e: Event) => {
        e.preventDefault()
        workersOff = true
        const build = this.building
        this.building = null
        worker.terminate()
        this.builder = null
        build?.done({ job: build.ask, error: "The 3D board's worker stopped." })
      }
      this.builder = worker
    } catch {
      workersOff = true
    }
    return this.builder
  }

  private stopBuilding() {
    const build = this.building
    if (!build) return
    this.building = null
    this.builder?.terminate()
    this.builder = null
    build.done(null)
    this.onBoardBuilding?.(false)
  }

  /** Make the board's meshes, a big board's shapes in the worker: the board shown stays until they come, and on the page if the worker fails. */
  private buildBoard(project: Project, fills: ZoneFill[]) {
    const ask = ++this.boardAsked
    this.stopBuilding()
    const worker = bigBoard(project) ? this.boardWorker() : null
    if (!worker) return this.showBoard(project, boardShapes(project, fills), false)
    const reply = new Promise<BoardBuildReply | null>((done) => (this.building = { ask, done }))
    try {
      const packed = packFills(fills)
      worker.postMessage({ job: ask, file: projectFileOf(project), fills: packed } satisfies BoardBuildRequest, [packed.polygons.buffer, packed.rings.buffer, packed.points.buffer, packed.xy.buffer])
    } catch {
      this.building = null
      return this.showBoard(project, boardShapes(project, fills), false)
    }
    const shown: Promise<void> = reply.then((r) => {
      if (this.boardBuilding === shown) this.boardBuilding = null
      // Stopped (null), or a newer build asked for.
      if (!r || ask !== this.boardAsked || this.disposed) return
      this.building = null
      // A worker that could not make it is not asked again: the page makes it, now and after.
      if (!("shapes" in r)) workersOff = true
      try {
        this.showBoard(project, "shapes" in r ? shapesFrom(r.shapes) : boardShapes(project, fills), true)
      } finally {
        this.onBoardBuilding?.(false)
      }
    })
    this.boardBuilding = shown
    this.onBoardBuilding?.(true)
  }

  /** Put a board's meshes in the scene; when they come after `setProject` (`later`), frame its bounds and shadow and compile its shaders again. */
  private showBoard(project: Project, shapes: BoardShapes, later: boolean) {
    this.clearBoard()
    this.board = assembleBoard(project, shapes, this.shared, this.maxAnisotropy)
    this.content.add(this.board.group)
    // A fresh build is already collapsed, every layer visible in its real material - exactly what applyExplode would set it
    // to anyway, when nothing exploded-related is active. Only worth redoing when it isn't, so a board nobody explodes never
    // pays for it on every rebuild (AGENTS.md's "Big-board speed"); every other call to applyExplode (setExplode,
    // setLayerIsolated, setLayerHidden, the explode tween) is a deliberate state change, not a rebuild, and always runs.
    if (this.explode !== 0 || this.isolatedLayers.size > 0 || this.hiddenLayers.size > 0 || this.highlightNet) this.applyExplode()
    if (!later) return
    this.updateBounds()
    this.updateFloor(project)
    this.fitShadow()
    this.compileFirst()
    this.requestRender()
  }

  /** Resolves once the board asked for last is in the scene: at once, but for a big board, which is made in the worker. */
  async boardReady() {
    while (this.boardBuilding) await this.boardBuilding
  }

  /** Wait, at most `ms`, for the board's model files to be read, and draw them: for a picture taken at once. */
  async modelsReady(ms: number) {
    const project = this.last?.project
    if (!project) return
    const models = new Map<string, Model3D>()
    for (const c of placedComponents(project)) {
      const m = componentModel(project, c)
      if (m) models.set(`${m.source}:${m.id}`, m)
    }
    if (!models.size) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.allSettled([...models.values()].map((m) => modelLibrary.load(m))), new Promise((r) => (timer = setTimeout(r, ms)))])
    clearTimeout(timer)
    if (this.modelsFrame) cancelAnimationFrame(this.modelsFrame)
    this.refreshModels()
  }

  /** Try model files that failed again. */
  retryModels() {
    modelLibrary.retryFailed()
    if (!this.last) return
    this.rebuildParts(this.last.project)
    this.afterPartsChanged(this.last.project)
  }

  /** A component's model, placed, when it has one and its file is read; asks for the file when it isn't. */
  private placedModel = (project: Project, c: ComponentInstance): THREE.Group | null => {
    const model = componentModel(project, c)
    if (!model) return null
    const object = modelLibrary.peek(model)
    if (object) return placeModel(model, object, c.footprint)
    modelLibrary.request(model)
    return null
  }

  private modelReady(project: Project, c: ComponentInstance): boolean {
    const model = componentModel(project, c)
    return !!model && !!modelLibrary.peek(model)
  }

  private rebuildParts(project: Project) {
    this.clearParts()
    this.parts = buildParts(project, (c) => this.placedModel(project, c), this.shared)
    this.parts.visible = this.partsVisible
    this.content.add(this.parts)
    this.updateSelectionBox()
    this.reportModels(project)
  }

  /** Every placed holder, across both the top and bottom side's subgroup (`buildParts` in buildBoard.ts splits them so the
   * exploded view can move a side's parts with its own outermost layer). */
  private partHolders(): THREE.Object3D[] {
    return this.parts ? this.parts.children.flatMap((g) => g.children) : []
  }

  /** Add the models whose files have been read since the parts were built, and drop any forgotten (retried), without rebuilding the rest. */
  private refreshModels = () => {
    this.modelsFrame = 0
    const project = this.last?.project
    if (!project || !this.parts || this.disposed) return
    const held = new Map(this.partHolders().map((h) => [h.userData.componentId as string, h]))
    let changed = false
    for (const c of placedComponents(project)) {
      const holder = held.get(c.id)
      if (holder && !this.modelReady(project, c)) {
        holder.removeFromParent()
        disposeGeometries(holder)
        changed = true
      } else if (!holder) {
        const model = this.placedModel(project, c)
        if (!model) continue
        const side = this.parts.getObjectByName(c.pcb.side === "bottom" ? PARTS_BOTTOM_MESH : PARTS_TOP_MESH)
        side?.add(partModel(project, c, model, this.shared))
        changed = true
      }
    }
    this.reportModels(project)
    if (!changed) return
    this.afterPartsChanged(project)
  }

  private afterPartsChanged(project: Project) {
    this.updateSelectionBox()
    this.updateBounds()
    this.updateFloor(project)
    this.fitShadow()
    this.requestRender()
  }

  private reportModels(project: Project) {
    if (!this.onModelStatus) return
    const seen = new Map<string, Model3D>()
    const missing: string[] = []
    for (const c of placedComponents(project)) {
      const m = componentModel(project, c)
      if (m) seen.set(`${m.source}:${m.id}`, m)
      else missing.push(c.ref)
    }
    const status: ModelStatus = { total: seen.size, loading: 0, failed: [], missing: missing.sort(naturalCompare) }
    for (const m of seen.values()) {
      const state = modelLibrary.state(m)
      if (state === "loading" || state === "idle") status.loading++
      else if (state === "failed") status.failed.push({ name: m.name, error: modelLibrary.error(m) ?? "" })
    }
    this.onModelStatus(status)
  }

  setPartsVisible(visible: boolean) {
    this.partsVisible = visible
    if (this.parts) this.parts.visible = visible
    if (this.selectionBox) this.selectionBox.visible = visible
    this.updateBounds()
    this.fitShadow()
    this.requestRender()
  }

  setExplode(amount: number, animate = true) {
    const clamped = Math.max(0, Math.min(1, amount))
    if (!animate || this.reducedMotion) {
      this.explode = clamped
      this.explodeTween = null
      this.applyExplode()
      this.requestRender()
      return
    }
    if (clamped === this.explode && !this.explodeTween) return
    this.explodeTween = { from: this.explode, to: clamped, start: performance.now() }
    this.requestRender()
  }

  /** Isolate (or stop isolating) a layer - like a mixing console's solo buttons, each toggles on its own, and with any on
   * every layer outside the isolated set is hidden; with none, every layer shows (its own eye toggle aside). Leaves the
   * camera exactly where the user has it - clicking isolate flew the camera to frame the layer until a user flagged it as
   * an unwanted auto view change, so only the hover preview (`previewLayer`) still moves the camera now. */
  setLayerIsolated(id: ExplodeLayerId, isolated: boolean) {
    if (isolated) this.isolatedLayers.add(id)
    else this.isolatedLayers.delete(id)
    this.applyExplode()
    this.requestRender()
  }

  /** Show every layer again, clearing the whole isolated set at once - Collapse, Explode and closing the panel all mean
   * "show the whole stack", not just the explode amount landing back at zero. */
  clearIsolatedLayers() {
    if (this.isolatedLayers.size === 0) return
    this.isolatedLayers.clear()
    this.applyExplode()
    this.requestRender()
  }

  /** A stackup row's mesh, wherever it lives: the board's own default build, the lazily-built dielectric/inner-copper
   * breakdown, or (for a side's components) the parts group - in that order, since a name never lives in more than one.
   * `lazy` says whether it came from the breakdown, which only shows once the stack is actually pulled apart or isolated
   * (`applyExplode`'s own use of this, which needs to tell the two apart to decide visibility). */
  private resolveMesh(meshName: string): { mesh: THREE.Object3D | undefined; lazy: boolean } {
    const own = this.board?.group.getObjectByName(meshName)
    if (own) return { mesh: own, lazy: false }
    const lazy = this.explodedStack?.group.getObjectByName(meshName)
    if (lazy) return { mesh: lazy, lazy: true }
    return { mesh: this.parts?.getObjectByName(meshName), lazy: false }
  }

  private meshFor(meshName: string): THREE.Object3D | undefined {
    return this.resolveMesh(meshName).mesh
  }

  setLayerHidden(id: ExplodeLayerId, hidden: boolean) {
    if (hidden) this.hiddenLayers.add(id)
    else this.hiddenLayers.delete(id)
    this.applyExplode()
    this.requestRender()
  }

  /**
   * Build the exploded view's dielectric and inner-copper layers for the board now shown, if they haven't been already (or
   * refresh them, if the board or its fills changed since): called from `applyExplode` only while the breakdown is actually
   * shown (exploded past a hair, or a layer of its own isolated), so a board nobody explodes never pays for it, and a board
   * edited while it IS shown stays in step rather than going stale or disappearing.
   */
  private ensureExplodedStack() {
    const last = this.last
    if (!last) return
    if (this.explodedStackFor?.board === last.project.board && this.explodedStackFor.fills === last.fills) return
    if (this.explodedStack) {
      this.content.remove(this.explodedStack.group)
      this.explodedStack.dispose()
      this.explodedStack = null
    }
    this.explodedStack = buildExplodedStack(last.project, last.fills, this.maxAnisotropy)
    this.explodedStackFor = { board: last.project.board, fills: last.fills }
    this.content.add(this.explodedStack.group)
  }

  /** Drop the exploded view's lazily-built layers outright: the project is gone, or the scene is (`clearBoard`'s own callers). */
  private clearExplodedStack() {
    if (!this.explodedStack) return
    this.content.remove(this.explodedStack.group)
    this.explodedStack.dispose()
    this.explodedStack = null
    this.explodedStackFor = null
  }

  /** Build the exploded view's X-ray materials for the board now shown, if they haven't been already: mask-top and
   * mask-bottom keep their real albedo texture (so the silkscreen and copper pattern still read) tinted gold, and copper-top
   * and copper-bottom take a plain gold material of their own, so swapping to them never mutates `shared.pad`, which every
   * board's copper-top and copper-bottom (and the next board built) share. */
  private ensureXrayMaterials() {
    const board = this.board
    if (!board || this.xrayFor === board) return
    this.clearXray()
    // Pulling a layer away from the stack (or isolating it) exposes its back, which the board's own flat-plane materials
    // never render (they're only ever seen from the one side a collapsed board shows): double-sided here, same as the
    // lazily-built inner-copper plane in explodeStack.ts, or a layer orbited from behind just disappears.
    const tint = (map: THREE.Texture) =>
      new THREE.MeshStandardMaterial({ map, color: EXPLODE_XRAY_COLOR, roughness: 0.55, metalness: 0.12, side: THREE.DoubleSide })
    this.xray = {
      maskTop: tint(board.textures.top.albedo),
      maskBottom: tint(board.textures.bottom.albedo),
      copper: new THREE.MeshStandardMaterial({ color: EXPLODE_XRAY_COLOR, roughness: 0.3, metalness: 0.3, side: THREE.DoubleSide }),
    }
    this.xrayFor = board
  }

  private clearXray() {
    if (!this.xray) return
    this.xray.maskTop.dispose()
    this.xray.maskBottom.dispose()
    this.xray.copper.dispose()
    this.xray = null
    this.xrayFor = null
  }

  /** Light a net's traces and vias at their layers' current Z; null clears it. */
  setHighlightNet(copper: NetHighlightInput | null) {
    this.highlightNet = copper
    this.rebuildHighlight()
    this.requestRender()
  }

  /**
   * Move every stackup layer's mesh to its exploded position, show or hide it, and rebuild the net highlight to match. The
   * board's own meshes (mask-top, copper-top, copper-bottom, mask-bottom) and, once built, the lazy dielectric and inner-copper
   * ones (`ensureExplodedStack`) all move by the same plan (`explodeStackPlan` in explodeLayers.ts), so an eight-layer board's
   * stack pulls apart exactly as a two-layer board's does, just with more, thinner steps.
   */
  private applyExplode() {
    const group = this.board?.group
    const project = this.last?.project
    if (!group || !project) return
    const gap = Math.max(6, project.board.thickness * 3) * this.explode
    if (this.planFor !== project.board) {
      this.plan = explodeStackPlan(explodeLayers(project.board), project.board.thickness)
      this.planMaxRank = this.plan.reduce((m, p) => Math.max(m, p.rank), 0)
      this.planFor = project.board
    }
    const plan = this.plan
    const maxRank = this.planMaxRank
    // How far the outermost rank (and a side's parts, past it) sits from centre right now - also what decides whether the
    // stack has pulled down far enough to need the floor out of its way (below).
    const spread = gap * explodeOffset(maxRank, maxRank)
    const visible = (id: ExplodeLayerId) => !this.hiddenLayers.has(id) && (this.isolatedLayers.size === 0 || this.isolatedLayers.has(id))
    // The per-layer breakdown (the solid "substrate" block split into its real dielectrics and inner copper) only shows once
    // the user actually pulls the stack apart or isolates one of those layers; collapsed and untouched, the board renders
    // exactly as it always has, "substrate" included, whether or not the breakdown has ever been built. Building it is kept
    // to this one gate, so a board nobody explodes never pays for it, however often it's otherwise edited or redrawn.
    const breakdown = this.explode >= 0.04 || this.isolatedLayers.size > 0
    if (breakdown) {
      this.ensureExplodedStack()
      this.ensureXrayMaterials()
    }
    // The studio floor rests at a Z fixed when the board last rebuilt (`updateFloor`), just under the collapsed geometry's
    // own lowest point, and never chases the spread itself. Hidden only once the stack's own lowest reach (-spread) would
    // cross that fixed Z - not at the same early `breakdown` gate the X-ray look and lazy layers use, which fires at a bare
    // 4% pulled apart, long before the stack is anywhere near the ground on any board this was tried on; hiding it that
    // early popped the floor away almost as soon as the slider moved, for most of the drag with nothing yet to hide it from.
    if (this.floor) this.floor.group.visible = -spread > this.floorZ
    for (const p of plan) {
      const { mesh, lazy } = this.resolveMesh(p.meshName)
      if (!mesh) continue
      mesh.position.z = gap * explodeOffset(p.rank, maxRank)
      mesh.visible = lazy ? breakdown && visible(p.meshName) : visible(p.meshName)
    }
    // A part sits on its side's face, so it travels exactly as far as that face's own outermost layer (rank ±maxRank, the
    // silkscreen) - not fixed in place while the stack pulls out from under it, which read as the part floating free of its
    // own side, or, on the far side, as the layers passing a part that never moved poking straight through them. A side's
    // parts are also their own stackup row now (`PARTS_TOP_MESH`/`PARTS_BOTTOM_MESH`, outside this `plan`: explodeStackPlan
    // skips them so they don't compress every physical layer's spread), so they isolate and hide the same way any layer does.
    const partsTop = this.parts?.getObjectByName(PARTS_TOP_MESH)
    const partsBottom = this.parts?.getObjectByName(PARTS_BOTTOM_MESH)
    if (partsTop) {
      partsTop.position.z = spread
      partsTop.visible = visible(PARTS_TOP_MESH)
    }
    if (partsBottom) {
      partsBottom.position.z = -spread
      partsBottom.visible = visible(PARTS_BOTTOM_MESH)
    }
    // mask-top, mask-bottom and the exposed copper go X-ray gold with the rest of the stack once it's shown pulled apart or a
    // layer isolated, their real materials back the moment it's collapsed and whole again (the X-ray look is the exploded
    // view's own, not the board's).
    const board = this.board!
    const maskTop = group.getObjectByName(MASK_TOP_MESH) as THREE.Mesh | undefined
    const maskBottom = group.getObjectByName(MASK_BOTTOM_MESH) as THREE.Mesh | undefined
    const copperTop = group.getObjectByName(COPPER_TOP_MESH) as THREE.Mesh | undefined
    const copperBottom = group.getObjectByName(COPPER_BOTTOM_MESH) as THREE.Mesh | undefined
    const copperMaterial = breakdown && this.xray ? this.xray.copper : this.shared.pad[finishMetal(boardFinish(project.board))]
    if (maskTop) maskTop.material = breakdown && this.xray ? this.xray.maskTop : board.faceMaterials.top
    if (maskBottom) maskBottom.material = breakdown && this.xray ? this.xray.maskBottom : board.faceMaterials.bottom
    if (copperTop) copperTop.material = copperMaterial
    if (copperBottom) copperBottom.material = copperMaterial
    // The board's own outer edge and cutouts stay visible like a bare board, hidden only the way the whole stack already was
    // (pulled apart or a layer isolated) - hiding a layer by hand never takes it down, or hiding "Top mask" left nothing of the
    // board on screen at all, just the exposed copper and barrels floating with no board under them.
    const substrate = group.getObjectByName("substrate")
    if (substrate) substrate.visible = !breakdown
    // A drilled hole's own wall is a different story: its top and bottom faces never draw (mask or copper always covers them,
    // flush - "hidden" in buildBoard.ts), on the assumption that one of those two is always there to cover it. Hiding both by
    // hand breaks that: the hole's bare wall pokes through with nothing solid around its opening, which reads as a stray fleck
    // rather than a hole in a board. It's split into its own mesh (`substrate-holes`, buildBoard.ts) so hiding it doesn't take
    // the board's own edge down with it - hide it once any layer is, same as it already does once the stack is pulled apart or
    // a layer isolated.
    const substrateHoles = group.getObjectByName("substrate-holes")
    if (substrateHoles) substrateHoles.visible = !breakdown && this.hiddenLayers.size === 0
    // The plated barrels and tented vias' plugs span the whole stack, so pulling it apart stretches them into the long rods
    // that tie the layers together, rather than fading them out: both meshes are built centred on the board's own mid-plane
    // (buildBoard.ts), so scaling the whole mesh along Z keeps every via centred and just carries its ends out to meet
    // whatever the outermost layer's current spread is. A barrel's plating and a tent's cap still belong to the copper and
    // mask layers they connect, which aren't in this `plan` loop to hide with - hiding any layer by hand, or isolating one,
    // still takes them down with it (the "ghost" dots of a fully hidden stack otherwise).
    const showConnectors = this.isolatedLayers.size === 0 && this.hiddenLayers.size === 0
    const halfThickness = project.board.thickness / 2
    const stretch = halfThickness > 0 ? (halfThickness + spread) / halfThickness : 1
    const barrels = group.getObjectByName("barrels")
    const tents = group.getObjectByName("via-tents")
    if (barrels) {
      barrels.visible = showConnectors
      barrels.scale.z = stretch
    }
    if (tents) {
      tents.visible = showConnectors
      tents.scale.z = stretch
    }
    this.rebuildHighlight()
  }

  private clearHighlight() {
    for (const child of [...this.highlightGroup.children]) {
      this.highlightGroup.remove(child)
      disposeGeometries(child)
    }
  }

  /** A copper layer's current world Z, read from its mesh's own extreme (the outer face for the outer two, the middle for a
   * flat inner-layer plane); undefined while that layer is hidden or has no mesh (not yet built, or isolate hides it). */
  private copperLayerZ(layer: CopperLayer): number | undefined {
    if (!this.board) return undefined
    const meshName = layer === "top" ? COPPER_TOP_MESH : layer === "bottom" ? COPPER_BOTTOM_MESH : kicadLayerName(layer)
    const mesh = this.meshFor(meshName) as THREE.Mesh | undefined
    if (!mesh?.visible) return undefined
    const box = new THREE.Box3().setFromObject(mesh)
    if (layer === "top") return box.max.z
    if (layer === "bottom") return box.min.z
    return (box.max.z + box.min.z) / 2
  }

  private rebuildHighlight() {
    this.clearHighlight()
    const copper = this.highlightNet
    const project = this.last?.project
    if (!copper || !project || !this.board) return
    const layerZ = new Map<CopperLayer, number>()
    for (const layer of copperLayers(project.board)) {
      const z = this.copperLayerZ(layer)
      if (z !== undefined) layerZ.set(layer, z)
    }
    if (!layerZ.size) return
    const { traces: traceGeom, vias: viaGeom } = netHighlightGeometry(project.board, copper, layerZ)
    if (traceGeom) this.highlightGroup.add(new THREE.Mesh(traceGeom, this.highlightMaterial))
    if (viaGeom) this.highlightGroup.add(new THREE.Mesh(viaGeom, this.highlightMaterial))
  }

  /**
   * Switches the lighting rig between the working view and the picture.
   *
   * The editor's view is deliberately plain (see `studioEnvironment.ts`): a
   * dark room, neutral tone mapping, nothing that would flatter a board whose
   * mask or silkscreen the user is judging. A marketing still wants the
   * opposite — gold pads need something bright to mirror, and filmic tone
   * mapping holds a highlight instead of clipping it to white.
   *
   * It is a method rather than a constructor option because the capture script
   * drives the editor itself: it opens a real project, waits for the board, and
   * then calls `window.__board3d.setRenderPreset("hero")`. Nothing in the
   * editor's own UI calls it.
   */
  setRenderPreset(preset: EnvironmentPreset) {
    if (preset === this.renderPreset) return
    this.renderPreset = preset
    this.envTexture.dispose()
    this.envTexture = createStudioEnvironment(this.renderer, preset)
    this.scene.environment = this.envTexture
    const hero = preset === "hero"
    this.scene.environmentIntensity = hero ? 1.25 : 1
    this.renderer.toneMapping = hero ? THREE.ACESFilmicToneMapping : THREE.NeutralToneMapping
    this.renderer.toneMappingExposure = hero ? 1.35 : 1.08
    this.requestRender()
  }

  setGridVisible(visible: boolean) {
    this.gridVisible = visible
    if (this.floor) {
      this.floor.group.children.forEach((c) => {
        if (c.name !== "shadow-catcher") c.visible = visible
      })
    }
    this.requestRender()
  }

  setSelected(componentId: string | null) {
    if (componentId === this.selectedId) return
    this.selectedId = componentId
    this.updateSelectionBox()
    this.requestRender()
  }

  private updateSelectionBox() {
    if (this.selectionBox) {
      this.scene.remove(this.selectionBox)
      this.selectionBox.geometry.dispose()
      ;(this.selectionBox.material as THREE.Material).dispose()
      this.selectionBox = null
    }
    if (!this.selectedId || !this.parts) return
    const holder = this.partHolders().find((c) => c.userData.componentId === this.selectedId)
    const box = holder ? partBox(holder) : this.courtyardBox(this.selectedId)
    if (!box || box.isEmpty()) return
    box.expandByScalar(0.25)
    this.selectionBox = new THREE.Box3Helper(box, new THREE.Color("#6f97ff"))
    ;(this.selectionBox.material as THREE.LineBasicMaterial).depthTest = false
    this.selectionBox.renderOrder = 10
    this.selectionBox.visible = this.partsVisible
    this.scene.add(this.selectionBox)
  }

  /** A part with no model is marked by its courtyard, flat on the side of the board it is on. */
  private courtyardBox(componentId: string): THREE.Box3 | null {
    const project = this.last?.project
    const c = project && placedComponents(project).find((p) => p.id === componentId)
    const b = c && pcbCourtyard(c)
    if (!project || !c || !b) return null
    const z = (c.pcb.side === "bottom" ? -1 : 1) * (project.board.thickness / 2)
    return new THREE.Box3(new THREE.Vector3(b.minX, b.minY, z), new THREE.Vector3(b.maxX, b.maxY, z))
  }

  private clearBoard() {
    this.clearHighlight()
    if (!this.board) return
    this.content.remove(this.board.group)
    disposeGeometries(this.board.group)
    this.board.textures.dispose()
    for (const m of Object.values(this.board.faceMaterials)) m.dispose()
    this.board = null
    // The X-ray materials (`ensureXrayMaterials`) are built from this board's own textures and keyed to it: they go stale
    // the moment it does, rather than lingering, disposed-texture and all, until the exploded view happens to touch them again.
    this.clearXray()
  }

  private clearParts() {
    if (!this.parts) return
    this.content.remove(this.parts)
    disposeGeometries(this.parts)
    this.parts = null
  }

  private updateBounds() {
    this.bounds = frameBox(this.board?.group ?? null, this.parts && this.partsVisible ? this.parts : null, this.boardRect)
  }

  private updateFloor(project: Project) {
    const b = project.board
    // Rest the floor just under the lowest geometry (through-hole leads, bottom-side parts).
    const all = new THREE.Box3()
    if (this.board) all.expandByObject(this.board.group)
    if (this.parts) all.expandByObject(this.parts)
    const z = Math.round((Math.min(all.isEmpty() ? -b.thickness / 2 : all.min.z, -b.thickness / 2) - 0.6) * 10) / 10
    this.floorZ = z
    const key = `${b.x},${b.y},${b.width},${b.height},${z}`
    if (key === this.floorKey && this.floor) return
    this.floorKey = key
    if (this.floor) {
      this.scene.remove(this.floor.group)
      this.floor.dispose()
    }
    this.floor = new StudioFloor({
      minX: b.x - b.width / 2,
      maxX: b.x + b.width / 2,
      minY: b.y - b.height / 2,
      maxY: b.y + b.height / 2,
      z,
    })
    this.scene.add(this.floor.group)
    this.setGridVisible(this.gridVisible)
  }

  /** Fit the key light's shadow frustum tightly around the board and its parts. */
  private fitShadow() {
    const sphere = this.bounds.getBoundingSphere(new THREE.Sphere())
    const r = Math.max(sphere.radius, 5)
    const c = sphere.center
    this.key.position.copy(c).addScaledVector(KEY_DIR, r * 4)
    this.key.target.position.copy(c)
    this.key.target.updateMatrixWorld()
    const cam = this.key.shadow.camera
    // Include the floor shadow cast by the board, which lands down-light of the board.
    const s = r * 1.35
    cam.left = -s
    cam.right = s
    cam.top = s
    cam.bottom = -s
    cam.near = r * 0.5
    cam.far = r * 8
    cam.updateProjectionMatrix()
    this.key.shadow.needsUpdate = true
  }

  /** How far back the camera must sit to frame `box`, at its own field of view. */
  private fitDistanceOf(box: THREE.Box3): number {
    const size = box.getSize(new THREE.Vector3())
    const radius = Math.max(0.5 * Math.hypot(size.x, size.y, size.z), FIT_MIN_RADIUS)
    const vFov = THREE.MathUtils.degToRad(FOV)
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect)
    return (radius / Math.sin(Math.min(vFov, hFov) / 2)) * FIT_MARGIN
  }

  private fitDistance(): number {
    return this.fitDistanceOf(this.bounds)
  }

  view(preset: CameraPreset, animate = true) {
    if (preset === "top") this.viewDirection(new THREE.Vector3(0, 0, 1), animate, true)
    else if (preset === "bottom") this.viewDirection(new THREE.Vector3(0, 0, -1), animate, true)
    else this.viewDirection(new THREE.Vector3(...HOME_DIR), animate, true)
  }

  /**
   * Look at the board from `dir` (pointing from the board towards the camera). Framing is never sticky: this only sets
   * where the camera starts, and the orbit controls are free the moment it lands, exactly as any other call here.
   */
  viewDirection(dir: THREE.Vector3, animate = true, refit = false) {
    const center = this.bounds.getCenter(new THREE.Vector3())
    const target = refit ? center : this.controls.target.clone()
    const dist = refit ? this.fitDistance() : Math.max(this.camera.position.distanceTo(this.controls.target), this.fitDistance() * 0.3)
    const d = dir.clone().normalize()
    // Straight down/up is a pole for z-up orbiting; nudge so the board's north stays up.
    if (Math.abs(d.z) > 0.9995) d.set(0, d.z > 0 ? -0.002 : 0.002, Math.sign(d.z)).normalize()
    const pos = target.clone().addScaledVector(d, dist)
    this.camera.near = Math.max(0.05, dist / 300)
    this.camera.far = dist * 40
    this.camera.updateProjectionMatrix()
    this.controls.minDistance = Math.max(2, this.fitDistance() * 0.06)
    this.controls.maxDistance = this.fitDistance() * 6

    if (!animate || this.reducedMotion) {
      this.tween = null
      this.camera.position.copy(pos)
      this.controls.target.copy(target)
      this.controls.update()
      this.requestRender()
      return
    }
    // Swing around the target rather than cutting through it.
    const fromOffset = this.camera.position.clone().sub(this.controls.target)
    const fromDir = fromOffset.clone().normalize()
    this.tween = {
      fromDir,
      rotation: new THREE.Quaternion().setFromUnitVectors(fromDir, d),
      fromDist: fromOffset.length(),
      toDist: dist,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
      start: performance.now(),
    }
    this.requestRender()
  }

  /** Place the camera explicitly (automation and tests). */
  lookFrom(position: [number, number, number], target: [number, number, number]) {
    this.tween = null
    this.controls.target.set(...target)
    this.camera.position.set(...position)
    this.controls.update()
    this.requestRender()
  }

  /** Orbit from a drag on the view cube (pixels). */
  private orbitBy(dx: number, dy: number) {
    this.tween = null
    const target = this.controls.target
    const offset = this.camera.position.clone().sub(target)
    const k = 0.012
    offset.applyAxisAngle(new THREE.Vector3(0, 0, 1), -dx * k)
    const right = new THREE.Vector3().crossVectors(offset, new THREE.Vector3(0, 0, 1)).normalize()
    const tilted = offset.clone().applyAxisAngle(right, dy * k)
    // Stop short of the poles.
    if (Math.abs(tilted.clone().normalize().z) < 0.999) offset.copy(tilted)
    this.camera.position.copy(target).add(offset)
    this.camera.lookAt(target)
    this.controls.update()
    this.requestRender()
  }

  /** Render the current view on the studio backdrop into a canvas `width` pixels wide. */
  capture(width: number): HTMLCanvasElement {
    const canvas = this.renderer.domElement
    const ratio = this.renderer.getPixelRatio()
    const cssW = canvas.clientWidth || 1
    // A hair over, so the drawing buffer's floor() lands on `width` and not one short.
    this.renderer.setPixelRatio((width + 0.01) / cssW)
    this.resize(false)
    const boxVisible = this.selectionBox?.visible ?? false
    if (this.selectionBox) this.selectionBox.visible = false
    this.renderer.render(this.scene, this.camera)
    if (this.selectionBox) this.selectionBox.visible = boxVisible
    const out = document.createElement("canvas")
    out.width = canvas.width
    out.height = canvas.height
    const ctx = out.getContext("2d")!
    paintBackdrop(ctx, out.width, out.height)
    ctx.drawImage(canvas, 0, 0)
    this.renderer.setPixelRatio(ratio)
    this.resize()
    return out
  }

  /** Render a PNG of the current view on the studio backdrop. */
  async screenshot(): Promise<Blob | null> {
    const ratio = this.renderer.getPixelRatio()
    const cssW = this.renderer.domElement.clientWidth || 1
    const scale = Math.min(4096 / (cssW * ratio), Math.max(1, 2400 / (cssW * ratio)))
    const out = this.capture(cssW * ratio * scale)
    return new Promise((resolve) => out.toBlob((b) => resolve(b), "image/png"))
  }

  private resize(render = true) {
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.cube?.resize()
    if (render) this.requestRender()
  }

  private onPointerDown = (e: PointerEvent) => {
    this.downAt = e.button === 0 ? { x: e.clientX, y: e.clientY } : null
  }

  private onPointerUp = (e: PointerEvent) => {
    const down = this.downAt
    this.downAt = null
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return
    if (!this.onPickPart) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(ndc, this.camera)
    let id: string | null = null
    if (this.parts?.visible) {
      // Raycasting doesn't skip an invisible object on its own, so with a side isolated or hidden from the Explode panel,
      // only intersect the subgroup (parts-top, parts-bottom) that's actually shown - the other's holders are still there,
      // just not drawn, and a click through them would still pick one.
      const sides = this.parts.children.filter((g) => g.visible)
      const hit = this.raycaster.intersectObjects(sides, true)[0]
      let o: THREE.Object3D | null = hit?.object ?? null
      while (o && !o.userData.componentId) o = o.parent
      id = (o?.userData.componentId as string | undefined) ?? null
    }
    this.onPickPart(id)
  }

  private disposed = false
  /** The shaders being compiled for what the scene holds now; nothing is drawn until they are (`compileFirst`). */
  private compiling: Promise<unknown> | null = null

  /**
   * Compile the shaders of what the scene holds without holding the page, then draw. The first draw of a scene compiles them on the page's
   * thread, where the graphics driver can take seconds for the board's metal and mask the first time; `compileAsync` asks the driver to compile
   * them in parallel (KHR_parallel_shader_compile) and waits without blocking. It is waited for 10 s at most: a lost context never answers, and
   * the next draw then compiles what is left as it always did.
   */
  private compileFirst() {
    const job = Promise.race([this.renderer.compileAsync(this.scene, this.camera).catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))])
    this.compiling = job
    void job.then(() => {
      if (this.compiling !== job) return
      this.compiling = null
      this.requestRender()
    })
  }

  private requestRender = () => {
    if (!this.frame && !this.disposed) this.frame = requestAnimationFrame(this.tick)
  }

  private tick = () => {
    this.frame = 0
    let active = false
    if (this.tween) {
      const t = Math.min(1, (performance.now() - this.tween.start) / TWEEN_MS)
      const e = easeInOut(t)
      const tw = this.tween
      const q = new THREE.Quaternion().slerp(tw.rotation, e)
      const dir = tw.fromDir.clone().applyQuaternion(q)
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, e)
      this.camera.position.copy(this.controls.target).addScaledVector(dir, tw.fromDist + (tw.toDist - tw.fromDist) * e)
      if (t >= 1) this.tween = null
      else active = true
    }
    if (this.explodeTween) {
      const t = Math.min(1, (performance.now() - this.explodeTween.start) / TWEEN_MS)
      const e = easeInOut(t)
      this.explode = this.explodeTween.from + (this.explodeTween.to - this.explodeTween.from) * e
      this.applyExplode()
      if (t >= 1) this.explodeTween = null
      else active = true
    }
    // update() returns true while damping is still settling.
    if (this.controls.update()) active = true
    // Drawn once the shaders are ready (`compileFirst`), which asks for a frame then.
    if (this.compiling) return
    this.renderer.render(this.scene, this.camera)
    this.cube?.sync(this.camera.quaternion)
    if (this.board && this.onFirstBoard) {
      this.onFirstBoard()
      this.onFirstBoard = null
    }
    if (active) this.requestRender()
  }

  dispose() {
    // Set first: the teardown below (clearing the selection) would otherwise schedule a frame
    // that renders with a renderer that no longer has a context.
    this.disposed = true
    this.stopBuilding()
    this.builder?.terminate()
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.modelsFrame) cancelAnimationFrame(this.modelsFrame)
    this.stopModels()
    this.observer.disconnect()
    const canvas = this.renderer.domElement
    canvas.removeEventListener("pointerdown", this.onPointerDown)
    canvas.removeEventListener("pointerup", this.onPointerUp)
    this.controls.removeEventListener("change", this.requestRender)
    this.controls.dispose()
    this.clearBoard()
    this.clearExplodedStack()
    this.clearXray()
    this.clearParts()
    this.setSelected(null)
    this.highlightMaterial.dispose()
    if (this.floor) {
      this.scene.remove(this.floor.group)
      this.floor.dispose()
    }
    this.cube?.dispose()
    disposeSharedMaterials(this.shared)
    this.envTexture.dispose()
    this.key.shadow.map?.dispose()
    this.renderer.dispose()
    // Browsers cap live WebGL contexts; release ours now rather than at garbage collection.
    this.renderer.forceContextLoss()
    canvas.remove()
  }
}

/** The CSS backdrop, painted into a 2D canvas for screenshots. */
export function paintBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const g = ctx.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.42, Math.hypot(w, h) * 0.62)
  g.addColorStop(0, BACKDROP.center)
  g.addColorStop(0.55, BACKDROP.mid)
  g.addColorStop(1, BACKDROP.edge)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h)
}
