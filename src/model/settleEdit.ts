import { pruneGroups } from "./boardObjects"
import { followNetRenames } from "./copperNets"
import { settleLabelNetClasses } from "./directives"
import { pruneImportMarks } from "./importMarks"
import { settleKicadSheet } from "./kicadJoin"
import { settleMadeUpNames } from "./madeUpNames"
import { followRemovedParts } from "./netClasses"
import { pruneNetChains } from "./netChains"
import { adoptRoutedStitching } from "./stitchAdopt"
import { settleTeardrops } from "./teardrops"
import type { Project } from "./types"

/**
 * What every edit is finished with before it is kept, wherever it is made: a commit or a drag in
 * the editor (`store/projectStore.ts`) and a tool an assistant calls through MCP.
 *
 * Labels with a name `connect` made up take the name of a net the edit joined them to, copper that names its net follows a rename, what an import marked that no longer holds is retired, a net chain loses what an edit deleted, a group loses what an edit deleted (and goes when nothing is left in it), and so does a part's clearance rule.
 * The first three stop at once for an edit that left the schematic alone, the group one for a board with no groups, the clearance rule one for a project with no part's rule, and the classes directive labels give (S8) for a project with none.
 * S11: whatever made the edit, a sheet joined by KiCad's rules is left with its new T's cut, as KiCad cuts them (an edit that has done it already is unchanged by it, and a project with no such sheet is returned as it is).
 * A stitching via a track the edit drew ends on becomes a routing via (`adoptRoutedStitching`), so removing or re-laying the stitching leaves it.
 * Last, the board's teardrops are made again where the edit moved what they join (`settleTeardrops`; nothing for a board with none).
 */
export const settleEdit = (before: Project, made: Project) =>
  settleTeardrops(before, settleLabelNetClasses(before, followRemovedParts(before, pruneNetChains(pruneGroups(pruneImportMarks(before, followNetRenames(before, settleMadeUpNames(before, settleKicadSheet(before, adoptRoutedStitching(before, made))))))))))
