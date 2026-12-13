import { StrictMode, useEffect, useMemo, useState } from "react"
import { createRoot } from "react-dom/client"
import { App } from "../../src"
import { useAccount } from "../../src/store/accountStore"
import type { AccountState } from "../shared/api"
import { desktopAgents } from "./agents"
import { desktopPartModels } from "./partModels"
import { desktopSakura, desktopSupplierParts, desktopWeb } from "./sakura"
import { desktopStorage } from "./storage"
import { distinctId, identify, startTelemetry } from "./telemetry"
import "./desktop.css"

/**
 * Sakura's panel runs the user's own agents here (Claude Code, Codex, Gemini CLI...), on their own plans, with Sakura's tools
 * (`agents`), and Sakura herself on Cherry Blossom's managed AI once the user signs in to their account in the app (`sakura.ts`).
 * Her plan, usage and billing are the website's pages.
 */
const desktop = window.desktop
const agents = desktopAgents(desktop.agents)
const storage = desktopStorage(desktop.projects)
const partModels = desktopPartModels(desktop.models)
const supplierParts = desktopSupplierParts(desktop.account)
const web = desktopWeb(desktop.account)

startTelemetry(desktop.telemetry)

// A link that opened the app on a project (`cherryblossom://p/<id>`), or File > Open: shown in this
// window as the editor's own links are, with the page and what is open in it kept.
desktop.onNavigate((path) => {
  window.history.pushState(null, "", path)
  window.dispatchEvent(new PopStateEvent("popstate"))
})

function DesktopApp({ initial }: { initial: AccountState }) {
  const [state, setState] = useState(initial)
  const signedIn = !!state.user
  useEffect(
    () =>
      desktop.account.onChanged((next) => {
        setState(next)
        identify(next.user)
        // Sakura's panel asks the plan again: signed in, it has the account's models; signed out, it offers to sign in.
        void useAccount.getState().load(true)
      }),
    [],
  )
  const sakura = useMemo(() => desktopSakura(desktop.account, state.siteUrl, distinctId), [state.siteUrl])
  // Supplier parts and the web are the account's: signed out, the tools make parts from the built-in library and memory, as before.
  return (
    <App
      managedAi={sakura}
      storage={storage}
      partModels={partModels}
      agents={agents}
      supplierParts={signedIn ? supplierParts : undefined}
      web={signedIn ? web : undefined}
      tips
    />
  )
}

/** The editor, its projects in the projects folder, the 3D model files the user adds in this app's storage, KiCad's fetched by the main process, the user's agents, and Sakura. */
void desktop.account.state().then((initial) => {
  identify(initial.user)
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <DesktopApp initial={initial} />
    </StrictMode>,
  )
})
