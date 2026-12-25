import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./src"
import "./src/index.css"
import { serverModelFiles } from "./web/modelFiles"
import { serverPartModels } from "./web/partModels"
import { createWebAgentBridge } from "./web/agentBridge"
import { AgentsPanel, AgentsTopBar } from "./web/AgentsPanel"
import { serverProjectStorage } from "./web/storage"
import { serverPartsRepository } from "./web/partsRepository"
import { serverDigiKey } from "./web/digikey"

const agentBridge = createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar })

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App storage={serverProjectStorage()} modelFiles={serverModelFiles()} partModels={serverPartModels()} partsRepository={serverPartsRepository()} digikey={serverDigiKey()} agentBridge={agentBridge} />
  </StrictMode>,
)
