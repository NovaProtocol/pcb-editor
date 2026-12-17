import { create } from "zustand"
import type { Vec2 } from "../model/types"
import type { FenceAlong } from "../model/viaFence"

// The via fence dialog (#437): what it fences along while it is open, and the vias it would place, which the PCB view shows as it changes.

export interface FencePreview {
  at: Vec2[]
  /** Spots along the row left out, drawn as crosses. */
  skipped: Vec2[]
  diameter: number
  /** The vias of the fence it replaces, which placing takes out: drawn struck through. */
  gone?: { x: number; y: number; diameter: number }[]
}

interface FenceUi {
  along: FenceAlong | null
  preview: FencePreview | null
}

export const useFenceUi = create<FenceUi>(() => ({ along: null, preview: null }))

export const openFenceDialog = (along: FenceAlong) => useFenceUi.setState({ along, preview: null })
export const closeFenceDialog = () => useFenceUi.setState({ along: null, preview: null })
export const setFencePreview = (preview: FencePreview | null) => useFenceUi.setState({ preview })
