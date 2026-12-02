# Universal Image-OCR & Input Detector

A Chrome extension (Manifest V3, Chrome 116+) that scans the current page for images and input fields, reads the text in any image using **Gemini** or **Qwen** through a browser tab where you are already logged in, and can type the answer into an input of your choice. No API keys, no backend server and no local OCR engine are needed.

Current version: **2.4.3** (see [CHANGELOG.md](CHANGELOG.md)).

## Demo

![Universal Image-OCR & Input Detector Demo](docs/demo.gif)

<video src="docs/demo.mp4" controls width="100%">
  Your viewer does not support inline video playback. <a href="docs/demo.mp4">Watch or download demo.mp4</a>.
</video>

[▶ Full walkthrough video (docs/demo.mp4)](docs/demo.mp4)

## Features

- **Scan the active tab** for every `<img>` and every `<input>` / `<textarea>`, including elements inside iframes and open Shadow DOMs. Cross-origin images are downloaded by the service worker when the page canvas refuses to export them, and SVGs are converted to PNG.
- **OCR through a chat tab.** Each image is pasted into an open `gemini.google.com` or `chat.qwen.ai` tab in a fresh chat, together with a careful "read letter by letter" prompt. The reply is returned as the OCR text. The chat tab is brought to the front only for the few seconds needed to attach and send, then your previous tab and window are restored.
- **Read twice & compare.** Optionally each image is read twice in separate chats; if the reads differ a third read breaks the tie, and the result is marked ✓, ⚠ (2 of 3) or ✗ (all differ, every read is listed).
- **Flow: image → OCR → input.** Pick an image thumbnail, an engine and an input, then press **▶ Run flow**. The image is re-captured from the page, read, and the answer is typed into the input (firing `input` / `change` events). The choice is remembered per page (host + path).
- **Automatic flow.** Tick *Run automatically when this page loads* and the flow runs on every load of that page if the chosen input is empty. If the input is later cleared it is refilled again (at most once every 5 s and 5 times per page load).
- **CAPTCHA guard.** Images and inputs that look like a CAPTCHA (`captcha`, `recaptcha`, `hcaptcha`, `turnstile`, "verification code", CAPTCHA widgets on the page, …) are marked and are never read or filled. This is a heuristic.
- **Side panel UI** with live-updating results and a rendered changelog.

## Installation

1. Clone or download this folder.
2. Open `chrome://extensions`, enable **Developer mode**.
3. Click **Load unpacked** and select the project folder.
4. Make sure the extension's *Site access* is set to **On all sites** so it can run on the page you scan and on the Gemini / Qwen tabs.
5. Log in to [gemini.google.com](https://gemini.google.com) and/or [chat.qwen.ai](https://chat.qwen.ai) in the same browser profile. The extension reuses an open tab or opens one in the background when needed.

## Usage

1. Open the page you want to read and click the extension icon. The side panel opens.
2. Press **🔄 Scan Tab**. Detected images (with thumbnails) and input fields (id, name, type, placeholder) are listed.
3. Run OCR:
   - **✨ Gemini All** / **🟠 Qwen All** reads every image, or use the per-image buttons.
   - Tick **🔁 Read twice & compare** for a more reliable (but slower) read.
4. Use the **Flow** card to read one image and fill one input, optionally automatically on every page load.
5. **📋 Changelog** shows the version history inside the panel.

Status messages (looking for the chat tab, attaching, waiting for the reply, errors) appear under the toolbar.

## Project structure

| File | Role |
|------|------|
| `manifest.json` | MV3 manifest: permissions (`activeTab`, `scripting`, `storage`, `tabs`, `sidePanel`), content scripts, side panel. |
| `background.js` | Service worker. Merges per-frame scans, downloads cross-origin images, drives the OCR queue per provider (`CHAT_PROVIDERS`), finds/opens the chat tab, manages focus hand-off between chat tabs, runs the manual and automatic Flow and fills inputs via `chrome.scripting.executeScript`. |
| `content.js` | Runs on every page except the chat sites (all frames). Finds images and inputs (deep query through Shadow DOM), exports images to data URLs, flags CAPTCHAs, re-scans on DOM changes, re-captures a single image on demand and watches the Flow input for clears. |
| `chat_ocr.js` | Runs on `gemini.google.com` and `chat.qwen.ai` at `document_start`. Enhances the image for OCR (upscale, grayscale, contrast stretch, margin), pastes it into the composer, types the prompt, sends, waits for the reply to settle and returns its text over a long-lived Port. Site selectors live in its `SITES` table. |
| `popup.html` / `popup.js` | Side panel UI: Flow card, toolbar, image and input results, changelog renderer. |
| `CHANGELOG.md` | Version history; also rendered in the panel (declared as a web-accessible resource). |
| `GEMINI.md` | Contribution rules for versioning (see below). |

### Message flow

- `content.js` → background: `store_frame_scan`, `fetch_image_dataurl`, `input_cleared`
- `popup.js` → background: `run_chat_ocr` (`provider`, `indices`, `doubleCheck`), `run_flow`
- background → `content.js`: `capture_image`, `watch_input`
- background ↔ `chat_ocr.js` over the `chat-ocr-channel` Port: `ping`/`pong`, `extract_image`, `focus_request`/`focus_ack`/`focus_release`

### Storage keys (`chrome.storage.local`)

- `ocrScanResults` – combined scan of the current tab (images with OCR results, inputs, status line)
- `ocrFrameScans` – per-frame scans used to build the combined list
- `ocrFlows` – saved Flow choice per page key (image selector, input selector, engine, auto flag)
- `ocrDoubleCheck` – the "Read twice & compare" setting

## Limitations

- OCR depends on the live Gemini / Qwen web UIs; if they change their markup, the selectors in `chat_ocr.js` may need updating.
- You must be logged in to the chat site; the extension does not handle authentication.
- Images are sent to Google / Alibaba services; do not use it on sensitive content.
- The CAPTCHA detection is heuristic and the extension intentionally refuses to read or fill anything it believes is a CAPTCHA.

## Contributing

Per `GEMINI.md`: after **every** change bump the version in `manifest.json` (patch for fixes, minor for features, major for breaking changes) and add a matching entry to `CHANGELOG.md`.
