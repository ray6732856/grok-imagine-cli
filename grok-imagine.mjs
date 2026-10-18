#!/usr/bin/env node
// grok-imagine: generate images / videos with your Grok subscription (grok.com session)
// from the command line. Requests run inside a dedicated, logged-in Chrome profile,
// so the browser handles auth; nothing reads or stores your cookies.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CDP = process.env.GROK_CDP || 'http://127.0.0.1:9222';
const PROFILE = process.env.GROK_PROFILE || path.join(os.homedir(), '.grok-imagine', 'chrome-profile');
const CHROME = process.env.GROK_CHROME || findChrome();
const WORK_URL = 'https://grok.com/robots.txt';

function findChrome() {
  const candidates = {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ],
    win32: [
      `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
  }[process.platform] || [];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0] || 'google-chrome';
}

const HELP = `grok-imagine — Grok Imagine via your SuperGrok subscription

Usage:
  grok-imagine login                         open the dedicated Chrome to sign in to grok.com
  grok-imagine quota                         show remaining-availability flags
  grok-imagine upload <file>...              upload images, print their asset ids for reuse
  grok-imagine image "<prompt>" [options]    generate images
      --count N        number of images (default 4)
      --aspect R       2:3 | 3:2 | 1:1 | 9:16 | 16:9 (default 1:1)
      --pro            use the Pro image model
  grok-imagine video "<prompt>" [options]    generate a video
      --image SRC      animate this image instead (image-to-video)
      --aspect R       (default 16:9)
      --duration S     seconds, 6 or 10 (default 6)
      --res R          480p | 720p (default 480p)
  grok-imagine edit "<prompt>" --image SRC   edit an image with a text instruction
      --image SRC2 ... repeat to add reference images (characters, scenes);
                       refer to them in the prompt as image 2, image 3, ...
  grok-imagine extend "<prompt>" --video SRC extend a generated video
      --duration S     seconds to add (default 6)
      --start S        extend from this time (default: end of the video)
  SRC is a local file path, a grok asset id, or a grok.com/imagine/post/<id> URL
  (extend only accepts videos generated on grok.com).
Common:
      --out DIR        output directory (default ./grok-output)
      --timeout S      give up after S seconds (default 300)

Prints a JSON result to stdout: { ok, files: [...], ... }.`;

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--pro') opts.pro = true;
    else if (a === '--image') { (opts.images ||= []).push(rest[++i]); opts.image ||= opts.images[0]; }
    else if (a.startsWith('--')) opts[a.slice(2)] = rest[++i];
    else opts._.push(a);
  }
  return { cmd, opts };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.error('[grok-imagine]', ...a);

async function cdpUp() {
  try { return (await fetch(`${CDP}/json/version`)).ok; } catch { return false; }
}

async function ensureChrome(url = 'https://grok.com/imagine') {
  if (await cdpUp()) return;
  fs.mkdirSync(PROFILE, { recursive: true });
  const port = new URL(CDP).port;
  log('starting Chrome with profile', PROFILE);
  spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`, url],
    { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 30; i++) { if (await cdpUp()) return; await sleep(500); }
  throw new Error(`Chrome did not open a debugging port at ${CDP}`);
}

async function grokPage(browser) {
  // Work from a dedicated tab on a static grok.com URL: same origin and cookies as the app,
  // but no single-page-app navigation that could tear down a running request.
  const ctx = browser.contexts()[0];
  let page = ctx.pages().find((p) => p.url() === WORK_URL);
  if (!page) {
    page = await ctx.newPage();
    await page.goto(WORK_URL, { waitUntil: 'domcontentloaded' });
  }
  const session = await page.evaluate(async () => {
    const r = await fetch('/api/auth/session', { credentials: 'include' });
    return r.ok ? r.json() : null;
  });
  if (!session || !(session.user || session.session)) throw new Error('Not signed in to grok.com. Run: grok-imagine login');
  return { ctx, page };
}

function outDir(opts) {
  const dir = path.resolve(opts.out || 'grok-output');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function stamp() { return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); }

async function cmdQuota(page) {
  return page.evaluate(async () => {
    const r = await fetch('/rest/media/imagine/quota_info', {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json' }, body: '{}',
    });
    return r.json();
  });
}

// Images stream over wss://grok.com/ws/imagine/listen: we send conversation.item.create
// and receive "json" status frames plus "image" frames carrying base64 JPEG blobs
// (a preview first, then the final image).
async function cmdImage(page, prompt, opts) {
  const params = {
    prompt,
    aspect: opts.aspect || '1:1',
    count: Number(opts.count || 4),
    pro: !!opts.pro,
    timeoutMs: Number(opts.timeout || 300) * 1000,
  };
  const res = await page.evaluate((p) => new Promise((resolve) => {
    const ws = new WebSocket('wss://grok.com/ws/imagine/listen');
    const jobs = {}; // job_id -> { status, meta, blob }
    let lastJob = null;
    const requestId = crypto.randomUUID();
    const done = (extra) => { try { ws.close(); } catch {} resolve({ jobs, ...extra }); };
    const timer = setTimeout(() => done({ error: 'timeout' }), p.timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({
      type: 'conversation.item.create',
      timestamp: Date.now(),
      item: { type: 'message', content: [{
        requestId, text: p.prompt, type: 'input_text',
        properties: {
          section_count: 0, is_kids_mode: false, enable_nsfw: true, skip_upsampler: false,
          enable_side_by_side: false, is_initial: false, aspect_ratio: p.aspect,
          enable_pro: p.pro, num_generations: p.count, enable_watermark: false,
        },
      }] },
    }));
    ws.onerror = () => { clearTimeout(timer); done({ error: 'websocket error' }); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.method === 'ping') { ws.send(JSON.stringify({ method: 'pong', ts_ms: m.ts_ms })); return; }
      if (m.type === 'json' && m.request_id === requestId) {
        lastJob = m.job_id;
        const j = (jobs[m.job_id] ||= {});
        j.status = m.current_status;
        j.meta = { width: m.width, height: m.height, model: m.model_name, moderated: m.moderated };
      } else if (m.type === 'image') {
        const id = m.job_id || m.image_id || lastJob;
        if (id && jobs[id]) jobs[id].blob = m.blob;
      } else if (m.type === 'error') {
        clearTimeout(timer); done({ error: m.message || JSON.stringify(m) });
        return;
      }
      const all = Object.values(jobs);
      if (all.length >= p.count && all.every((j) => j.status === 'completed' && j.blob)) {
        // give the final image frames a moment to land after the last "completed"
        setTimeout(() => { clearTimeout(timer); done({}); }, 1500);
      }
    };
  }), params);

  const dir = outDir(opts);
  const files = [];
  const base = stamp();
  Object.entries(res.jobs).forEach(([id, j], i) => {
    if (!j.blob || j.meta?.moderated) return;
    const f = path.join(dir, `${base}-img${i + 1}-${id.slice(0, 8)}.jpg`);
    fs.writeFileSync(f, Buffer.from(j.blob, 'base64'));
    files.push(f);
  });
  return { ok: files.length > 0, type: 'image', prompt, files, error: res.error };
}

// Everything except plain image generation goes through the app-chat REST API, which
// answers with an NDJSON stream. Returns the parsed lines (or an error).
async function postStream(page, url, body, timeoutMs) {
  return page.evaluate(async ({ url, body, timeoutMs }) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        method: 'POST', credentials: 'include', signal: ac.signal,
        headers: { 'content-type': 'application/json', 'x-xai-request-id': crypto.randomUUID() },
        body: JSON.stringify(body),
      });
      const text = await resp.text();
      if (!resp.ok) return { error: `HTTP ${resp.status}: ${text.slice(0, 500)}` };
      const lines = [];
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try { lines.push(JSON.parse(line)); } catch {}
      }
      return { lines };
    } catch (e) { return { error: String(e) }; } finally { clearTimeout(t); }
  }, { url, body, timeoutMs });
}

// Some endpoints wrap results in result.response, others (conversation follow-ups) don't.
const resultOf = (m) => m.result?.response || m.result || {};
const streamError = (lines) => lines.map((m) => m.error?.message || (m.error && JSON.stringify(m.error))).find(Boolean);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// SRC → grok asset id: upload a local file, or take an id / post URL as-is.
async function resolveAsset(page, src) {
  if (!src) throw new Error('missing --image / --video');
  if (fs.existsSync(src)) return uploadFile(page, src);
  const m = String(src).match(UUID);
  if (m) return m[0];
  throw new Error(`not a file, asset id or grok.com post URL: ${src}`);
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff' };

// Same multipart upload the Imagine page uses (POST /http/upload-file-v2/direct).
async function uploadFile(page, file) {
  const mime = MIME[path.extname(file).toLowerCase()];
  if (!mime) throw new Error(`unsupported image type: ${file}`);
  log('uploading', path.basename(file));
  const r = await page.evaluate(async ({ b64, mime, name }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const fd = new FormData();
    fd.append('file', new Blob([bytes], { type: mime }), name);
    const resp = await fetch('/http/upload-file-v2/direct', { method: 'POST', credentials: 'include', body: fd });
    const text = await resp.text();
    return resp.ok ? { json: JSON.parse(text) } : { error: `upload HTTP ${resp.status}: ${text.slice(0, 300)}` };
  }, { b64: fs.readFileSync(file).toString('base64'), mime, name: path.basename(file) });
  if (r.error) throw new Error(r.error);
  const id = r.json.fileMetadata?.fileMetadataId;
  if (!id) throw new Error('upload returned no file id');
  return id;
}

async function assetInfo(page, id) {
  const r = await page.evaluate(async (id) => {
    const resp = await fetch(`/rest/assets/${id}`, { credentials: 'include' });
    return resp.ok ? resp.json() : { error: `HTTP ${resp.status}` };
  }, id);
  if (r.error) throw new Error(`asset ${id}: ${r.error}`);
  return r;
}

async function download(ctx, key) {
  const url = `https://assets.grok.com/${key}`;
  const dl = await ctx.request.get(url, { headers: { referer: 'https://grok.com/' } });
  if (!dl.ok()) throw new Error(`download HTTP ${dl.status()} for ${url}`);
  return { url, buf: await dl.body() };
}

// Duration in seconds from the MP4 movie header (mvhd).
function mp4Duration(buf) {
  const i = buf.indexOf(Buffer.from('mvhd'));
  if (i < 0) return null;
  const v = buf[i + 4];
  const scale = v === 1 ? buf.readUInt32BE(i + 24) : buf.readUInt32BE(i + 16);
  const dur = v === 1 ? Number(buf.readBigUInt64BE(i + 28)) : buf.readUInt32BE(i + 20);
  return scale ? dur / scale : null;
}

async function finishVideo(ctx, r, type, prompt, opts, extra = {}) {
  const fail = (error) => ({ ok: false, type, prompt, files: [], error, ...extra });
  if (r.error) return fail(r.error);
  const video = r.lines.map((m) => resultOf(m).streamingVideoGenerationResponse).filter((v) => v?.videoUrl).pop();
  if (!video) return fail(streamError(r.lines) || 'no video in response');
  if (video.moderated) return fail('moderated');
  const { url, buf } = await download(ctx, video.videoUrl);
  const f = path.join(outDir(opts), `${stamp()}-${type}-${video.videoId.slice(0, 8)}.mp4`);
  fs.writeFileSync(f, buf);
  return {
    ok: true, type, prompt, files: [f], url, assetId: video.videoId,
    width: video.width, height: video.height, resolution: video.resolutionName,
    duration: mp4Duration(buf), ...extra,
  };
}

// Text-to-video and image-to-video: POST /rest/app-chat/conversations/new with
// modelName imagine-video-gen. The final streamingVideoGenerationResponse has videoUrl.
async function cmdVideo(ctx, page, prompt, opts) {
  const common = {
    prompt,
    aspectRatio: opts.aspect || (opts.image ? '2:3' : '16:9'),
    duration: Number(opts.duration || 6),
    resolutionName: opts.res || '480p',
  };
  const mediaGenInput = opts.image
    ? { imageToVideo: { ...common, inputAssets: [await resolveAsset(page, opts.image)], mode: 'custom' } }
    : { textToVideo: common };
  const body = {
    modelName: 'imagine-video-gen',
    message: `${prompt} --mode=custom`,
    enableImageStreaming: true,
    enableSideBySide: false,
    sendFinalMetadata: true,
    responseMetadata: { experiments: [], modelConfigOverride: { modelMap: {} } },
    mediaGenInput,
    kind: 'CONVERSATION_KIND_IMAGINE',
  };
  const r = await postStream(page, '/rest/app-chat/conversations/new', body, Number(opts.timeout || 300) * 1000);
  return finishVideo(ctx, r, 'video', prompt, opts);
}

// Image edit: same endpoint, modelName imagine-image-edit with imageToImage input.
async function cmdEdit(ctx, page, prompt, opts) {
  // Several --image flags: the first is edited, the rest are references (like @ in the web UI).
  if (!opts.images?.length) throw new Error('missing --image');
  const assetIds = [];
  for (const src of opts.images) assetIds.push(await resolveAsset(page, src));
  const assetId = assetIds[0];
  const body = {
    modelName: 'imagine-image-edit',
    message: prompt,
    enableImageStreaming: true,
    enableSideBySide: false,
    sendFinalMetadata: true,
    responseMetadata: { modelConfigOverride: { modelMap: { imageEditModel: 'imagine' } } },
    mediaGenInput: { imageToImage: { prompt, inputAssets: assetIds } },
    kind: 'CONVERSATION_KIND_IMAGINE',
  };
  const r = await postStream(page, '/rest/app-chat/conversations/new', body, Number(opts.timeout || 300) * 1000);
  const fail = (error) => ({ ok: false, type: 'edit', prompt, files: [], error });
  if (r.error) return fail(r.error);
  const finals = {};
  for (const m of r.lines) {
    const img = resultOf(m).streamingImageGenerationResponse;
    if (img?.progress === 100 && img.imageUrl && !img.moderated) finals[img.imageIndex ?? 0] = img;
  }
  const imgs = Object.values(finals);
  if (!imgs.length) return fail(streamError(r.lines) || 'no edited image in response (moderated?)');
  const dir = outDir(opts);
  const base = stamp();
  const files = [];
  for (const [i, img] of imgs.entries()) {
    const { buf } = await download(ctx, img.imageUrl);
    const f = path.join(dir, `${base}-edit${i + 1}-${img.imageId.slice(0, 8)}.jpg`);
    fs.writeFileSync(f, buf);
    files.push(f);
  }
  return { ok: true, type: 'edit', prompt, files, sourceAssetIds: assetIds, assetIds: imgs.map((i) => i.assetId || i.imageId) };
}

// Video extension: POST /rest/app-chat/conversations/<id>/responses with videoExtension,
// in the conversation the source video belongs to, starting at its current end.
async function cmdExtend(ctx, page, prompt, opts) {
  const videoId = await resolveAsset(page, opts.video);
  const info = await assetInfo(page, videoId);
  if (!String(info.mimeType).startsWith('video/')) throw new Error(`asset ${videoId} is not a video`);
  const conversationId = info.currentConversationId || info.sourceConversationId;
  if (!conversationId) throw new Error('could not find the conversation for this video (only grok.com-generated videos can be extended)');
  let start = opts.start != null ? Number(opts.start) : null;
  if (start == null) start = mp4Duration((await download(ctx, info.key)).buf);
  if (!start) throw new Error('could not read the video length; pass --start <seconds>');
  const body = {
    message: `${prompt} --mode=custom`,
    modelName: 'imagine-video-gen',
    enableImageStreaming: true,
    enableSideBySide: false,
    sendFinalMetadata: true,
    mediaGenInput: { videoExtension: {
      prompt, inputAssets: [videoId], duration: Number(opts.duration || 6), videoExtensionStartTime: start,
    } },
  };
  const r = await postStream(page, `/rest/app-chat/conversations/${conversationId}/responses`, body, Number(opts.timeout || 300) * 1000);
  return finishVideo(ctx, r, 'extend', prompt, opts, { sourceAssetId: videoId });
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); return; }
  if (cmd === 'login') {
    await ensureChrome('https://grok.com/');
    console.log(JSON.stringify({ ok: true, message: 'Sign in to grok.com in the Chrome window that opened.' }));
    return;
  }
  const prompt = opts._.join(' ').trim();
  if (['image', 'video', 'edit', 'extend', 'upload'].includes(cmd) && !prompt) throw new Error('missing prompt');
  await ensureChrome();
  const browser = await chromium.connectOverCDP(CDP);
  try {
    const { ctx, page } = await grokPage(browser);
    let out;
    if (cmd === 'quota') out = { ok: true, quota: await cmdQuota(page) };
    else if (cmd === 'upload') {
      const files = [];
      for (const f of opts._) files.push({ file: path.resolve(f), assetId: await uploadFile(page, f) });
      out = { ok: files.length > 0, type: 'upload', files };
    }
    else if (cmd === 'image') { log('generating images…'); out = await cmdImage(page, prompt, opts); }
    else if (cmd === 'video') { log('generating video (this can take a minute or two)…'); out = await cmdVideo(ctx, page, prompt, opts); }
    else if (cmd === 'edit') { log('editing image…'); out = await cmdEdit(ctx, page, prompt, opts); }
    else if (cmd === 'extend') { log('extending video (this can take a minute or two)…'); out = await cmdExtend(ctx, page, prompt, opts); }
    else throw new Error(`unknown command: ${cmd}\n\n${HELP}`);
    console.log(JSON.stringify(out, null, 2));
    if (!out.ok) process.exitCode = 1;
  } finally {
    await browser.close(); // disconnects only; the Chrome window keeps running
  }
}

main().catch((e) => { console.log(JSON.stringify({ ok: false, error: e.message })); process.exit(1); });
