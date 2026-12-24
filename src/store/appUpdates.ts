import { createContext, useContext } from "react"

/**
 * Where an installed app stands with its updates, as the Settings menu shows it. A website has none (it is always the
 * latest): only a host that is installed (the desktop app) gives the editor its `AppUpdates`.
 */
export type AppUpdateStatus =
  /** This copy doesn't update itself (a build from source); `note` says why. */
  | { kind: "off"; note: string }
  /** Nothing looked for yet, or a look in the background that didn't get through. */
  | { kind: "idle" }
  | { kind: "checking" }
  /** The last look found nothing newer. */
  | { kind: "current" }
  /** A look or a download asked for by hand that didn't get through; `message` says which. */
  | { kind: "failed"; message: string }
  /** A newer version on its way; `percent` once the download says (at 100, the app may still be checking it). */
  | { kind: "downloading"; version: string; percent: number | null }
  /** A newer version downloaded: a restart installs it, as quitting does. */
  | { kind: "ready"; version: string }
  /** The restart was asked for: the app is saving, then goes and opens that version. */
  | { kind: "restarting"; version: string }
  /** A newer version this copy can't install itself: `download` gets it, to install by hand. */
  | { kind: "available"; version: string }

export interface AppUpdates {
  /** The version running. */
  version: string
  status: AppUpdateStatus
  /** Look for a newer version now. */
  check(): void
  /** Quit and open the downloaded version (`ready`). */
  restart(): void
  /** Get the newer version, to install by hand (`available`). */
  download(): void
}

export const AppUpdatesContext = createContext<AppUpdates | undefined>(undefined)

/** The host's updates (`AppProps.updates`), or undefined where the editor isn't an installed app. */
export const useAppUpdates = () => useContext(AppUpdatesContext)
