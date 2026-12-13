import type { ProjectRecord, StoredProjectSummary } from "./storage"

/**
 * One of the places a host keeps projects, for a host with more than one: the desktop app keeps them in the projects
 * folder on this computer, and, signed in, in the account, where they are shared and edited live. Each place is a
 * dashboard of its own, a page load from the others; the dashboard switches between them, and copies a project from the
 * place it shows into another.
 */
export interface ProjectPlace {
  id: string
  /** Its name in the dashboard's switch: "This computer", "Cloud". */
  label: string
  /** What is kept there, in a sentence, for the switch's tooltip. */
  hint?: string
  /** Which picture the switch shows beside its name. */
  kind: "folder" | "account"
  /** Its dashboard's address. */
  href: string
  /** Whether this page's dashboard is this place's. */
  current: boolean
  /**
   * Keep a copy of a project of the place shown here: `label` is the action in a project's menu ("Copy to Cloud"), and
   * `run` stores the record and answers the copy's address. Absent, projects aren't copied here.
   */
  copy?: { label: string; run(record: ProjectRecord, from: StoredProjectSummary): Promise<string> }
}
