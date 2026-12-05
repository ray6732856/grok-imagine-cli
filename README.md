# grok-imagine-cli

**English** · [繁體中文](README.zh-TW.md)

Generate images and videos with **Grok Imagine** from the command line, using the grok.com subscription you already pay for (SuperGrok / X Premium). No xAI API key, no per-call API billing. Output is JSON, so AI agents (Claude Code, Codex, Cursor, …) can call it directly.

> [!WARNING]
> This is an **unofficial** project, not affiliated with or endorsed by xAI. It calls the private web interfaces that grok.com itself uses, which can change or break at any time. Using it may conflict with xAI's Terms of Service. Use it only with your own account, at your own risk. See [Disclaimer](#disclaimer).

## How it works

- `grok-imagine` starts a dedicated Chrome profile (`~/.grok-imagine/chrome-profile`) with a local debugging port (`127.0.0.1:9222`). You sign in to grok.com there once.
- Each command connects to that browser over the Chrome DevTools Protocol and issues requests from inside the grok.com tab. The browser handles authentication. The CLI never reads, exports or stores your cookies, and it does not forge any anti-bot tokens.
  - **Images:** `wss://grok.com/ws/imagine/listen`. It sends a `conversation.item.create` message and receives base64 JPEG frames.
  - **Videos:** `POST /rest/app-chat/conversations/new` with `modelName: "imagine-video-gen"` and a `textToVideo` or `imageToVideo` input. The NDJSON stream ends with a `videoUrl`, and the CLI downloads that MP4 from `assets.grok.com`.
  - **Image edit:** the same endpoint with `modelName: "imagine-image-edit"` and an `imageToImage` input.
  - **Video extension:** `POST /rest/app-chat/conversations/<id>/responses` with a `videoExtension` input, in the conversation the source video belongs to.
  - **Local images** are uploaded first through `POST /http/upload-file-v2/direct`, the same upload the Imagine page uses.
- Usage counts against your normal grok.com quota, and the results also appear in your Imagine history on grok.com.

## Requirements

- Node.js 18+
- Google Chrome, Chromium, Edge or Brave
- A grok.com account whose plan includes Imagine. Video needs a plan that includes video.

## Install

```bash
git clone https://github.com/ray6732856/grok-imagine-cli.git
cd grok-imagine-cli
npm install
npm link            # puts `grok-imagine` on your PATH
grok-imagine login  # sign in to grok.com in the Chrome window that opens
```

## Usage

```bash
grok-imagine quota

# upload images once and reuse their asset ids in later commands
grok-imagine upload ./character.jpg ./location.jpg

grok-imagine image "a corgi wearing sunglasses on a beach" --count 4 --aspect 1:1 --out ./out
grok-imagine image "isometric cozy cabin" --pro --out ./out

grok-imagine video "a hot air balloon drifting over green hills" \
  --aspect 16:9 --duration 6 --res 480p --out ./out

# image-to-video: animate a local image (or a grok asset id / post URL)
grok-imagine video "the corgi wags its tail" --image ./corgi.jpg --aspect 1:1 --out ./out

# edit an image with a text instruction
grok-imagine edit "make the sunglasses bright red" --image ./corgi.jpg --out ./out

# edit with reference images: the first --image is edited, the rest are references
grok-imagine edit "Turn image 1 into a photoreal film frame, keep its framing. The person is the woman from image 2, in the alley from image 3." \
  --image ./layout.png --image <characterAssetId> --image <locationAssetId> --out ./out

# extend a grok-generated video (asset id or grok.com/imagine/post/<id> URL)
grok-imagine extend "the corgi runs toward the waves" --video <assetId> --duration 6 --out ./out
```

`--image` and `--video` accept a local file path, a grok asset id, or a `grok.com/imagine/post/<id>` URL. Every result includes the new `assetId`, so commands can be chained: generate a video, then pass its `assetId` to `extend`. Extension only works on videos generated on grok.com, and the extended file contains the whole clip, original plus the new part.

| Option | Applies to | Default | Notes |
|---|---|---|---|
| `--count N` | image | 4 | number of images |
| `--aspect R` | image, video | 1:1 / 16:9 (2:3 with `--image`) | `1:1`, `2:3`, `3:2`, `9:16`, `16:9` |
| `--pro` | image | off | Pro image model |
| `--image SRC` | video, edit | | source image (enables image-to-video for `video`); repeat for `edit` to add reference images, called image 2, image 3, … in the prompt |
| `--video SRC` | extend | | source video |
| `--duration S` | video, extend | 6 | seconds (for `extend`: seconds to add) |
| `--start S` | extend | end of video | where the extension starts |
| `--res R` | video | 480p | `480p` or `720p` (plan-dependent) |
| `--out DIR` | all | `./grok-output` | output folder |
| `--timeout S` | all | 300 | give up after S seconds |

stdout is always a single JSON object, and progress messages go to stderr:

```json
{
  "ok": true,
  "type": "video",
  "prompt": "a hot air balloon drifting over green hills",
  "files": ["/abs/path/out/2026-10-18T06-50-58-video-a0a090fa.mp4"],
  "width": 752,
  "height": 416,
  "resolution": "480p"
}
```

On failure, `ok` is `false`, `error` explains why, and the exit code is 1.

### Environment variables

| Variable | Default |
|---|---|
| `GROK_CDP` | `http://127.0.0.1:9222` |
| `GROK_PROFILE` | `~/.grok-imagine/chrome-profile` |
| `GROK_CHROME` | auto-detected Chrome / Chromium / Edge / Brave |

## Use with AI agents

A ready-made skill is included at [`skills/grok-imagine/SKILL.md`](skills/grok-imagine/SKILL.md).

**Claude Code:**

```bash
mkdir -p ~/.claude/skills && cp -r skills/grok-imagine ~/.claude/skills/
```

Other agents work the same way: let the agent run `grok-imagine …` in a shell and parse the JSON.

## Workflow: consistent characters across shots

Multi-reference edit makes it possible to keep one character and one location consistent across a whole short film:

1. Generate a character reference and location references with `image`, then `upload` them once.
2. Block out each shot (for example in Blender) and render its first frame.
3. For each shot, run `edit` with the layout frame as image 1 and the character and location as image 2 and image 3. The layout fixes the framing, and the references fix who and where.
4. Animate each keyframe with `video --image`, and `extend` any shot that needs to run longer.

The CLI runs its requests from a dedicated `https://grok.com/robots.txt` tab, so browsing grok.com in the same profile won't interrupt a running generation.

## Security notes

- The debugging port binds to `127.0.0.1` only. While it is open, any local process can control that Chrome profile, so don't use this profile for other browsing, and close Chrome when you're done.
- Your grok.com session stays inside the dedicated Chrome profile and is never written anywhere else by this tool.

## Roadmap

- [x] Image-to-video
- [x] Image editing
- [x] Video extension
- [x] Multi-image references for edits
- [ ] MCP server wrapper

## Disclaimer

This software is provided for personal, interoperability and educational use with **your own** grok.com account. It does not bypass authentication, paywalls, quotas or bot protection: every request runs in your own signed-in browser and counts against your own plan. Do not use it to share, resell or pool accounts, or to evade xAI's usage policies. "Grok" and "xAI" are trademarks of their respective owners. The authors accept no liability. See [LICENSE](LICENSE).

## License

[MIT](LICENSE)
