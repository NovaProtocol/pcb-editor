import { useUi } from "../src/store/uiStore"

/**
 * The workstation layout on, the desktop app's default: tests of that layout (`pages/Editor.tsx`) call it first, so a test run
 * before them that turned it off doesn't leave them on the classic one.
 */
export function turnOnWorkstation() {
  useUi.getState().setWorkstation(true)
}

/** The classic layout, as for someone who turned New layout off in the Settings menu: tests of that layout (`classic-*.test.*`) call it first. */
export function turnOnClassic() {
  useUi.getState().setWorkstation(false)
}
