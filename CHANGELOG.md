# Changelog

All notable changes to **ChocoMesh** (`rob-infoglobe/chocomesh`) are documented in this file.

## 1.2.0 — 2026-12-22

- Added full MeshCentral plugin bundle directly at the repository root (`config.json`, `choco.js`, `modules_meshcore/choco.js`, `views/choco.handlebars`, `scheduler.json`, `README.md`).
- Added automated Chocolatey detection and TLS 1.2 bootstrap for Windows endpoints missing `choco.exe`.
- Added real-time Server-Sent Events (SSE) log streaming and bulk multi-machine deployment orchestration.
- Added recurring cron-style update scheduler persisted in `scheduler.json`.
- Added SMTP failure email alerts supporting MeshCentral's built-in mailserver and `nodemailer` with environment-sourced credentials.
- Added GitHub Actions workflow to publish a ready-to-install `choco-meshcentral-plugin.zip` release artifact.
