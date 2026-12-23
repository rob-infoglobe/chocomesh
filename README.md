# Chocolatey Software Deploy (MeshCentral Plugin)

Version: `1.2.0` · Plugin Key: `choco` · Repository: [https://github.com/rob-infoglobe/chocomesh](https://github.com/rob-infoglobe/chocomesh)

A production-ready MeshCentral plugin for remote Windows software deployment via Chocolatey with live log streaming, automated Chocolatey bootstrapping, bulk multi-machine targeting, scheduled updates, and email alerts for failed installations.

## Quick Install via MeshCentral Admin

In MeshCentral, open **My Server -> Plugins -> Add Plugin** and paste the plugin config URL:

```
https://github.com/rob-infoglobe/chocomesh/raw/main/config.json
```

> **Tip:** Because this repository also hosts the web preview console (`"type": "module"` in the root `package.json`), use the packaged `choco-meshcentral-plugin.zip` from the **GitHub Actions / Releases** tab (built by `.github/workflows/release-plugin.yml`) or copy only `config.json`, `choco.js`, `modules_meshcore/`, `views/`, `scheduler.json`, and `plugin/package.json` (renamed to `package.json`) into `meshcentral-data/plugins/choco/`.

## Where the Interface Appears in MeshCentral

- **Top-level "Chocolatey" tab**: Injected directly into MeshCentral's main navigation sidebar via `onWebUIStartupEnd` so you can open bulk deployment, live logs, and schedules without navigating into **My Server -> Plugins**.
- **Per-device "Chocolatey" tab**: Registered on every Windows device view via `pluginHandler.registerPluginTab` right beside *General*, *Desktop*, *Terminal*, and *Files*, pre-targeted to that device.

## Included Files

- `config.json` — MeshCentral plugin manifest and default settings (SMTP, bootstrap URL, concurrency).
- `package.json` — Optional dependency manifest (`nodemailer` for custom SMTP failure alerts).
- `choco.js` — Server-side MeshCentral plugin module (HTTP handlers, OData search proxy, bulk orchestrator, scheduler, SMTP mailer).
- `modules_meshcore/choco.js` — Windows MeshAgent module (detects/bootstraps Chocolatey, validates package IDs, streams live stdout/stderr).
- `views/choco.handlebars` — Embedded MeshCentral admin view connected to the live SSE event stream.
- `scheduler.json` — Exported automated update schedules.

## Installation Steps

1. **Enable Plugins in MeshCentral**  
   In your `meshcentral-data/config.json`, enable the plugin loader:
   ```json
   {
     "settings": {
       "plugins": {
         "enabled": true
       }
     }
   }
   ```

2. **Extract the Plugin**  
   Unzip this archive into your MeshCentral plugins directory:
   ```bash
   mkdir -p meshcentral-data/plugins/choco
   unzip choco-meshcentral-plugin.zip -d meshcentral-data/plugins/choco
   ```

3. **Install Optional SMTP Dependency** (skip if using MeshCentral's built-in mailserver)
   ```bash
   cd meshcentral-data/plugins/choco
   npm install --production
   ```

4. **Configure SMTP Secret via Environment Variable**  
   Never store raw SMTP passwords inside `config.json`. Export the password before launching MeshCentral:
   ```bash
   export CHOCOMESH_SMTP_PASS="your-app-password"
   ```

5. **Restart MeshCentral**  
   Restart the MeshCentral service. Open **My Server -> Plugins -> Chocolatey Software Deploy** to verify the plugin loaded cleanly.

## Security Safeguards

- All package IDs are strictly validated against `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/` before execution.
- Commands invoke `spawn(chocoPath, args, { shell: false })` to avoid shell injection.
- Admin permissions are checked server-side on every GET and POST request.
- SMTP passwords are read exclusively from `process.env.CHOCOMESH_SMTP_PASS`.

