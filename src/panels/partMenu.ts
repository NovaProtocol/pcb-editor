import { untrustedParts } from "../model/partTrust"
import type { Project } from "../model/types"
import { uiApi } from "../store/uiStore"

/**
 * The row a part's right-click menu has for the project part it is placed from (issue #230): Fix pinout, which opens the part
 * editor on its pins, when Checks says its pinout is unverified; Edit part otherwise (View part for a viewer); none for a
 * library part. `row` makes the menu's own kind of row.
 */
export function partEditorEntry<T>(project: Project, partId: string, row: (label: string, run: () => void) => T, viewer = false): T[] {
  const id = partId.replace(/@sub$/, "")
  if (!project.parts?.some((s) => s.id === id)) return []
  if (viewer) return [row("View part", () => uiApi().openPartEditor(id))]
  if (untrustedParts(project).has(id)) return [row("Fix pinout", () => uiApi().openPartEditor(id, { tab: "pins" }))]
  return [row("Edit part", () => uiApi().openPartEditor(id))]
}
