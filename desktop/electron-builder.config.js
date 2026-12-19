// How the app is packaged: `npm run dist` here, and the Desktop workflow on each release.
// Never `electron-builder.js`: on Windows, cmd.exe looks in the current folder first and runs a `.js` there with
// Windows Script Host, so the `electron-builder` command in `npm run dist` would run this file instead and build nothing.

/**
 * A Developer ID to sign the Mac app with: the workflow's (`CSC_LINK`, the certificate, with `CSC_KEY_PASSWORD`), or one
 * in this Mac's keychain, by name (`CSC_NAME`).
 */
const certificate = !!(process.env.CSC_LINK || process.env.CSC_NAME)

/**
 * macOS, one of two ways:
 * - With a certificate: signed with it under the hardened runtime (electron-builder's own entitlements, what Electron
 *   needs there), notarized when the App Store Connect key is set (`APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`:
 *   the workflow won't build a release with the certificate and without them), and shipped as a zip beside the DMG.
 *   Squirrel.Mac installs the zip in place, so a Mac restarts into the new version as Windows does (`main/updater.ts`).
 * - Without one: signed ad hoc. An unsigned app from the web won't open on Apple silicon at all, and an ad hoc one opens
 *   once allowed in System Settings > Privacy & Security. Squirrel.Mac wants the next version signed as this one is,
 *   which an ad hoc signature (its own hash) never is, so the app is offered the DMG instead, and no zip is built.
 */
const mac = certificate
  ? {
      hardenedRuntime: true,
      target: [
        { target: "dmg", arch: ["arm64", "x64"] },
        { target: "zip", arch: ["arm64", "x64"] },
      ],
    }
  : {
      identity: "-",
      hardenedRuntime: false,
      target: [{ target: "dmg", arch: ["arm64", "x64"] }],
    }

/** @type {import("electron-builder").Configuration} */
export default {
  appId: "com.trycherryblossom.desktop",
  productName: "Cherry Blossom",
  copyright: "Copyright © Cherry Blossom contributors. AGPL-3.0-or-later.",
  directories: { output: "release", buildResources: "build" },
  files: ["out/**", "package.json"],
  // The stdio bridges are run by the app's executable as Node, which reads them outside the archive.
  asarUnpack: ["out/mcp-stdio.cjs", "out/agent-mcp-stdio.cjs"],
  extraMetadata: { main: "out/main.cjs" },
  protocols: [{ name: "Cherry Blossom project link", schemes: ["cherryblossom"] }],
  mac: { category: "public.app-category.developer-tools", ...mac },
  win: { target: [{ target: "nsis", arch: ["x64", "arm64"] }] },
  nsis: {
    oneClick: false,
    // One installer per architecture, half the size of one holding both.
    buildUniversalInstaller: false,
    allowToChangeInstallationDirectory: true,
  },
  linux: { category: "Development", target: ["AppImage"] },
  // No version in the names, so the README can link to the latest release's files
  // (releases/latest/download/<name>); each release keeps its own copies.
  artifactName: "Cherry-Blossom-${os}-${arch}.${ext}",
  // Where installed apps look for updates (`main/updater.ts`): the latest GitHub release. With it,
  // each build also writes its update feed (latest.yml, latest-mac.yml, latest-linux.yml) and
  // blockmaps beside the installers, and puts app-update.yml in the app. Nothing is uploaded from
  // here (`--publish never`): the Desktop workflow attaches the files to the release.
  publish: { provider: "github", owner: "cherryblossomhq", repo: "pcb-editor" },
}
