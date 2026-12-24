import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./src"
import "./src/index.css"
import { serverModelFiles } from "./web/modelFiles"
import { serverPartModels } from "./web/partModels"
import { serverProjectStorage } from "./web/storage"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App storage={serverProjectStorage()} modelFiles={serverModelFiles()} partModels={serverPartModels()} />
  </StrictMode>,
)
