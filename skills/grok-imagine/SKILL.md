---
name: grok-imagine
description: Generate images or short videos with Grok Imagine using the user's own grok.com subscription (no API key) via the `grok-imagine` CLI. Use when the user asks to generate an image or video with Grok, or needs an AI image/video asset (生圖、生影片).
---

# grok-imagine

`grok-imagine` drives a dedicated, logged-in Chrome profile on grok.com. stdout is always JSON; progress goes to stderr.

## Commands
- `grok-imagine quota` — availability flags for image / video / video720p.
- `grok-imagine image "<prompt>" --count 4 --aspect 1:1 [--pro] --out <dir>` — about 10 s. Aspects: 1:1, 2:3, 3:2, 9:16, 16:9.
- `grok-imagine video "<prompt>" --aspect 16:9 --duration 6 --res 480p --out <dir>` — 30–120 s; use a shell timeout of at least 300 s. `--res 720p` is available on plans that include it.

Read the `files` array from the JSON result and show or use those paths.

## Failures
- `Not signed in to grok.com` → run `grok-imagine login` and ask the user to sign in in the Chrome window that opens. Never type the user's password.
- `moderated` → the prompt was filtered; rephrase.
- HTTP errors or missing media after a grok.com update → the unofficial interface may have changed; report it instead of retrying in a loop.

Every call spends the user's subscription quota, so generate only what was asked for.
