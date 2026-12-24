# Changelog

All notable changes to **ChocoMesh** (`rob-infoglobe/chocomesh`) are documented in this file.

## 1.3.11 — 2026-12-23

- Fixed the PowerShell chunk loader error `Cannot find an overload for "FromBase64String" and the argument count: "2"` by stripping whitespace into a variable (`$r=(Get-Content -Raw -LiteralPath $b) -replace '\s',''`) before passing `$r` to `[Convert]::FromBase64String($r)`.
- Filtered echoed internal launcher lines (`@echo off`, `>"%TEMP%\cm_*.b64" echo ...`, `>>"%TEMP%\cm_*.b64" echo ...`, and the `powershell.exe ... "$b=Join-Path..."` command echo) from the Live Output Stream while keeping all Chocolatey output and real PowerShell errors visible.

## 1.3.10 — 2026-12-23

- Fixed Top Bar interface mode detection and placement so **Chocolatey** reliably appears in MeshCentral's horizontal top bar: added `onmouseup="go("` / `onmousedown="go("` and top-bar label scanning (`My Server`, `My Devices`, `My Users`, `My Events`, `My Files`), added true on-screen viewport and `overflow: hidden` clipping checks (preventing hidden/off-screen Left Bar elements from blocking Top Bar injection), added post-insert clipping verification with clean `TD`/`LI` wrapper removal and a guaranteed-visible Top Bar fallback (`z-index: 9999`), and added a lightweight watcher that automatically moves the button when switching between Left Bar and Top Bar modes or when the header finishes rendering.
- Bound capture-phase `mousedown` alongside `click` on sibling nav items so MeshCentral tabs that navigate on `onmouseup` cleanly close the Chocolatey panel and restore selection styles.

## 1.3.9 — 2026-12-23

- Fixed the Windows `cmd.exe` 8,191-character command line truncation error (`'... is not recognized as an internal or external command'`) by sending the PowerShell runner as short, chunked UTF-8 base64 lines (`<= 600` chars each) written to `%TEMP%\cm_<jobId>.b64` with `@echo off` and leading redirection, then decoded, executed, and cleaned up in a short PowerShell launcher.
- Fixed live output jumping back to the top during updates: added render deduplication, an **Auto-scroll** toggle (checked by default), scroll-to-bottom on both the outer container and every open target log box (and Timeline), and scroll-position preservation when auto-scroll is unchecked.
- Added **Copy** buttons on each target output header and a **Copy all** button in the Live Output header (with a hidden `<textarea>` fallback for non-HTTPS MeshCentral origins).

## 1.3.8 — 2026-12-23

- Added dynamic **Popular Packages** tracking: successfully installed/upgraded packages are saved (up to **10** entries) and shown at the top of the package list with install counts; when more than 10 distinct packages are recorded, the least-installed package (oldest on tie) is dropped.
- Organized **Live Output Stream** **By Target** by default (with a **Timeline** toggle), displaying collapsible per-hostname log sections with status, progress %, and line count during multi-target deployments.
- Added a **Run `choco outdated` and update outdated apps** deployment option (checked by default) that checks for unpinned outdated packages and runs `choco upgrade all`, preserves any failing exit code from the primary install step, and allows running outdated updates even with no new packages queued.

## 1.3.7 — 2026-12-23

- Fixed the sidebar bug where activating Chocolatey temporarily changed the top sidebar icon into another plugin's icon (stopped overwriting `className` and child icon classes with another sibling's classes; now only strips selection modifier classes and overrides `background-color` / `color` / `box-shadow` without clobbering `background-image` icons).
- Hardened **Top Bar Interface** detection and insertion: checks ancestor visibility, replaces hidden/stale or fallback buttons when MeshCentral renders/switches to Top Bar, supports `span`/`button`/`li` and `go(1)`–`go(5)` nav tabs across `#MainMenu`, `#TopMenu`, `#p1menu`, `#menuBar`, `#MainTop`, and `#masthead`, raises fallback `z-index` to `999`, and adds a short delayed retry.

## 1.3.6 — 2026-12-23

- Fixed Left Bar active selection styling so the Chocolatey icon matches MeshCentral's native selected tabs (`#ffffff` background, matching icon color, and rounded left corners `6px 0 0 6px`).
- Replaced `.mselect`-only detection with dynamic sibling inspection (class + computed background diff) so clicking Chocolatey cleanly unselects the previously active MeshCentral section regardless of theme/version.
- Restored original tab classes/styles cleanly on Back and on capture-phase clicks when switching directly to another MeshCentral section.

## 1.3.5 — 2026-12-23

- Fixed an escaping bug in the generated Windows PowerShell runner where `C:\ProgramData\chocolatey\bin\choco.exe` was mangled into `C:ProgramDatachocolatey\x08inchoco.exe`, causing a `Test-Path : Illegal characters in path` CLIXML error.
- Added `$env:ChocolateyInstall` lookup and `-LiteralPath` checks via a shared `Find-ChocoExe` helper.
- Added automatic pending-reboot detection and actionable hints when an MSI package exits with code `1603`.
- Cleaned up PowerShell `ErrorRecord` serialization and stripped raw `<Objs>` CLIXML envelopes and trailing `cmd.exe` `>exit` echo lines from the Live Output Stream.

## 1.3.4 — 2026-12-23

- Fixed remote deployments staying stuck at `queued` and `Live Output Stream` staying at `Ready. Waiting for deployment output...` by dispatching validated Chocolatey PowerShell scripts through MeshCentral's native `runcommands` protocol (`type: 1, runAsUser: 0, reply: true`) and capturing replies via `hook_processAgentData` (works on every Windows MeshAgent without requiring a custom agent-core rebuild).
- Added immediate command logging on dispatch, friendly hostname resolution from MeshCentral's device DB, `already busy` error detection, 90-second slow-package notices, and 15-minute timeout handling.
- Hardened real-time log streaming with `X-Accel-Buffering: no`, 15-second SSE keep-alives, immediate `POST` response log rendering, deduplicated log sync, and a 2-second polling fallback for active jobs.
- Switched the MeshCentral plugin UI, panel wrapper, and web preview console to **Dark Mode** matching MeshCentral (`#0d1117` / `#141923` surfaces, `#262f3f` borders, `#e6edf3` text, blue accents).

## 1.3.3 — 2026-12-23

- Fixed `"Unknown plugin action"` errors when deploying, saving schedules, saving SMTP settings, or sending test emails inside MeshCentral by switching plugin POST requests to `application/x-www-form-urlencoded` and adding a multi-format body parser in `choco.js`.
- Rewrote `modules_meshcore/choco.js` in pure ES5 for full MeshAgent Duktape compatibility with `execFile` fallback, `%ALLUSERSPROFILE%` / `where.exe` detection, and real-time `SendCommand` logging as `SYSTEM`.
- Moved **Deployment Options** directly below the **Chocolatey Packages** selector so **Target MeshCentral Devices** spans the full right column.
- Collapsed all device groups by default in the tree view (auto-expanding matching groups when filtering or the preselected device's group on per-device tabs).
- Listed all queued package IDs with quick remove buttons inside **Deployment Options**.

## 1.3.2 — 2026-12-22

- Added full support for MeshCentral's **Top Interface** mode by detecting visible navigation bars (`#MainMenuMyServer`, `#MainMenu`, `#TopMenu`, horizontal `go(4)` tabs) and inserting a native-styled **Chocolatey** tab with cube icon.
- Increased the **Left Bar Interface** SVG cube icon from `26px` to `34px` to match MeshCentral's native sidebar icons.
- Added top header clearance (`positionPanel()`) when the Chocolatey panel opens so **Back to MeshCentral** is never hidden behind MeshCentral's top-right user profile menu.
- Expanded **Target MeshCentral Devices** into a larger collapsible **tree view grouped by device group** with tri-state group checkboxes, per-group select-all/online buttons, group/device filtering, and expand/collapse controls.

## 1.3.1 — 2026-12-22

- Fixed live package search against `community.chocolatey.org` by switching from OData v4 `contains()` (which returned HTTP 400) to OData v2 `Search()` and `Packages()` endpoints.
- Updated Atom XML parsing to read `<title>`, `<summary>`, and `<author><name>` fields returned by Chocolatey's live search feed and added exact/prefix relevance ranking.
- Updated both the web console and MeshCentral plugin UI to show live feed status, authors, download counts, and accurate empty-result messaging instead of silently masking searches with offline catalog items.

## 1.3.0 — 2026-12-22

- Replaced the minimal placeholder `views/choco.handlebars` with the full 4-tab ChocoMesh UI (Packages & Deploy, Live Logs, Update Schedules, Email Alerts).
- Added live MeshCentral device discovery (`view=nodes`), parsed JSON Chocolatey search (`view=search`), active job list (`view=jobs`), and SMTP settings/test email handlers inside `choco.js`.
- Matched MeshCentral's native selected left-rail tab style (light slate square background with deep blue icon) and temporarily cleared competing active rail highlights while Chocolatey is open.

## 1.2.1 — 2026-12-22

- Replaced the left-rail link text with a pure centered 24×24 SVG package icon (tooltip: `Chocolatey Software Deploy`) so it fits cleanly in MeshCentral's narrow sidebar.
- Fixed the JavaScript unsigned `siteadmin` check (`>>> 0`) and added a session user fallback resolver in `handleAdminReq` / `handleAdminPostReq` so site administrators no longer receive `403 Forbidden`.
- Added safe `registerPermissions` support so the MeshCentral plugin permissions modal loads reliably.

## 1.2.0 — 2026-12-22

- Added full MeshCentral plugin bundle directly at the repository root (`config.json`, `choco.js`, `modules_meshcore/choco.js`, `views/choco.handlebars`, `scheduler.json`, `README.md`).
- Added automated Chocolatey detection and TLS 1.2 bootstrap for Windows endpoints missing `choco.exe`.
- Added real-time Server-Sent Events (SSE) log streaming and bulk multi-machine deployment orchestration.
- Added recurring cron-style update scheduler persisted in `scheduler.json`.
- Added SMTP failure email alerts supporting MeshCentral's built-in mailserver and `nodemailer` with environment-sourced credentials.
- Added GitHub Actions workflow to publish a ready-to-install `choco-meshcentral-plugin.zip` release artifact.
