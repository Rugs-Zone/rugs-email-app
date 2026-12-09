# Rugs Email for Windows

The Windows app around the live Rugs Email page (https://www.rugserp.com/mail.html). No mail rules live here.

- Source of the app: `main.js` (window, tray, updates), `offline.js` (mail saved on this PC), `ui.js` (desktop look), `preload.js`, `seal.js`, `pst.js`, `outbox*`.
- Desktop-only page fixes go to `desk/live.js` in the Workspace repo - they reach every PC with no new version (1.8.5+).
- New app version: change `version` in package.json, push, then run **Actions -> Build Rugs Email for Windows** (or push a tag `v1.x.y`). It makes a **draft** release; press **Publish** when it has been checked. PCs then update by themselves when idle.
