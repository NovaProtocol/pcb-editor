import { Component, useEffect, useState, type ReactNode } from "react"
import { connectManagedAi, type ManagedAiHost } from "./ai/managedAi"
import { connectSupplierParts, type SupplierPartsSource } from "./ai/supplierParts"
import { connectWebSource, type WebSource } from "./ai/webSource"
import { connectAgents, type AgentSource } from "./ai/agents"
import { createProject } from "./model/ops"
import { ProjectFileError } from "./model/projectFile"
import { Dashboard } from "./pages/Dashboard"
import { EditorSession } from "./pages/EditorSession"
import { EditorSkeleton } from "./pages/EditorSkeleton"
import { AccountContext, type EditorAccount } from "./store/account"
import { takeSakuraHandover, useCopilot } from "./store/copilotStore"
import { connectFabQuotes, type FabQuoteSource } from "./store/fabQuotes"
import { AppUpdatesContext, type AppUpdates } from "./store/appUpdates"
import { connectFeedback, type FeedbackSink } from "./store/feedback"
import { browserModelFiles, connectModelFiles, type ModelFileStore } from "./store/modelFiles"
import { connectPartModels, type PartModelSource } from "./store/partModels"
import { connectPartsRepository, type PartsRepositorySource } from "./store/partsRepository"
import { connectDigiKeySource, type DigiKeySource } from "./store/digikey"
import type { ProjectPlace } from "./store/places"
import { browserPresence } from "./store/presence"
import { connectTips } from "./store/tips"
import { localSharing } from "./store/sharing"
import { connectAgentBridge, connectAgentBridgeProjectOpener, type AgentBridgeCapability } from "./store/agentBridge"
import { connectProjectStorage, settleSaves, useProjectStore } from "./store/projectStore"
import { browserProjectStorage, inInstalledApp, movedProjectId, moveBrowserProjects, openStoredProject, projectRecord, storageAdvice, type ProjectStorage } from "./store/storage"
import { useUi, useWorkstation, type View } from "./store/uiStore"

/** Where the host mounts the editor (`AppProps.basePath`). */
let basePath = ""

const parseRoute = () => {
  const m = window.location.pathname.slice(basePath.length).match(/^\/p\/([\w-]+)\/?$/)
  if (m) return { page: "editor" as const, id: m[1] }
  return { page: "home" as const }
}
type Route = ReturnType<typeof parseRoute>
/** The route now, kept as it was when the URL names the same page, so that page isn't loaded twice. */
const followRoute = (was: Route): Route => {
  const now = parseRoute()
  return (now.page === "editor" ? now.id : "") === (was.page === "editor" ? was.id : "") ? was : now
}

/** The mounted `App`, told of each change of page made here; the browser's back and forward are `popstate`. */
let onNavigate: (() => void) | undefined
const navigate = (path: string, { replace = false } = {}) => {
  if (replace) window.history.replaceState(null, "", path)
  else window.history.pushState(null, "", path)
  onNavigate?.()
}
const projectPath = (id: string) => `${basePath}/p/${id}`

/**
 * The view a project's address opens on, `?view=pcb` or `?view=3d`. The schematic needs none: a
 * project opens on it anyway, so its address is the bare one, though `?view=sch` says it too.
 */
const VIEWS = new Map<string, View>([["sch", "schematic"], ["schematic", "schematic"], ["pcb", "pcb"], ["3d", "3d"]])
const viewInAddress = (): View | undefined => VIEWS.get(new URLSearchParams(window.location.search).get("view") ?? "")
const viewQuery = (search: string, view: View) => {
  const query = new URLSearchParams(search)
  if (view === "schematic") query.delete("view")
  else query.set("view", view)
  const text = query.toString()
  return text ? `?${text}` : ""
}

export const openProjectRoute = (id: string) => navigate(projectPath(id))
/** A project's address in full: its link, to copy and send. */
export const projectLink = (id: string) => `${window.location.origin}${projectPath(id)}`
/** The host's projects page, when it has one (`AppProps.account`); the editor's own dashboard otherwise. */
let projectsUrl: string | undefined

/** Leave the editor for one of the host's pages once the last edits have landed: sooner, the browser would ask to stay. */
export const leaveFor = (url: string) => void settleSaves().then(() => window.location.assign(url))

export const goHome = () => {
  if (projectsUrl) leaveFor(projectsUrl)
  else navigate(basePath || "/")
}

const BackToProjects = () => (
  <button className="text-brand underline underline-offset-4" onClick={goHome}>
    Back to projects
  </button>
)

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-paper px-6 text-center">
      <p className="max-w-[48ch] text-[15px] text-ink">{children}</p>
      <BackToProjects />
    </div>
  )
}

/** A project the editor can't render (a hand-edited file, say) offers a way out, not a blank page. */
class EditorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return <Notice>This project couldn't be opened.</Notice>
  }
}

export interface AppProps {
  /** How the copilot reaches managed AI: the host's session and links. Without it the copilot asks to sign in. */
  managedAi?: ManagedAiHost
  /** Where projects are kept: the website's is the signed-in account. This browser's storage when absent. */
  storage?: ProjectStorage
  /** A request to start on, handed over from the website's hero: it opens a new project with this in Sakura's composer. */
  initialPrompt?: string
  /**
   * Supplier part data (pins and land patterns by LCSC number), which the copilot builds parts
   * from. Without it, parts are made from the copilot's memory and marked unverified.
   */
  supplierParts?: SupplierPartsSource
  /**
   * The web, for Sakura: a search, the text of a page or a PDF at a link, and a 3D model file at a
   * link (`ai/webSource.ts`). Without it Sakura's web tools say they aren't available.
   */
  web?: WebSource
  /**
   * Coding agents of the user's own (Claude Code, Codex...) on the user's computer, for a host that can run them (the
   * desktop app): Sakura's panel then sends to the one the user picks, on the user's own subscription, and its calls to
   * Sakura's tools run here (`ai/agents.ts`). Without it the panel is Sakura on managed AI.
   */
  agents?: AgentSource
  /**
   * Where the 3D model files a user adds are kept: the website's is the signed-in account. This
   * browser's IndexedDB when absent.
   */
  modelFiles?: ModelFileStore
  /**
   * Where the 3D models parts come with are fetched from: the supplier's and KiCad's, the built-in
   * parts' included. Without it those parts show only their pads. Unlike `supplierParts`, it is
   * what looking at a project takes, so a host gives it to someone signed out too.
   */
  partModels?: PartModelSource
  /**
   * The shared parts repository, for a host that keeps one (the web host's `/api/parts`): parts
   * added there are available to every project opened on the host. Without it the repository is
   * empty, as on the desktop app.
   */
  partsRepository?: PartsRepositorySource
  /**
   * The server's cached DigiKey parts and datasheets (the web host's `/api/digikey/*`). Without
   * it the Fabrication tab has no component cost section and repository rows have no DigiKey controls.
   */
  digikey?: DigiKeySource
  /**
   * The signed-in account, for a host that has one: who it is, shown at the right of the top bar,
   * and the host's pages for projects, settings and signing out. The host's projects page, when it
   * names one, replaces the editor's dashboard. Without it, as in the harness, the editor is its own home.
   */
  account?: EditorAccount
  /**
   * Temporary agent access for the web host (`web/agentBridge.ts`): the Agents panel and its
   * Enable agents pill replace the assistant panel's entry points here. Without it the host keeps
   * its own assistant panel and controls, as the desktop app does.
   */
  agentBridge?: AgentBridgeCapability
  /**
   * The places the host keeps projects, for a host with more than one (the desktop app: this
   * computer and the account), each its own dashboard: the dashboard switches between them and
   * copies projects across. Without it the dashboard shows `storage` alone.
   */
  places?: ProjectPlace[]
  /**
   * Where the top bar's Feedback form sends what is typed in it: the website's is a survey in its
   * analytics. Without it the Settings menu has no Send feedback.
   */
  feedback?: FeedbackSink
  /**
   * An installed app's updates (the desktop app's): the Settings menu checks for one, and once one is downloaded, a
   * "Restart to update" beside it installs it. Without it, as on the website, which is always the latest, neither shows.
   */
  updates?: AppUpdates
  /**
   * The send to PCBWay behind the Export dialog's "Order on PCBWay", and PCBWay's own price for the bare boards, shown in its
   * row: the website's sends and asks on its server, where the keys are and where PCBWay's upload can be read. Without it the
   * dialog has no "Order on PCBWay".
   */
  fabQuotes?: FabQuoteSource
  /**
   * The first-time tips: three cards, the first time a project opens in this browser, on placing a
   * part, wiring and Sakura (`panels/FirstTips.tsx`). Off when absent, as in the harness unless asked
   * (`?tips`), so its other tests never meet a card, and not on a visit that hands Sakura an
   * `initialPrompt`. The Settings menu's Show tips works either way.
   */
  tips?: boolean
  /**
   * Where the host mounts the editor, with no trailing slash: the editor's own dashboard is this
   * path and a project is `<basePath>/p/<id>`, so the host serves both. The site's root when absent.
   */
  basePath?: string
}

let connectedHost: ManagedAiHost | undefined
let connectedParts: SupplierPartsSource | undefined
let connectedWeb: WebSource | undefined
let defaultStorage: ProjectStorage | undefined
let defaultModelFiles: ModelFileStore | undefined
/** Once per page load, whatever React does with effects: each run would make another project. */
let promptHandled = false

type Load = { state: "loading" } | { state: "ready" } | { state: "missing" } | { state: "failed"; message: string }

export function App({ managedAi, storage: given, initialPrompt, supplierParts, web, agents, modelFiles, partModels, partsRepository, digikey, account, agentBridge, places, feedback, updates, fabQuotes, tips = false, basePath: base = "" }: AppProps) {
  // During render rather than in an effect: the copilot panel's effects run before this
  // component's, and its first account fetch needs the host's token already. Only when the
  // prop changes, so a host installed through the development hook isn't undone by a re-render.
  if (managedAi !== connectedHost) {
    connectedHost = managedAi
    connectManagedAi(managedAi)
  }
  if (supplierParts !== connectedParts) {
    connectedParts = supplierParts
    connectSupplierParts(supplierParts)
  }
  if (web !== connectedWeb) {
    connectedWeb = web
    connectWebSource(web)
  }
  connectAgents(agents)
  connectAgentBridge(agentBridge)
  connectAgentBridgeProjectOpener(openProjectRoute)
  // This browser's tabs see each other on a project, as people on an account's project do; with a
  // stand-in account (the harness's `?account`), the Share dialog works on invitations kept in memory.
  const storage =
    given ??
    (defaultStorage ??= {
      ...browserProjectStorage(),
      presence: browserPresence(),
      ...(account?.user && { sharing: localSharing({ userId: account.user.id ?? "local", name: account.user.name, email: account.user.email, pictureUrl: account.user.pictureUrl ?? undefined }) }),
    })
  connectProjectStorage(storage)
  connectModelFiles(modelFiles ?? (defaultModelFiles ??= browserModelFiles()))
  connectPartModels(partModels)
  connectPartsRepository(partsRepository)
  connectDigiKeySource(digikey)
  connectFeedback(feedback)
  connectFabQuotes(fabQuotes)
  // Not over a request handed to Sakura: that visit is about her, and the tips wait for the next one.
  connectTips(tips && !initialPrompt?.trim())
  projectsUrl = account?.projectsUrl
  basePath = base

  // The layout the open project is shown in, which its skeleton takes the shape of while it loads.
  const workstation = useWorkstation()

  const [route, setRoute] = useState(parseRoute)
  // A project being made for the handed-over prompt: until it opens, there is no project to show
  // and the host's projects page is not where to send anyone.
  const [handingOff, setHandingOff] = useState(() => !!initialPrompt?.trim() && !promptHandled)
  const project = useProjectStore((s) => s.project)
  const [load, setLoad] = useState<Load>({ state: "loading" })
  const view = useUi((s) => s.view)
  const shown = route.page === "editor" && load.state === "ready" && project?.id === route.id

  useEffect(() => {
    const follow = () => setRoute(followRoute)
    onNavigate = follow
    window.addEventListener("popstate", follow)
    return () => {
      onNavigate = undefined
      window.removeEventListener("popstate", follow)
    }
  }, [])

  // Projects from before they were saved to accounts are still in this browser's storage, and a
  // link to one names the id it had here. Signed out, there is no account to move them to yet. Only
  // on the website, whose projects page is its own: no other host kept projects in a browser.
  const signedOut = !!account?.signIn
  const movesBrowserProjects = storage.location === "account" && !signedOut && !!account?.projectsUrl
  useEffect(() => {
    if (!movesBrowserProjects) return
    void moveBrowserProjects(storage).then(() => {
      const r = parseRoute()
      const to = r.page === "editor" ? movedProjectId(r.id) : undefined
      if (to) navigate(projectPath(to), { replace: true })
    })
  }, [storage, movesBrowserProjects])

  useEffect(() => {
    if (!initialPrompt?.trim() || promptHandled) return
    promptHandled = true
    const fresh = createProject()
    storage
      .create(projectRecord(fresh))
      .then(({ id }) => {
        useCopilot.getState().seed(id, initialPrompt.trim())
        useUi.getState().setCopilotOpen(true)
        // The route follows at once, so it is the project's before the hand-off ends.
        openProjectRoute(id)
      })
      .catch((error: unknown) => console.warn("Couldn't start a project for the handed-over prompt", error))
      .finally(() => setHandingOff(false))
  }, [initialPrompt, storage])

  // With a host projects page, the editor has no home of its own: a URL with no project goes there.
  const hostHome = account?.projectsUrl
  useEffect(() => {
    if (route.page === "home" && hostHome && !handingOff) window.location.replace(hostHome)
  }, [route, hostHome, handingOff])

  useEffect(() => {
    const store = useProjectStore.getState()
    if (route.page !== "editor") {
      if (store.project) store.close()
      return
    }
    if (store.project?.id === route.id) {
      setLoad({ state: "ready" })
      return
    }
    let current = true
    setLoad({ state: "loading" })
    storage
      .load(route.id)
      .then((stored) => {
        if (!current) return
        const moved = stored ? undefined : movedProjectId(route.id)
        if (moved) return navigate(projectPath(moved), { replace: true })
        if (!stored) return setLoad({ state: "missing" })
        useProjectStore.getState().open(openStoredProject(stored), { revision: stored.revision, formatVersion: stored.formatVersion, role: stored.role })
        const asked = viewInAddress()
        if (asked) useUi.getState().setView(asked)
        setLoad({ state: "ready" })
        // Moved here from another place for Sakura, with the request that moved it: she takes it now.
        takeSakuraHandover(route.id)
      })
      .catch((error: unknown) => {
        if (!current) return
        const advice = storageAdvice(storage.location, inInstalledApp(storage))
        const message =
          error instanceof ProjectFileError
            ? error.problem === "too_new"
              ? advice.tooNew
              : error.message
            : `This project couldn't be loaded. ${advice.check} and try again.`
        setLoad({ state: "failed", message })
      })
    return () => {
      current = false
    }
  }, [route, storage])

  // The address follows the view shown, so it links to what is on screen. Only once the project is
  // open: until then the address still says what to open on.
  useEffect(() => {
    if (!shown || (viewInAddress() ?? "schematic") === view) return
    const { pathname, search, hash } = window.location
    window.history.replaceState(null, "", `${pathname}${viewQuery(search, view)}${hash}`)
  }, [shown, view])

  return (
    <AccountContext.Provider value={account}>
      <AppUpdatesContext.Provider value={updates}>{content()}</AppUpdatesContext.Provider>
    </AccountContext.Provider>
  )

  function content() {
    if (route.page === "home") {
      if (!hostHome) return <Dashboard storage={storage} places={places} />
      // With a host projects page the home route is leaving for it, unless it is making the handed-over prompt's project,
      // which opens next.
      return handingOff ? <EditorSkeleton workstation={workstation} /> : null
    }
    if (load.state === "missing") {
      return (
        <Notice>
          {storage.location === "account"
            ? "This project doesn't exist, or it isn't shared with you."
            : storage.location === "server"
              ? "This project isn't on this server, or it was deleted."
              : storage.location === "folder"
                ? "This project isn't in your projects folder."
                : "This project isn't saved in this browser."}
        </Notice>
      )
    }
    if (load.state === "failed") return <Notice>{load.message}</Notice>
    if (project?.id !== route.id) return <EditorSkeleton workstation={workstation} />
    return (
      <EditorBoundary key={route.id}>
        <EditorSession />
      </EditorBoundary>
    )
  }
}
