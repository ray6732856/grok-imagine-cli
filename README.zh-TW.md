# grok-imagine-cli

[English](README.md) · **繁體中文**

用你本來就有付費的 grok.com 訂閱（SuperGrok / X Premium），在命令列用 **Grok Imagine** 生圖、生影片。不需要 xAI API key，也不會產生 API 的按次計費。輸出格式是 JSON，Claude Code、Codex、Cursor 等 AI agent 可以直接呼叫。

> [!WARNING]
> 這是**非官方**專案，與 xAI 沒有任何關係，也未經 xAI 認可。它呼叫的是 grok.com 網頁版自己用的內部介面，隨時可能變動或失效。使用它可能違反 xAI 的服務條款，請只用在自己的帳號上，風險自負。詳見[免責聲明](#免責聲明)。

## 運作方式

- `grok-imagine` 會開一個專用的 Chrome profile（`~/.grok-imagine/chrome-profile`），並開啟本機 debug port（`127.0.0.1:9222`）。你只要在裡面登入 grok.com 一次。
- 每個指令都透過 Chrome DevTools Protocol 連上這個瀏覽器，再從 grok.com 分頁內部送出請求。登入驗證交給瀏覽器處理，CLI 不會讀取、匯出或儲存你的 cookie，也不會偽造任何防機器人參數。
  - **圖片**：`wss://grok.com/ws/imagine/listen`，送出 `conversation.item.create`，收到 base64 編碼的 JPEG。
  - **影片**：`POST /rest/app-chat/conversations/new`（`modelName: "imagine-video-gen"`，輸入為 `textToVideo` 或 `imageToVideo`），NDJSON 串流最後會給 `videoUrl`，CLI 再從 `assets.grok.com` 下載 MP4。
  - **改圖**：同一個端點，`modelName: "imagine-image-edit"`，輸入為 `imageToImage`。
  - **延長影片**：在原影片所屬的對話送 `POST /rest/app-chat/conversations/<id>/responses`，輸入為 `videoExtension`。
  - **本機圖片**會先透過 `POST /http/upload-file-v2/direct` 上傳，和 Imagine 網頁用的是同一個上傳介面。
- 用量算在你 grok.com 原本的額度裡，生成結果也會出現在 grok.com 的 Imagine 紀錄中。

## 需求

- Node.js 18 以上
- Google Chrome、Chromium、Edge 或 Brave 任一
- 方案包含 Imagine 的 grok.com 帳號，生影片需要方案有包含影片功能

## 安裝

```bash
git clone https://github.com/roy6732856/grok-imagine-cli.git
cd grok-imagine-cli
npm install
npm link            # 把 grok-imagine 指令加到 PATH
grok-imagine login  # 在跳出的 Chrome 視窗登入 grok.com
```

## 用法

```bash
grok-imagine quota

# 先上傳圖片一次，之後的指令重複使用它們的素材 ID
grok-imagine upload ./character.jpg ./location.jpg

grok-imagine image "a corgi wearing sunglasses on a beach" --count 4 --aspect 1:1 --out ./out
grok-imagine image "isometric cozy cabin" --pro --out ./out

grok-imagine video "a hot air balloon drifting over green hills" \
  --aspect 16:9 --duration 6 --res 480p --out ./out

# 圖生影片：讓本機圖片動起來（也可以給 grok 素材 ID 或貼文網址）
grok-imagine video "the corgi wags its tail" --image ./corgi.jpg --aspect 1:1 --out ./out

# 用文字指令改圖
grok-imagine edit "make the sunglasses bright red" --image ./corgi.jpg --out ./out

# 加參考圖改圖：第一個 --image 是要改的圖，後面的都是參考圖
grok-imagine edit "Turn image 1 into a photoreal film frame, keep its framing. The person is the woman from image 2, in the alley from image 3." \
  --image ./layout.png --image <characterAssetId> --image <locationAssetId> --out ./out

# 延長 grok 生成的影片（素材 ID 或 grok.com/imagine/post/<id> 網址）
grok-imagine extend "the corgi runs toward the waves" --video <assetId> --duration 6 --out ./out
```

`--image` 和 `--video` 可以是本機檔案路徑、grok 素材 ID，或 `grok.com/imagine/post/<id>` 網址。每個結果都會附上新的 `assetId`，所以指令可以串接：先生影片，再把它的 `assetId` 交給 `extend`。延長只支援在 grok.com 上生成的影片，輸出檔是原片加上延長段的完整影片。

| 參數 | 適用 | 預設 | 說明 |
|---|---|---|---|
| `--count N` | 圖片 | 4 | 張數 |
| `--aspect R` | 圖片、影片 | 1:1 / 16:9（有 `--image` 時 2:3） | `1:1`、`2:3`、`3:2`、`9:16`、`16:9` |
| `--pro` | 圖片 | 關 | 使用 Pro 圖片模型 |
| `--image SRC` | 影片、改圖 | | 來源圖片（用在 `video` 時就是圖生影片）；`edit` 可以重複給，加入參考圖，提示詞裡稱為 image 2、image 3… |
| `--video SRC` | 延長 | | 來源影片 |
| `--duration S` | 影片、延長 | 6 | 秒數（`extend` 為要增加的秒數） |
| `--start S` | 延長 | 影片結尾 | 從第幾秒開始延長 |
| `--res R` | 影片 | 480p | `480p` 或 `720p`（視方案而定） |
| `--out DIR` | 全部 | `./grok-output` | 輸出資料夾 |
| `--timeout S` | 全部 | 300 | 超過 S 秒就放棄 |

stdout 一定是一個 JSON 物件，進度訊息輸出到 stderr。失敗時 `ok` 為 `false`，`error` 會寫原因，exit code 為 1。

### 環境變數

| 變數 | 預設 |
|---|---|
| `GROK_CDP` | `http://127.0.0.1:9222` |
| `GROK_PROFILE` | `~/.grok-imagine/chrome-profile` |
| `GROK_CHROME` | 自動偵測 Chrome / Chromium / Edge / Brave |

## 給 AI agent 使用

專案附了現成的 skill：[`skills/grok-imagine/SKILL.md`](skills/grok-imagine/SKILL.md)。

**Claude Code：**

```bash
mkdir -p ~/.claude/skills && cp -r skills/grok-imagine ~/.claude/skills/
```

其他 agent 的用法相同：讓它在 shell 執行 `grok-imagine …`，再解析輸出的 JSON。

## 工作流程：讓多個鏡頭的人物保持一致

有了多張參考圖改圖，就能讓一整支短片裡的人物和場景保持一致：

1. 用 `image` 生出人物參考圖和場景參考圖，再用 `upload` 上傳一次。
2. 把每個鏡頭排好位置（例如用 Blender），算出第一格畫面。
3. 每個鏡頭都跑一次 `edit`：構圖畫面當 image 1，人物和場景當 image 2、image 3。構圖決定畫面怎麼拍，參考圖決定拍的是誰、在哪裡。
4. 用 `video --image` 把每張關鍵影格轉成影片，需要更長的鏡頭再用 `extend` 延長。

CLI 會在專用的 `https://grok.com/robots.txt` 分頁裡送出請求，所以在同一個 profile 裡瀏覽 grok.com，不會中斷正在跑的生成。

## 安全注意事項

- debug port 只綁定 `127.0.0.1`。不過 port 開著的時候，本機任何程式都能控制這個 Chrome profile，所以不要拿它瀏覽其他網站，用完就把 Chrome 關掉。
- 你的 grok.com 登入狀態只存在專用的 Chrome profile 裡，這個工具不會把它寫到其他地方。

## 待辦

- [x] 圖生影片
- [x] 改圖
- [x] 延長影片
- [x] 改圖支援多張參考圖
- [ ] 包成 MCP server

## 免責聲明

本軟體僅供你用**自己的** grok.com 帳號做個人使用、互通性研究與教育用途。它不會繞過登入驗證、付費牆、額度限制或防機器人機制：每個請求都在你自己已登入的瀏覽器裡執行，並計入你自己的方案額度。請勿用來分享、轉售或共用帳號，也不要用來規避 xAI 的使用政策。「Grok」與「xAI」為各自所有者的商標。作者不承擔任何責任。詳見 [LICENSE](LICENSE)。

## 授權

[MIT](LICENSE)
