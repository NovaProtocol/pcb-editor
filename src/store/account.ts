import { createContext, useContext } from "react"

/** Who is signed in, as the top bar's account menu shows them. */
export interface AccountUser {
  /** Their id with the host (the WorkOS user id): what tells their own other tabs apart from other people's. */
  id?: string
  /** Their name, or "" when the host has none. */
  name: string
  email: string
  /** A picture to draw in place of their initials. */
  pictureUrl?: string | null
}

/**
 * The host's account, for a host that has one: the website's is the signed-in user, the desktop
 * app's the account signed in to in the app. The session is the host's, so every way out of the
 * editor here is a link to one of its pages, or one of its actions.
 */
export interface EditorAccount {
  /** `null` while the host is still finding out, and when no one is signed in. */
  user: AccountUser | null
  /**
   * The host's own projects page. "All projects" leaves the editor for it, in place of the editor's dashboard. Absent, the
   * editor's dashboard is home, with the account menu at its top right too (the desktop app's).
   */
  projectsUrl?: string
  /** Plan, usage and billing. On another origin than the editor's, it opens beside it rather than in its place. */
  settingsUrl: string
  /** A navigation that ends the session. */
  signOutUrl?: string
  /** Ends the session in place, for a host whose session isn't a page's (the desktop app's); used over `signOutUrl`. */
  signOut?: () => void
  /** Set when no one is signed in: the account menu is a button to sign in. */
  signIn?: () => void
  /** A sign-in is under way somewhere else (the system browser), and the host waits for it. */
  signingIn?: boolean
  /**
   * Signed out on a project open to anyone with its link (the website's): the editor shows it view only, with no projects
   * to go back to, and signing in comes back to the project.
   */
  visitor?: boolean
}

export const AccountContext = createContext<EditorAccount | undefined>(undefined)

/** The host's account; `undefined` in a host without one, such as the development harness. */
export const useEditorAccount = () => useContext(AccountContext)
