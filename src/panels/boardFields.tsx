import { boardFinish, SURFACE_FINISHES } from "../model/board"
import { BOARD_THICKNESSES } from "../model/rules"
import type { CopperWeight, Project, SurfaceFinish } from "../model/types"
import { projectApi } from "../store/projectStore"
import { Segmented } from "../ui/controls"
import { Select } from "../ui/select"

// What a fab makes the board of, as fields: in the Board tab and, beside the price they move, in the Fabrication panel.

type Board = Project["board"]
const setBoard = (patch: Partial<Board>) => projectApi().commit((p) => ({ ...p, board: { ...p.board, ...patch }, updatedAt: Date.now() }))

export function ThicknessSelect({ board, label }: { board: Board; label?: string }) {
  const thicknesses = BOARD_THICKNESSES.includes(board.thickness) ? BOARD_THICKNESSES : [...BOARD_THICKNESSES, board.thickness].sort((x, y) => x - y)
  return <Select aria-label={label} value={String(board.thickness)} options={thicknesses.map((t) => ({ value: String(t), label: `${t} mm` }))} onValueChange={(t) => setBoard({ thickness: Number(t) })} />
}

export function CopperWeightField({ board }: { board: Board }) {
  return (
    <Segmented<string>
      size="sm"
      value={String(board.copperWeight ?? 1)}
      onChange={(v) => setBoard({ copperWeight: Number(v) as CopperWeight })}
      options={[
        { value: "1", label: "1 oz", title: "35 µm, the standard" },
        { value: "2", label: "2 oz", title: "70 µm, for high current" },
      ]}
    />
  )
}

export function FinishSelect({ board, label }: { board: Board; label?: string }) {
  return <Select aria-label={label} value={boardFinish(board)} options={SURFACE_FINISHES} onValueChange={(f) => setBoard({ finish: f as SurfaceFinish })} />
}
