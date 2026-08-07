#!/usr/bin/env node
// Installs a user-level FreeDesktop entry and hicolor icons so Wayland shells
// (GNOME, COSMIC, KDE) can match the running app to its icon.
//
// `pnpm dev` runs this automatically. When launching with
// `cargo tauri dev` directly, run it once from the repo root.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const config = JSON.parse(
  readFileSync(path.join(repoRoot, "backend", "tauri.conf.json"), "utf8"),
);
const appId = config.identifier;

if (!appId || !config.productName) {
  console.error("Unable to read identifier/productName from backend/tauri.conf.json");
  process.exit(1);
}

const dataHome = process.env.XDG_DATA_HOME
  ? path.resolve(process.env.XDG_DATA_HOME)
  : path.join(homedir(), ".local", "share");
const appsDir = path.join(dataHome, "applications");
const hicolorDir = path.join(dataHome, "icons", "hicolor");

const debugBin = path.join(repoRoot, "target", "debug", "whale-talk");
const releaseBin = path.join(repoRoot, "target", "release", "whale-talk");
const execPath =
  process.env.WHALE_TALK_BIN ??
  (existsSync(debugBin) ? debugBin : existsSync(releaseBin) ? releaseBin : "whale-talk");

const desktopEntry = [
  "[Desktop Entry]",
  "Type=Application",
  `Name=${config.productName}`,
  `Comment=${config.bundle?.shortDescription ?? ""}`,
  `Exec="${execPath}"`,
  `Icon=${appId}`,
  `Categories=${config.bundle?.category ?? ""};`,
  `StartupWMClass=${appId}`,
  "Terminal=false",
  "",
].join("\n");

const iconSources = [
  ["32x32", path.join(repoRoot, "backend", "icons", "32x32.png")],
  ["128x128", path.join(repoRoot, "backend", "icons", "128x128.png")],
  ["256x256", path.join(repoRoot, "backend", "icons", "128x128@2x.png")],
  ["512x512", path.join(repoRoot, "backend", "icons", "icon.png")],
];

mkdirSync(appsDir, { recursive: true });
writeFileSync(path.join(appsDir, `${appId}.desktop`), desktopEntry, "utf8");

for (const [size, source] of iconSources) {
  if (!existsSync(source)) continue;
  const destDir = path.join(hicolorDir, size, "apps");
  mkdirSync(destDir, { recursive: true });
  copyFileSync(source, path.join(destDir, `${appId}.png`));
}

for (const [command, args] of [
  ["update-desktop-database", [appsDir]],
  ["gtk-update-icon-cache", ["-f", "-t", hicolorDir]],
]) {
  const result = spawnSync(command, args, { stdio: "ignore" });
  if (result.error) {
    if (result.error.code !== "ENOENT") {
      console.warn(`[linux-icon] ${command} failed: ${result.error.message}`);
    }
  } else if (result.status !== 0) {
    console.warn(`[linux-icon] ${command} exited with status ${result.status}`);
  }
}

console.log(
  `[linux-icon] installed ${appId}.desktop and ${appId} icons for ${execPath}`,
);
