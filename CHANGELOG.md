# Changelog

## 2.4.7 – 2026-12-06
- **Fix:** Side panel now properly clears and reloads results when switching tabs. Added `chrome.tabs.onActivated` and `chrome.tabs.onUpdated` listeners to track the active tab. Scan results are now stored with `tabId` so the panel only shows data for the current tab. Navigating to a new URL in the same tab also clears stale results.

## 2.4.6 – 2026-12-06
- **Security fix:** Fixed credential leakage in cross-origin image fetch. The service worker no longer sends cookies to third-party domains when downloading images; credentials are only used for same-origin requests.
- **New feature:** Extended auto-flow to detect and click buttons. The Flow card now includes a Button selector (optional). After filling the input, the extension can click a chosen button (e.g., "Submit", "Login", "Search") to complete the form submission. This works for both manual and automatic flows.
- **Button detection:** Content script now scans for `<button>` elements (including inside Shadow DOM and iframes) and reports them alongside images and inputs.
- **CAPTCHA guard for buttons:** Buttons that look like CAPTCHA controls (by id, name, class, aria-label, data-sitekey, etc.) are marked and never clicked.

## 2.4.5 – 2026-12-02
- Replaced the 15 s highlight clip in `docs/demo.gif` with a full-walkthrough animated GIF (`800×466`, ~54 s at 2× speed, 3.2 MB) covering all 6 steps.

## 2.4.4 – 2026-12-02
- Replaced the relative `docs/demo.mp4` link in `README.md` with the GitHub `user-attachments` URL so the full demo video renders an inline playable player directly on GitHub.

## 2.4.3 – 2026-12-02
- Embedded `docs/demo.gif` and `docs/demo.mp4` directly in the `## Demo` section of `README.md`.

## 2.4.2 – 2026-12-02
- Removed the demo video generation/embedding section from `README.md` and updated the README version reference.

## 2.4.1 – 2026-12-02
- Added `demo.html`, a self-contained demo page featuring 6 tilted/angled sample images (`-12°`, `+9°`, `-7°`, `+15°`, `-18°`, `+5°`) rendered as PNGs alongside matching `<input>` / `<textarea>` fields, plus **↻ Generate New Codes** and **Clear All Inputs** controls for testing and video recording.

## 2.4.0 – 2026-12-02
- **Automatic flow refills a cleared input.** With **Run automatically when this page loads** on, the extension now keeps watching the chosen input after the page loads. If the input is cleared (by you, or by the page after you click or select something) and stays empty for 1 second, the flow runs again: it takes the newest copy of the image, reads it and fills the input.
  - It re-runs at most once every 5 seconds and at most 5 times per page load, so it can never loop. A reload starts the count again.
  - The watcher checks the value every 0.5 s, so it also notices clears made by page scripts, which fire no events.
  - It stops watching, and nothing runs, on CAPTCHA pages and inputs.

## 2.3.1 – 2026-12-01
- **Run flow reads the newest image.** The **▶ Run flow** button now re-captures the chosen image from the page right before OCR, the same way the automatic flow does. Before, it sent the copy from the last scan, so a changed or reloaded image was not used. The new copy replaces the stored one (the thumbnail updates) and old OCR answers for that image are cleared. CAPTCHA images are refused.
- Turned the per-element CAPTCHA check (`looksLikeCaptcha`) in `content.js` back on again; its return lines had been commented out a second time.

## 2.3.0 – 2026-12-01
- **Flow image picker shows the images.** The Flow card now shows thumbnails of the scanned images instead of long element selectors; click one to choose it. The chosen image has a green border. CAPTCHA images show as "🚫 CAPTCHA" and unreadable images as "cannot read"; neither can be chosen. Hover over a thumbnail to see its number and selector.
- **Automatic flow reads the newest image.** When the page loads, the automatic flow checks the chosen input in the page again. If it is empty, the flow re-captures the chosen image from the page as it is right now (waiting up to 5 s for it to load), reads that newest copy and fills the input. It used to read the copy from the first scan. The input is still checked once more right before filling.
- Restored the per-element CAPTCHA check (`looksLikeCaptcha`) in `content.js`; its return lines had been commented out. The fresh capture also refuses CAPTCHA images.

## 2.2.0 – 2026-12-01
- **New: automatic flow.** In the Flow card, tick **Run automatically when this page loads (only if the input is empty)**. From then on, whenever that page (same host + path) loads, the extension finds the saved image and input, reads the image with the saved OCR engine and puts the answer into the input.
  - It runs only if the input is empty, both when the page is scanned and again right before filling, so nothing you typed is overwritten.
  - It runs at most once per page load per tab; a reload or a new visit runs it again.
  - It waits until the image is loaded and readable; it is skipped if the OCR engine is busy with another read.
  - CAPTCHA pages, images and inputs are never used, as before.
  - Uses the "Read twice & compare" setting if it is on.
- The scan now records whether each input already has a value (`filled`).

## 2.1.4 – 2026-12-01
- Removed unused files: `offscreen.html`, `offscreen.js`, `tesseract.min.js`, `tesseract-core.wasm`, `tesseract-core.wasm.js`, `worker.min.js` and `lang-data/` (the old in-browser Tesseract OCR; nothing loaded them).
- Removed `'wasm-unsafe-eval'` from the extension's content security policy; it was only needed for the Tesseract WebAssembly.
- Removed dead code in `content.js`: `fillInput` and the `fill_input` message handler (the Flow fills through `fillInputInPage` in `background.js` since 2.1.3).

## 2.1.3 – 2026-12-01
- Fixed: the Flow failed with "Value is unserializable" when the picked input came from a scan made by an older content script (no `selector`). The input is now found by selector, then id, then name, and missing fields are sent as `null`.
- The Flow now always fills through `chrome.scripting.executeScript` (`fillInputInPage`), so it works even when the page's content script is gone or out of date. The CAPTCHA checks are unchanged.

## 2.1.2 – 2026-12-01
- Fixed: the Flow failed with "Could not establish connection. Receiving end does not exist." when the page was opened before the extension was (re)loaded, so its content script was gone. The background now fills the input directly in that frame (`fillInputInPage` via `chrome.scripting.executeScript`), with the same CAPTCHA checks.

## 2.1.1 – 2026-12-01
- Deleted the `backend/` folder (the Python keras-ocr / pytesseract server and its virtual environment). The extension stopped using it in 2.0.0.

## 2.1.0 – 2026-12-01
- **New: Flow (image → OCR → input), at the top of the side panel.** Pick an image on the page, pick the OCR engine (Gemini or Qwen) and pick an input on the page, then press **▶ Run flow**. The extension reads the image's text and types the answer into that input (the input is outlined green for 2 s).
  - The choice is remembered per page (host + path) by element selector, so the same image and input are picked again on the next visit, and after a re-scan.
  - **Never on CAPTCHAs.** Images and inputs that look like a CAPTCHA (`captcha`, `recaptcha`, `hcaptcha`, `turnstile`, "verification code"… in the element or its parents, or a CAPTCHA widget on the page) are marked "CAPTCHA — not allowed", are never read, and are never filled. This check is a heuristic.
  - `content.js`: each image and input now carries a CSS `selector` and a `captcha` flag; textareas are listed with inputs; new `fill_input` message fills an input like typing (fires `input` and `change`).
  - `background.js`: new `run_flow` message (`runFlow`); inputs now record which frame they are in, so inputs inside iframes can be filled.
  - `popup.html` / `popup.js`: the Flow card with image (with a small preview), engine and input lists.

## 2.0.0 – 2026-12-01
- **Removed ChatGPT, keras-ocr and pytesseract.** OCR now runs only through Gemini and Qwen. This is a breaking change: results and buttons for the removed engines are gone.
  - `popup.html` / `popup.js`: removed the **keras-ocr All**, **pytesseract All** and **🤖 ChatGPT All** buttons, the matching per-image buttons and result rows, and the ChatGPT styles.
  - `background.js`: removed the local Python backend call (`runBackendOcr`, `run_backend_ocr`, `http://127.0.0.1:5000/ocr_batch`), the ChatGPT provider and the old `run_chatgpt_ocr` message.
  - `chat_ocr.js`: removed the ChatGPT site selectors. A tab that isn't Qwen is treated as Gemini.
  - `manifest.json`: the chat script no longer loads on chatgpt.com or chat.openai.com, and those sites are scanned like any other page. Updated the description.
  - The `backend/` folder (the Python keras-ocr / pytesseract server) is no longer used by the extension.

## 1.6.0 – 2026-12-01
- **Runs in Chrome's side panel.** Clicking the toolbar icon now opens the extension in the side panel on the right of the window, instead of a popup. The panel stays open while the Gemini, Qwen or ChatGPT tab comes to the front to send, and it updates as each result comes in. Before, the popup closed as soon as a tab switched.
  - `manifest.json`: adds the `sidePanel` permission and `side_panel.default_path` (`popup.html`). Removes `action.default_popup`. Requires Chrome 116 or later.
  - `background.js`: calls `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`.
  - `popup.html`: the layout fills the panel's width (the fixed 460–540 px width is gone). The results list scrolls with the panel instead of in a 380 px box, and the changelog box is up to 75% of the panel height.
  - **🔄 Scan Tab** still scans the active tab in the panel's window, so switch to the page you want before you press it.

## 1.5.3 – 2026-12-01
- Gemini and Qwen still got stuck with the image and prompt in the box unless you opened their tabs yourself. Running both at once, each tab pulled itself to the front and hid the other, so the hidden one's send was ignored.
  - **Chat tabs take turns at the front.** `background.js` (`bringChatTabToFront`) now lets one chat tab at a time hold the front. The next tab waits, then gets the front straight away when the first has sent. The tab and window you had in front are saved before the first switch and put back after the last. A tab holds the front for at most 90 s. If a read ends while its tab is still waiting, the turn is passed on at once.
  - **Back to the front before each send attempt.** If the chat tab is hidden again before a send attempt (for example, you clicked away), `chat_ocr.js` asks to come back to the front and waits until it is visible before clicking Send.

## 1.5.2 – 2026-12-01
- Qwen and Gemini still failed with "did not send the message": the image and prompt were in the box and Send looked ready, but every click was ignored. In a live check, a script click on Send works on both sites when their tab is in front, so the likely cause is that the chat tab was in the background.
  - **Chat tab comes to the front to send.** `chat_ocr.js` now asks for focus (`focus_request` over the port) before it attaches the image, waits until the page is visible, attaches, types and sends, then sends `focus_release`. `background.js` (`bringChatTabToFront`) switches to the chat tab and its window for those few seconds, then puts back the tab and window you had in front. The reply is still read in the background. Your tab is also restored if the read fails, times out or disconnects.
  - **Fuller click.** The send click now sends pointerdown, mousedown, pointerup, mouseup and then click, for sites that react to the earlier events.
  - `injectWithBriefFocus` now uses the same front/restore helper.

## 1.5.1 – 2026-12-01
- Fixed the first live test of 1.5.0. ChatGPT answered but the popup kept waiting. Gemini attached the image but showed "Could not attach" and never typed the prompt. Qwen had the image and prompt in the box but never sent them, and once returned its thinking text ("I am analyzing…") as the answer.
  - **Background-tab slowdown.** Chrome slows timers in background tabs, to about once a minute after a tab has been hidden for a while. The old wait loops ran out after a single slow tick: Gemini's 2.5 s attach check gave up although the image was there, and ChatGPT's reply check barely ran. `chat_ocr.js` now uses `waitFor()`, which also re-checks on every page change (MutationObserver, which isn't slowed) and checks once more after the deadline. Replies count as finished after the text stays the same for 2.5 s of real time (1 s on Qwen once its footer shows), not after a fixed number of loops.
  - **New chat per image.** `background.js` now opens a new chat before every image, not only in compare mode. A freshly loaded page isn't throttled yet, and old replies can't be mistaken for the new one. The per-image timeout is 180 s (170 s inside the page) and the stale "already running" guard is 15 min.
  - **Gemini prompt.** Gemini enforces Trusted Types, so the fallback that sets the prompt with `innerHTML` threw. It now uses `replaceChildren`. The attach wait is 10 s, so a slow chip no longer starts a second attach, and an empty prompt box raises "Could not type the prompt" instead of sending without it.
  - **Qwen send.** Qwen ignores a click on Send while the image is still uploading. `sendAndConfirm()` now checks that the message left: the box empties, a reply starts, or a new message appears. If not, it retries up to 6 times, alternating the click with an Enter key press, and reports an error if nothing goes.
  - **Qwen answer.** Only the `.phase-answer` block is read, with no fallback to the thinking block, and the reply must show its footer before it counts as finished.

## 1.5.0 – 2026-12-01
- **Gemini and Qwen support.** Images can now be read by Gemini (gemini.google.com) and Qwen (chat.qwen.ai) as well as ChatGPT, using a tab where you're logged in. The popup has **✨ Gemini All** and **🟠 Qwen All** buttons plus a Gemini and Qwen button on each image. Results show as `gemini:` and `qwen:` rows.
  - `chatgpt_ocr.js` is replaced by `chat_ocr.js`, which runs on all three sites. Each site's prompt box, send/stop buttons, attachment chip and reply markup is listed in its `SITES` table (checked against the live sites today). Gemini and Qwen get the image by paste: Gemini has no file input until its upload menu opens, and setting Qwen's `#filesUpload` doesn't attach anything. Qwen replies are read from the answer phase only, so a thinking model's reasoning isn't returned. Reading now fails with a clear error if the image didn't attach, instead of sending the prompt without it.
  - `background.js`: the ChatGPT tab flow (find or open tab, connect, wake, send) now takes a provider (`CHAT_PROVIDERS`) and runs per site via the new `run_chat_ocr` message. The old `run_chatgpt_ocr` still works. Each site has its own "already running" lock, and the per-image timeout is now 120 s.
  - `manifest.json` / `content.js`: the chat script is declared on gemini.google.com and chat.qwen.ai, and page scanning skips those sites.
- **🔁 Read twice & compare** option (checkbox in the popup, remembered). Each image is read twice, each time in a new chat, so the second read can't copy the first. If the two reads match apart from spacing, the result is marked ✓. If they differ, a third read breaks the tie (⚠ 2 of 3). If all three differ, it's marked ✗ and every read is listed under the result so you can pick.

## 1.4.15 – 2026-12-01
- Handwritten "mnd" came back from ChatGPT as "mqud": one "n" was read as two letters, "qu", following the English rule that "q" is followed by "u".
  - `chatgpt_ocr.js`: before uploading, the image is now scaled up (longer side at least 1600 px, at most 2048 px), turned grayscale, contrast-stretched (1st–99th percentile) and given a 40 px white margin (`enhanceForOcr`). If that fails, the original image is sent.
  - The prompt now says the text may be random letters or non-words and must be read letter by letter from the shapes: one written letter is one output letter, never split or merged (e.g. not "n" → "qu", "m" → "rn"), no spelling patterns like "u" after "q", and count humps / check open vs closed tops to tell m, n, u, h and q apart.

## 1.4.14 – 2026-12-01
- Improved the ChatGPT OCR prompt for phone photos and scans of handwritten pages taken at an angle. ChatGPT sometimes returned characters that aren't on the page, e.g. `d²qŵu'`, where a handwritten "z" written a little higher than the word before it was read as a superscript "²".
  - `chatgpt_ocr.js`: the prompt now asks ChatGPT to straighten the image mentally and read each line along its own baseline, and to output plain text only: no superscripts/subscripts, math notation, or accents unless clearly written, a raised letter counts as a normal letter, no spelling fixes or guessing, `[?]` for unreadable characters, original line breaks kept. `[no text]` is unchanged.

## 1.4.13 – 2026-12-01
- Investigating why nothing reaches ChatGPT (`Could not connect to the ChatGPT tab … TIMEOUT`). In a freshly loaded chatgpt.com tab the 1.4.11 `data-ocr-ext` marker was missing, so `chatgpt_ocr.js` doesn't seem to load there. The 1.4.12 CORS errors (`No 'Access-Control-Allow-Origin' header` from the service worker) point the same way: Chrome is likely withholding the extension's host access ("Site access: On click / On specific sites").
  - `popup.js`: **🤖 ChatGPT** now calls `chrome.permissions.request` for chatgpt.com from the click. It prompts only if access is withheld, and shows how to fix Site access if refused.
  - `background.js`: `ensureChatGptScript()` checks `chrome.permissions.contains` first and reports a clear "no access to chatgpt.com" error instead of a timeout.
  - `chatgpt_ocr.js`: also answers a DOM event probe (`ocr-ext-probe` → `ocr-ext-here` with the version), in case ChatGPT's re-render strips the `<html>` attribute.

## 1.4.12 – 2026-12-01
- Fixed the popup missing images that live inside iframes. On developers.procore.com, the 4 doc diagrams (e.g. `rest-versioning-diagram.png`) are in a same-origin iframe. Each frame's `content.js` overwrote `ocrScanResults`, so the last frame to finish won. Since 1.4.10 the top frame finishes later because it downloads cross-origin logos, so the diagrams disappeared.
  - `content.js` now sends its results to `background.js` (`store_frame_scan`). The background keeps one entry per frame (`ocrFrameScans`) and writes the combined list to `ocrScanResults`, top frame first.
  - Results reset when the tab or the top-frame URL changes. Engine results already fetched for the same image in the same frame are kept when a frame rescans.
- Fixed the cross-origin image download failing with CORS errors. CDNs like cdn.cookielaw.org send `Access-Control-Allow-Origin: *`, which rejects requests sent with cookies. `fetch_image_dataurl` now tries without cookies first and retries with cookies only if that fails.

## 1.4.11 – 2026-12-01
- Updated `chatgpt_ocr.js` for ChatGPT's current composer. The prompt box is now a ProseMirror `div[contenteditable][role="textbox"]` labelled "Ask ChatGPT", with no `id` and no `<textarea>`. Images now go through the "Attach photos" file input, skipping the camera-only "Take a photo" input (`capture`).
- `chatgpt_ocr.js` now sets `data-ocr-ext="<version>"` on the ChatGPT page's `<html>` when it loads, to check whether the script runs in a tab. This is for investigating `Could not connect to the ChatGPT tab … TIMEOUT: checking ChatGPT tab (5s)`, where neither an existing nor a fresh ChatGPT tab answered the `ping`.

## 1.4.10 – 2026-12-01
- Fixed images from other domains showing `[cross-origin, cannot read]` with no way to OCR them (e.g. all 3 logos on developers.procore.com, which are served from CDNs). The page canvas refused to export them, so they had no image data and the ChatGPT/keras-ocr/pytesseract buttons stayed disabled.
  - When the canvas export fails, `content.js` now asks `background.js` (`fetch_image_dataurl`) to download the image, since the service worker's `<all_urls>` host permission isn't limited by the page's CORS rules.
  - `content.js` then redraws the downloaded copy from a `data:` URL and exports it as PNG, which also turns SVG logos into PNGs that ChatGPT accepts.
  - Images show `[cross-origin, cannot read]` only if that download fails too.

## 1.4.9 – 2026-12-01
- Fixed ChatGPT OCR never returning an answer. ChatGPT no longer marks replies with `data-message-author-role="assistant"`, so `waitForAssistantResponse()` waited until its 60s timeout. `chatgpt_ocr.js` now finds replies via `[data-chatgpt-assistant-response]` (falling back to the old attribute and `[data-response-body]`) and reads their text from `[data-dil-response]`.
- An answer now counts as finished after about 2s of unchanged text (5 checks instead of 3), since the Stop button can't always be detected.
- Tested in a logged-in chatgpt.com tab: the image attached through the file input, the prompt went in via `execCommand`, Send was ready after about 1.3s, and the reader returned the right text ("HELLO OCR 4827").

## 1.4.8 – 2026-12-01
- Fixed `Could not connect to the ChatGPT tab [tab chatgpt.com, status=loading; …]`. The declared `chatgpt_ocr.js` ran at `document_idle`, so it never started while the ChatGPT tab was still loading and nothing answered the `ping`. It now runs at `document_start` in `manifest.json`, so the Port listener exists as soon as the page starts loading. Page lookups still happen only when an image is sent.
- Updated the ChatGPT composer selectors in `chatgpt_ocr.js`. The prompt box is now a `<textarea name="prompt">` (e.g. `#mobile-composer-prompt`) instead of `#prompt-textarea`, and the send button is labelled "Send message".

## 1.4.7 – 2026-12-01
- Changed how the extension connects to the ChatGPT tab. It still failed with `TIMEOUT: checking ChatGPT tab (8s)`, even on a fresh tab brought to the front, so `chrome.scripting.executeScript` is no longer the main path:
  - `chatgpt_ocr.js` is now a declared content script for `chatgpt.com` / `chat.openai.com` in `manifest.json`. Chrome loads it on its own in every ChatGPT tab opened or reloaded after the extension loads.
  - `background.js` checks the connection with a `ping` over the `chatgpt-ocr-channel` Port (`pingChatGptTab()` / `waitForPong()`), and `chatgpt_ocr.js` answers with `pong`. `executeScript` (now with a 5s timeout) is only a fallback for tabs opened earlier.
  - If the connection still fails, the error now names the tab's page, its load status, whether Chrome discarded or froze it, and what failed at each step, instead of a generic timeout.

## 1.4.6 – 2026-11-30
- Fixed ChatGPT OCR failing with `TIMEOUT: checking ChatGPT tab (8s)`:
  - When the existing `chatgpt.com` tab doesn't respond (frozen by Chrome, or blocked by a "Leave site?" dialog), `background.js` no longer reloads it. Reloading could raise that dialog itself. It now opens a fresh ChatGPT tab in the background and uses that one.
  - The last-resort wake step now also focuses the ChatGPT window, and restores it if it was minimized, then switches back to the user's previous tab and window.
  - `ensureChatGptScript()` now returns the id of the tab it connected to, and the OCR queue sends images to that tab.
- Fixed `content.js` running on `chatgpt.com` / `chat.openai.com`. It scanned ChatGPT's own images and overwrote the stored scan of the page being OCR'd, which also put load on the ChatGPT page. Added `exclude_matches` in `manifest.json` plus a host guard in `content.js`.

## 1.4.5 – 2026-11-30
- Fixed ChatGPT OCR getting stuck forever on `⏳ Opening/connecting to ChatGPT tab…`:
  - `chrome.scripting.executeScript` could hang with no error when Chrome had frozen the background `chatgpt.com` tab. Each injection now has an 8s timeout (`withTimeout()` in `background.js`) and uses `injectImmediately: true`, so it doesn't wait for `document_idle`.
  - Added recovery steps: reload the tab and retry; if that also fails, bring the ChatGPT tab to the front for about 1s to wake it, inject, then switch back to the previous tab.
  - The popup now shows which step is running (looking for the tab, loading, reloading, connecting, waking) instead of one generic status line.
  - Marked the ChatGPT tab `autoDiscardable: false` so Memory Saver doesn't discard it during OCR.

## 1.4.4 – 2026-11-30
- Fixed `Frame with ID 0 was removed.` error and enabled ChatGPT OCR to run cleanly in a background tab without switching focus away from the active page:
  - Removed explicit `frameIds: [0]` / `frameId: 0` pinning in `background.js` and added automatic reload recovery if Chrome Memory Saver discarded the background `chatgpt.com` tab.
  - Stopped switching focus to the ChatGPT tab (`active: false` when creating a new tab; leaves existing ChatGPT tab in the background).
  - Updated `setPromptText()` in `chatgpt_ocr.js` to populate ProseMirror directly and dispatch `beforeinput`/`input` events when `document.hidden` is true so prompts work in background tabs without focus.

## 1.4.3 – 2026-11-30
- Formatted `CHANGELOG.md` rendering in the extension popup instead of showing raw Markdown inside `<pre>`: added headings, version/date styling, bullet lists (including nested bullets), **bold** emphasis, and inline `code` pills via safe DOM rendering in `popup.js` and `popup.html`.
- Updated the **📋 Changelog** button to toggle its label to **← Results** when viewing the changelog.

## 1.4.2 – 2026-11-30
- Fixed ChatGPT tab OCR failing with `[Error: Unknown error]` and getting stuck on `ChatGPT OCR is already running…`:
  - Replaced `chrome.tabs.sendMessage` with a long-lived `chrome.tabs.connect` Port (`chatgpt-ocr-channel` on `frameId: 0`) and explicit timeout/disconnect error reporting in `background.js` and `chatgpt_ocr.js`.
  - Replaced `fetch(dataUrl)` in `chatgpt_ocr.js` with synchronous `atob` + `Uint8Array` conversion so `chatgpt.com` CSP never blocks image conversion.
  - Focused the `chatgpt.com` tab when running OCR so ProseMirror editor focus, clipboard paste fallback, and upload timers aren't throttled in background tabs.
  - Added drag-and-drop and clipboard paste attachment fallbacks with composer attachment detection in `chatgpt_ocr.js`.
  - Added a stale-lock timeout guard in `background.js` so the ChatGPT OCR queue cannot stay permanently locked.

## 1.4.1 – 2026-11-30
- Stopped automatically running `keras-ocr` / `pytesseract` (or auto-filling inputs) during page scan; `content.js` now only detects and lists images and input fields.
- Added on-demand `run_backend_ocr` handler in `background.js` so each OCR engine (`keras-ocr`, `pytesseract`, or `ChatGPT`) runs only when requested for a specific image or all images.
- Added per-image **keras-ocr**, **pytesseract**, and **🤖 ChatGPT** buttons plus toolbar **keras-ocr All**, **pytesseract All**, and **🤖 ChatGPT All** buttons in `popup.html` and `popup.js`.

## 1.4.0 – 2026-11-30
- **New feature:** Added OCR detection via an open ChatGPT browser tab (`chatgpt.com` / `chat.openai.com`).
- Added `chatgpt_ocr.js` to attach detected image files to the ChatGPT composer, send an OCR extraction prompt, wait for generation to complete, and extract the assistant response.
- Updated `background.js` to find or open a `chatgpt.com` tab, inject `chatgpt_ocr.js` on demand, run queued image OCR jobs sequentially, and update `chrome.storage.local` live as each image completes.
- Updated `popup.html` and `popup.js` with a per-image **🤖 Ask ChatGPT** button, a **🤖 Detect All via ChatGPT** toolbar button, and inline `chatgpt:` result display.
- Added `tabs` permission to `manifest.json`.

## 1.3.0 – 2026-11-29
- **New feature:** Added `pytesseract` as a second OCR engine alongside `keras-ocr`. The backend now runs both engines on every image and returns results from each.
- **New feature:** Redesigned popup UI — detected images are now displayed as thumbnail cards with OCR text from both engines (keras-ocr and pytesseract) shown inline.
- **New feature:** Detected input fields are now listed in the popup with their id, name, type, and placeholder.
- **New feature:** Changelog is now behind a 📋 **Changelog** button instead of always showing.
- Results are stored in `chrome.storage.local` so the popup can display them and update live.
- Added `storage` permission to `manifest.json`.
- Removed unused `offscreen` permission from `manifest.json`.
- Updated `backend/server.py` with `/ocr` and `/ocr_batch` endpoints that accept an `engine` parameter (`"keras"`, `"tesseract"`, or `"both"`; defaults to `"both"`).

## 1.2.12 – 2026-11-28
- Enabled Flask auto-reloader (`debug=True, use_reloader=True`) in `backend/server.py` so the backend automatically restarts on code changes.

## 1.2.11 – 2026-11-28
- Fixed `"message channel closed before a response was received"` by switching from `chrome.runtime.sendMessage` to a long-lived `chrome.runtime.connect` Port (`ocr-channel`) with a service worker keepalive.
- Added `/ocr_batch` endpoint in `backend/server.py` to process all detected images in one batch request.
- Added `keras-ocr` pipeline warmup at server startup so the first `/ocr` or `/ocr_batch` request responds quickly without TensorFlow graph-compilation timeouts.

## 1.2.10 – 2026-11-28
- Fixed `"Could not establish connection. Receiving end does not exist."` when clicking **Scan Active Tab Now** on tabs that were already open before reloading the extension: `popup.js` now falls back to `chrome.scripting.executeScript()` to inject `content.js` on demand.

## 1.2.9 – 2026-11-28
- Added local Python backend server (`backend/server.py`) using Flask and `keras-ocr` (`git+https://github.com/faustomorales/keras-ocr.git#egg=keras-ocr`).
- Updated `background.js` to send all captured images to `http://127.0.0.1:5000/ocr` instead of the offscreen Tesseract worker.

## 1.2.8 – 2026-11-28
- Filled canvas with a white background (`#ffffff`) before drawing images in `content.js` so transparent PNGs/SVGs with dark text don't lose contrast during OCR.

## 1.2.7 – 2026-11-28
- Fixed `Failed to load TesseractCore` error by downgrading `tesseract-core.wasm.js` and `tesseract-core.wasm` from `4.0.4` to `4.0.3` (matching `tesseract.js@4.0.3`'s expected `TesseractCoreWASM` global).

## 1.2.6 – 2026-11-28
- Fixed `[OCR error]` by downloading real local Tesseract v4.0.3 `worker.min.js`, `tesseract-core.wasm.js`, `tesseract-core.wasm`, and `lang-data/eng.traineddata.gz` for 100% offline OCR.
- Updated `offscreen.js` to use Tesseract.js v4 `createWorker({ workerPath, corePath, langPath, workerBlobURL: false })` followed by `loadLanguage('eng')` and `initialize('eng')`.
- Re-added `content_security_policy.extension_pages` with `'wasm-unsafe-eval'` in `manifest.json` so WebAssembly OCR runs in the offscreen document.

## 1.2.5 – 2026-11-28
- Added `"all_frames": true` in `manifest.json` so `content.js` scans inside iframes as well as the main page.
- Added `querySelectorAllDeep()` in `content.js` to pierce open Shadow DOMs when finding `<img>` and `<input>` elements.
- Improved `MutationObserver` to re-scan whenever the number of detected `<img>` or `<input>` elements changes on dynamic SPAs.
- Added a "Scan Active Tab Now" button in `popup.html` and moved popup logic to `popup.js` (fixing MV3 inline script CSP).

## 1.2.4 – 2026-11-28
- Added `waitForContent()` polling in `content.js` to wait for dynamically loaded `<img>` and `<input>` elements (up to 10s).
- Added a `MutationObserver` in `content.js` to re-scan if DOM elements are added later (e.g., SPAs / AJAX rendering).
- Added a 3-second safety timeout when waiting for incomplete images to finish loading.

## 1.2.3 – 2026-11-28
- **Major architecture change**: Moved OCR processing to an **offscreen document** to avoid CSP and isolated-world issues.
- Content script now only detects images (converts to dataURL) and input fields, then sends data to background.
- Background script relays OCR requests to a new offscreen document (`offscreen.html` + `offscreen.js`).
- Offscreen document loads `tesseract.min.js` in a full browser environment — no CSP restrictions.
- Improved captcha input detection heuristic (also checks `id` and `name` attributes).
- Added `offscreen` permission to manifest.
- Removed `content_security_policy` from manifest (no longer needed).

## 1.2.2 – 2026-11-28
- Fixed `content_security_policy` for Manifest V3: changed from plain string to object with `extension_pages` key.
- Used `wasm-unsafe-eval` instead of `unsafe-eval` (MV3 requirement).

## 1.2.1 – 2026-11-28
- Fixed trailing comma in manifest.json causing "Manifest is not valid JSON" error.
- Re-added missing `action` (popup), `web_accessible_resources`, and `content_security_policy` entries to manifest.json.

## 1.2.0 – 2026-11-28
- Fixed `Tesseract is not defined` error by adding a safety check and using `window.Tesseract`.
- Added `content_security_policy` to allow Tesseract's `unsafe-eval` usage.

## 1.1.0 – 2026-11-28
- Bundled `tesseract.min.js` locally to fix CDN Content Security Policy violation.
- Added `tesseract.min.js` to `web_accessible_resources`.
- Changed `content.js` to load Tesseract via `chrome.runtime.getURL()` instead of CDN.

## 1.0.0 – 2026-11-28 (initial rewrite)
- Replaced broken `require('child_process')` call in background.js with a minimal stub.
- Rewrote content.js to detect **all** `<img>` elements (not just `img.captcha-image`).
- Added offline OCR using Tesseract.js (no external service).
- Added detection of all `<input>` fields with their `id`, `name`, and `type`.
- Added captcha auto-fill heuristic.
- Results logged to DevTools console.
- Added `popup.html` to display changelog from the extension toolbar icon.
