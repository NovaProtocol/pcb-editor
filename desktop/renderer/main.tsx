import { StrictMode, useEffect, useMemo, useState } from "react"
import { createRoot } from "react-dom/client"
import { App, type AppUpdates, type EditorAccount, type ProjectPlace, type ProjectRecord } from "../../src"
import { leaveFor } from "../../src/App"
import { EditorSkeleton } from "../../src/pages/EditorSkeleton"
import { useAccount } from "../../src/store/accountStore"
import { browserModelFiles } from "../../src/store/modelFiles"
import { useWorkstation } from "../../src/store/uiStore"
import type { UpdateStatus } from "../main/updater"
import type { AccountState } from "../shared/api"
import { desktopAgents } from "./agents"
import { cloudAddress, connectCloud } from "./cloud/client"
import { copyFiles } from "./cloud/copies"
import { cloudModelFiles } from "./cloud/modelFiles"
import { cloudStorage } from "./cloud/storage"
import { desktopPartModels } from "./partModels"
import { desktopSakura, desktopSupplierParts, desktopWeb } from "./sakura"
import { desktopStorage } from "./storage"
import { distinctId, identify, startTelemetry } from "./telemetry"
import "./desktop.css"

/**
 * Sakura's panel runs the user's own agents here (Claude Code, Codex, Gemini CLI...), on their own plans, with Sakura's tools
 * (`agents`), and Sakura herself on Cherry Blossom's managed AI once the user signs in to their account in the app (`sakura.ts`).
 * Her plan, usage and billing are the website's pages.
 *
 * Projects are in two places, each its own page (`places`): the projects folder on this computer (`/`, `/p/<id>`), and,
 * signed in, the account's (`/cloud`, `/cloud/p/<id>`), the ones the website keeps, shared and edited live with everyone
 * who has them open, here or on the website (`cloud/`).
 *
 * Chats are kept by who they are with: Sakura's with the project in the account, so a project of this computer's moves
 * there the first time she is asked about it (`moveToAccount`); the user's agents' on this computer, on either place's
 * projects (`agents`). The folder's projects are the user's own, for their own agents.
 */
const desktop = window.desktop
const agents = desktopAgents(desktop.agents, desktop.chats)
const partModels = desktopPartModels(desktop.models)
const supplierParts = desktopSupplierParts(desktop.account)
const web = desktopWeb(desktop.account)

/** Where the account's projects are mounted. */
const CLOUD = "/cloud"
const inCloud = (path: string) => path === CLOUD || path.startsWith(`${CLOUD}/`)
/** The place this page shows, for its whole life: another place is another page. */
const place: "computer" | "cloud" = inCloud(window.location.pathname) ? "cloud" : "computer"

startTelemetry(desktop.telemetry)

// A link that opened the app on a project (`cherryblossom://p/<id>`, `cherryblossom://cloud/p/<id>`), or File > Open:
// shown in this window as the editor's own links are, with the page and what is open in it kept; one in the other place
// loads that place's page, once the edits on their way have landed.
desktop.onNavigate((path) => {
  if (inCloud(path) !== (place === "cloud")) return leaveFor(path)
  window.history.pushState(null, "", path)
  window.dispatchEvent(new PopStateEvent("popstate"))
})

/** The account menu at the top right of the dashboard and the editor: the account's pages open in the browser. */
function editorAccount(state: AccountState): EditorAccount {
  const settingsUrl = `${state.siteUrl}/account`
  if (!state.user) return { user: null, settingsUrl, signIn: () => void desktop.account.signIn(), signingIn: state.signingIn }
  const { id, name, email, pictureUrl } = state.user
  return { user: { id, name, email, pictureUrl }, settingsUrl, signOut: () => void desktop.account.signOut() }
}

/** The 3D model files and pictures added to this computer's projects: the editor's own store, in the page's IndexedDB. */
const computerFiles = browserModelFiles()

/** A project moved to the account by the page before, to go from the folder now that no page shows it (`moveToAccount`). */
const MOVED_KEY = "cherryblossom:desktop:moved-to-account"

/**
 * Move a project of this computer's to the account, the first time Sakura is asked about it: her chats are kept there,
 * never on this computer. The copy is made there with its dates and the files it names, the chats with the user's
 * agents follow it, and the project here goes to the Trash once its page has gone to the copy (the next page does
 * that), so no window shows it vanish under it.
 */
async function moveToAccount(id: string, record: ProjectRecord): Promise<{ id: string; address: string }> {
  const state = await desktop.account.state()
  if (!state.user) throw new Error("Sign in to your account to use Sakura.")
  const here = (await desktop.projects.list()).find((p) => p.id === id)
  const { storage, modelFiles } = await cloudFor(state)
  const { id: to } = await storage.create(record, here && { createdAt: here.createdAt, updatedAt: here.updatedAt })
  await copyFiles(record.content, { store: computerFiles, projectId: id }, { store: modelFiles, projectId: to })
  await desktop.agents.moveProject(id, to)
  sessionStorage.setItem(MOVED_KEY, id)
  return { id: to, address: `${CLOUD}/p/${to}` }
}

const moved = sessionStorage.getItem(MOVED_KEY)
if (moved) {
  sessionStorage.removeItem(MOVED_KEY)
  desktop.projects.remove(moved).catch((error: unknown) => console.warn("Couldn't remove a project moved to the account from the projects folder", error))
}

/** This computer's projects, as the editor stores them: the projects folder the main process keeps. */
const computerStorage = desktopStorage(desktop.projects, moveToAccount)

type Connection = { storage: ReturnType<typeof cloudStorage>; modelFiles: ReturnType<typeof cloudModelFiles> }
/** A connection to the account's projects for this page, made the first time something asks for one (one, however many ask at once). */
let connection: { userId: string; ready: Promise<Connection> } | null = null
function cloudFor(state: AccountState): Promise<Connection> {
  const user = state.user
  if (!user) return Promise.reject(new Error("Sign in to open your account's projects."))
  if (connection?.userId === user.id) return connection.ready
  const ready = cloudAddress().then((address) => {
    const convex = connectCloud(address, desktop.account, user)
    return { storage: cloudStorage(convex, { siteUrl: state.siteUrl }), modelFiles: cloudModelFiles(convex) }
  })
  connection = { userId: user.id, ready }
  // A failure (no address yet) is asked again next time.
  ready.catch(() => {
    if (connection?.ready === ready) connection = null
  })
  return ready
}

/** The switch between this computer and the account, and the copies from one into the other. */
function placesFor(state: AccountState): ProjectPlace[] {
  return [
    {
      id: "computer",
      label: "This computer",
      hint: "Project files in your projects folder",
      kind: "folder",
      href: "/",
      current: place === "computer",
      copy:
        place === "cloud"
          ? {
              label: "Copy to this computer",
              run: async (record, from) => {
                const { id } = await desktop.projects.create(record)
                const { modelFiles } = await cloudFor(state)
                await copyFiles(record.content, { store: modelFiles, projectId: from.id }, { store: computerFiles, projectId: id })
                return `/p/${id}`
              },
            }
          : undefined,
    },
    {
      id: "cloud",
      label: "Cloud",
      hint: state.user ? "Your account's projects and the ones shared with you, edited live together" : "Sign in to open your account's projects here",
      kind: "account",
      href: CLOUD,
      current: place === "cloud",
      copy:
        place === "computer" && state.user
          ? {
              label: "Copy to Cloud",
              run: async (record, from) => {
                const { storage, modelFiles } = await cloudFor(state)
                const { id } = await storage.create(record)
                await copyFiles(record.content, { store: computerFiles, projectId: from.id }, { store: modelFiles, projectId: id })
                return `${CLOUD}/p/${id}`
              },
            }
          : undefined,
    },
  ]
}

/**
 * The account's projects, signed out: what they are, and a way to sign in, which brings this page back signed in. Its
 * classes are ones the editor's own notices use: the stylesheet only generates what the editor's source names.
 */
function CloudSignIn({ state }: { state: AccountState }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-paper px-6 text-center">
      <img src="/logo.svg" alt="" className="size-10" />
      <h1 className="text-[26px] font-[720] leading-tight tracking-[-0.02em] text-ink">Your Cherry Blossom projects</h1>
      <p className="max-w-[48ch] text-[15px] text-ink">
        Sign in to open the projects in your account and the ones shared with you, and edit them live with the people you share them with, here or on the
        website.
      </p>
      <button
        onClick={() => void desktop.account.signIn()}
        className="flex h-8 items-center rounded-[var(--radius-ctl)] bg-brand px-3 text-[12.5px] font-[650] text-white transition-[filter] hover:brightness-110"
      >
        {state.signingIn ? "Finish signing in in your browser…" : "Sign in"}
      </button>
      <button className="text-brand underline underline-offset-4" onClick={() => window.location.assign("/")}>
        Back to the projects on this computer
      </button>
    </div>
  )
}

function CloudUnreachable({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-paper px-6 text-center">
      <p className="max-w-[48ch] text-[15px] text-ink">{message}</p>
      <button className="text-brand underline underline-offset-4" onClick={retry}>
        Try again
      </button>
      <button className="text-brand underline underline-offset-4" onClick={() => window.location.assign("/")}>
        Back to the projects on this computer
      </button>
    </div>
  )
}

/** The app's updates in the Settings menu: Check for updates, and Restart to update once one is downloaded. */
function useUpdates(): AppUpdates | undefined {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    let current = true
    const off = desktop.updates.onChanged(setStatus)
    void desktop.updates.status().then((first) => current && setStatus((seen) => seen ?? first))
    return () => {
      current = false
      off()
    }
  }, [])
  return useMemo(
    () => status && { ...status, check: desktop.updates.check, restart: desktop.updates.restart, download: desktop.updates.download },
    [status],
  ) ?? undefined
}

type Cloud = { state: "connecting" } | { state: "ready"; value: Awaited<ReturnType<typeof cloudFor>> } | { state: "failed"; message: string }

function DesktopApp({ initial }: { initial: AccountState }) {
  const [state, setState] = useState(initial)
  const signedIn = !!state.user
  useEffect(() => {
    let userId = initial.user?.id
    return desktop.account.onChanged((next) => {
      // The account's projects are the account's: signed out, or as someone else, this page has nothing to show.
      if (place === "cloud" && userId && userId !== next.user?.id) return leaveFor(next.user ? CLOUD : "/")
      userId = next.user?.id
      setState(next)
      identify(next.user)
      // Sakura's panel asks the plan again: signed in, it has the account's models; signed out, it offers to sign in.
      void useAccount.getState().load(true)
    })
  }, [initial])
  const sakura = useMemo(() => desktopSakura(desktop.account, state.siteUrl, distinctId), [state.siteUrl])
  const account = useMemo(() => editorAccount(state), [state])
  const places = useMemo(() => placesFor(state), [state])
  const updates = useUpdates()
  // The skeleton shown while the account connects is the layout the project opens in, as the editor's own is.
  const workstation = useWorkstation()

  const [cloud, setCloud] = useState<Cloud>({ state: "connecting" })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (place !== "cloud" || !state.user) return
    let current = true
    setCloud({ state: "connecting" })
    cloudFor(state).then(
      (value) => current && setCloud({ state: "ready", value }),
      (error: unknown) => current && setCloud({ state: "failed", message: error instanceof Error ? error.message : String(error) }),
    )
    return () => {
      current = false
    }
    // Once per account: a change of name or picture keeps the connection.
  }, [state.user?.id, attempt])

  if (place === "cloud") {
    if (!state.user) return <CloudSignIn state={state} />
    if (cloud.state === "connecting") return <EditorSkeleton workstation={workstation} />
    if (cloud.state === "failed") return <CloudUnreachable message={cloud.message} retry={() => setAttempt((n) => n + 1)} />
  }
  const inAccount = place === "cloud" && cloud.state === "ready" ? cloud.value : null

  // Supplier parts and the web are the account's: signed out, the tools make parts from the built-in library and memory, as before.
  return (
    <App
      managedAi={sakura}
      storage={inAccount?.storage ?? computerStorage}
      modelFiles={inAccount?.modelFiles ?? computerFiles}
      partModels={partModels}
      agents={agents}
      supplierParts={signedIn ? supplierParts : undefined}
      web={signedIn ? web : undefined}
      account={account}
      places={places}
      updates={updates}
      basePath={inAccount ? CLOUD : ""}
      tips
    />
  )
}

/** The editor, its projects in the projects folder or the account, the 3D model files the user adds, KiCad's fetched by the main process, the user's agents, and Sakura. */
void desktop.account.state().then((initial) => {
  identify(initial.user)
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <DesktopApp initial={initial} />
    </StrictMode>,
  )
})
