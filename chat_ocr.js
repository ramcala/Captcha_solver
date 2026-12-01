// chat_ocr.js — Runs in the top frame of a Gemini or Qwen tab. It
// uploads an image, sends the OCR prompt, and returns the assistant's reply text.
// Each site's markup is described in SITES; everything else is shared.
// ---------------------------------------------------------------------------

if (!window.__chatOcrInjected) {
  window.__chatOcrInjected = true;
  // Visible marker so a page-side check can confirm this script is running.
  document.documentElement.setAttribute('data-ocr-ext', chrome.runtime.getManifest().version);
  // A chat app can re-render <html> and drop that attribute, so also answer
  // a DOM event probe: dispatch 'ocr-ext-probe' and listen for 'ocr-ext-here'.
  document.addEventListener('ocr-ext-probe', () => {
    document.dispatchEvent(new CustomEvent('ocr-ext-here', { detail: chrome.runtime.getManifest().version }));
  });

  // Selectors are tried in order; the first match wins. Checked against the live
  // sites on 2026-12-01 — update here when a site changes its markup.
  const SITES = {
    gemini: {
      label: 'Gemini',
      editor: [
        'rich-textarea .ql-editor[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"]',
        '[contenteditable="true"][aria-label*="prompt" i]',
      ],
      send: ['button.send-button', 'button[aria-label="Send message"]', 'button[aria-label*="Send"]'],
      stop: ['button[aria-label*="Stop"]', 'button.stop'],
      attachments: 'uploader-file-preview',
      uploading: 'uploader-file-preview mat-progress-spinner, uploader-file-preview [role="progressbar"]',
      useFileInput: false, // Gemini has no file input until its upload menu is opened; paste works.
      messages: ['model-response'],
      content: ['message-content .markdown', 'message-content'],
      doneMark: null,
    },
    qwen: {
      label: 'Qwen',
      editor: ['textarea.message-input-textarea', 'textarea[placeholder*="Qwen"]', 'textarea'],
      send: ['button.send-button', 'button[aria-label="Send"]'],
      stop: ['button[aria-label*="Stop"]', 'button.stop-button', '.chat-prompt-stop-button'],
      attachments: '.file-card-list .vision-item-container, .file-card-list [class*="file-card"]',
      uploading: '.file-card-list .ant-spin, .file-card-list [class*="loading"], .file-card-list [class*="progress"]',
      useFileInput: false, // Setting #filesUpload does not attach; paste does.
      messages: ['.chat-response-message'],
      // Thinking models print a "think" phase first; read only the answer, never
      // the thinking text (no fallback to the plain content block).
      content: ['.response-message-content.phase-answer'],
      contentStrict: true,
      doneMark: '.response-message-footer',
    },
  };

  const HOST = location.hostname;
  const SITE_KEY = /(^|\.)qwen\.ai$/.test(HOST) ? 'qwen' : 'gemini';
  const SITE = SITES[SITE_KEY];

  function queryFirst(selectors, root = document) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Waits until check() returns something truthy, or timeoutMs passes. Chrome
  // slows timers in background tabs (to about once a minute after a while), so
  // this also re-checks on every DOM change, and always checks once more after
  // the deadline instead of giving up on a single slow timer tick.
  function waitFor(check, timeoutMs, intervalMs = 300) {
    return new Promise((resolve) => {
      const start = Date.now();
      let done = false;
      let timer = null;
      const observer = new MutationObserver(() => tick());
      function finish(value) {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      }
      function tick() {
        if (done) return;
        let value = null;
        try {
          value = check();
        } catch (_e) {}
        if (value) return finish(value);
        if (Date.now() - start >= timeoutMs) return finish(null);
      }
      function loop() {
        tick();
        if (!done) timer = setTimeout(loop, intervalMs);
      }
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
      loop();
    });
  }

  function findEditor() {
    return queryFirst(SITE.editor);
  }

  function findSendButton() {
    return queryFirst(SITE.send);
  }

  function isGenerating() {
    return Boolean(queryFirst(SITE.stop));
  }

  function countComposerAttachments() {
    const root = (SITE.attachRoot && document.querySelector(SITE.attachRoot)) || document;
    return root.querySelectorAll(SITE.attachments).length;
  }

  // Waits while the site shows an upload spinner on the attached image.
  async function waitForUploadDone(timeoutMs = 30000) {
    if (!SITE.uploading) return;
    await sleep(500);
    await waitFor(() => !document.querySelector(SITE.uploading), timeoutMs);
  }

  async function waitForEditor(timeoutMs = 20000) {
    const editor = await waitFor(findEditor, timeoutMs);
    if (editor) return editor;
    throw new Error(`${SITE.label} prompt box not found. Make sure you are logged in at ${location.host}.`);
  }

  function dataUrlToFile(dataUrl, filename = 'image') {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) {
      throw new Error('Invalid image dataUrl');
    }
    const header = dataUrl.slice(0, commaIdx);
    const base64 = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const ext = (mime.split('/')[1] || 'png').split('+')[0];

    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], `${filename}.${ext}`, { type: mime });
  }

  /**
   * Makes small or faint photos easier for the chat model to read: scales them up so the
   * longer side is at least OCR_MIN_LONG_SIDE px (never past OCR_MAX_LONG_SIDE),
   * converts to grayscale, stretches the contrast so ink is dark and paper is
   * white, and adds a white margin. Returns the original dataUrl on any failure.
   */
  const OCR_MIN_LONG_SIDE = 1600;
  const OCR_MAX_LONG_SIDE = 2048;
  const OCR_MARGIN = 40;

  async function enhanceForOcr(dataUrl) {
    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('decode failed'));
        img.src = dataUrl;
      });
      const w0 = img.naturalWidth;
      const h0 = img.naturalHeight;
      if (!w0 || !h0) return dataUrl;

      const longSide = Math.max(w0, h0);
      let scale = 1;
      if (longSide < OCR_MIN_LONG_SIDE) scale = OCR_MIN_LONG_SIDE / longSide;
      if (longSide * scale > OCR_MAX_LONG_SIDE) scale = OCR_MAX_LONG_SIDE / longSide;
      const w = Math.round(w0 * scale);
      const h = Math.round(h0 * scale);

      const canvas = document.createElement('canvas');
      canvas.width = w + OCR_MARGIN * 2;
      canvas.height = h + OCR_MARGIN * 2;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, OCR_MARGIN, OCR_MARGIN, w, h);

      const frame = ctx.getImageData(OCR_MARGIN, OCR_MARGIN, w, h);
      const px = frame.data;
      const hist = new Uint32Array(256);
      const gray = new Uint8ClampedArray(w * h);
      for (let i = 0, j = 0; i < px.length; i += 4, j++) {
        // Transparent pixels count as white paper.
        const a = px[i + 3] / 255;
        const g = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) * a + 255 * (1 - a);
        gray[j] = g;
        hist[gray[j]]++;
      }

      // Contrast stretch between the 1st and 99th percentile of brightness.
      const total = w * h;
      let lo = 0;
      let hi = 255;
      for (let acc = 0, v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= total * 0.01) { lo = v; break; }
      }
      for (let acc = 0, v = 255; v >= 0; v--) {
        acc += hist[v];
        if (acc >= total * 0.01) { hi = v; break; }
      }
      const range = Math.max(hi - lo, 1);
      const stretch = range > 30; // skip near-blank images

      for (let i = 0, j = 0; i < px.length; i += 4, j++) {
        const v = stretch ? ((gray[j] - lo) * 255) / range : gray[j];
        px[i] = px[i + 1] = px[i + 2] = v;
        px[i + 3] = 255;
      }
      ctx.putImageData(frame, OCR_MARGIN, OCR_MARGIN);
      return canvas.toDataURL('image/png');
    } catch (err) {
      console.warn('[Chat OCR] Image cleanup skipped:', err);
      return dataUrl;
    }
  }

  async function waitForAttachmentAdded(beforeCount, timeoutMs = 2500) {
    return Boolean(await waitFor(() => countComposerAttachments() > beforeCount, timeoutMs, 250));
  }

  async function attachImage(file, editor) {
    const dt = new DataTransfer();
    dt.items.add(file);
    const beforeCount = countComposerAttachments();

    // Method 1: Hidden <input type="file">
    const fileInput =
      SITE.useFileInput &&
      (document.querySelector('input[type="file"][aria-label="Attach photos"]') ||
      document.querySelector('input[type="file"][accept*="image"]:not([capture])') ||
      document.querySelector('form input[type="file"][accept*="image"]') ||
      document.querySelector('form input[type="file"]') ||
      document.querySelector('input[type="file"][accept*="image"]') ||
      document.querySelector('input[type="file"]'));

    if (fileInput) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files')?.set;
      if (setter) {
        setter.call(fileInput, dt.files);
      } else {
        fileInput.files = dt.files;
      }
      fileInput.dispatchEvent(new Event('input', { bubbles: true }));
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));

      if (await waitForAttachmentAdded(beforeCount, 6000)) {
        await sleep(800);
        return true;
      }
    }

    // Method 2: Simulate clipboard paste directly on the ProseMirror/textarea editor
    editor.focus();
    const pasteEvent = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    editor.dispatchEvent(pasteEvent);

    // Give the site time to show the image: background tabs can be slow, and
    // trying a second method too early attaches the image twice.
    if (await waitForAttachmentAdded(beforeCount, 10000)) {
      await sleep(800);
      return true;
    }

    // Method 3: Simulate drag-and-drop onto the composer form / editor
    const dropTarget = editor.closest('form') || editor;
    for (const type of ['dragenter', 'dragover', 'drop']) {
      dropTarget.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        })
      );
    }

    const added = await waitForAttachmentAdded(beforeCount, 8000);
    await sleep(800);
    return added;
  }

  function setPromptText(editor, text) {
    if (editor.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) {
        setter.call(editor, text);
      } else {
        editor.value = text;
      }
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // ProseMirror contenteditable div: execCommand only works reliably when tab is visible/focused
    if (!document.hidden) {
      try {
        editor.focus();
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(editor);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('insertText', false, text);
      } catch (_e) {
        // Fallback below
      }
    }

    if (editor.textContent.trim() !== text.trim()) {
      // Gemini enforces Trusted Types, so writing innerHTML throws there;
      // replaceChildren works on every site.
      const p = document.createElement('p');
      p.textContent = text;
      editor.replaceChildren(p);
      editor.dispatchEvent(
        new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text })
      );
      editor.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })
      );
      editor.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }));
    }
  }

  function readySendButton() {
    const btn = findSendButton();
    if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' && !isGenerating()) {
      return btn;
    }
    return null;
  }

  async function waitForSendReady(timeoutMs = 30000) {
    const btn = await waitFor(readySendButton, timeoutMs, 400);
    if (btn) return btn;
    throw new Error(`${SITE.label} send button did not become ready (the image upload may still be pending or blocked).`);
  }

  function editorText(editor) {
    return (editor.tagName === 'TEXTAREA' ? editor.value : editor.textContent || '').trim();
  }

  // True once the message has really gone: the prompt box emptied, a reply
  // started, or a new assistant message appeared.
  function messageWasSent(editor, initialCount) {
    const live = findEditor() || editor;
    return (
      editorText(live) === '' ||
      isGenerating() ||
      getAssistantMessages().length > initialCount
    );
  }

  // A full pointer/mouse sequence, for sites that react to pointerdown or
  // mousedown rather than (or as well as) click.
  function clickLikeUser(btn) {
    const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
    btn.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'mouse', isPrimary: true }));
    btn.dispatchEvent(new MouseEvent('mousedown', opts));
    btn.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerType: 'mouse', isPrimary: true }));
    btn.dispatchEvent(new MouseEvent('mouseup', opts));
    btn.click();
  }

  function pressEnter(editor) {
    editor.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      editor.dispatchEvent(
        new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })
      );
    }
  }

  // Clicks send, then checks the message actually left. Some sites ignore a
  // click that comes while the image is still uploading, so retry a few times,
  // alternating the click with an Enter key press.
  async function sendAndConfirm(editor, initialCount, ensureVisible) {
    for (let attempt = 1; attempt <= 6; attempt++) {
      // A send from a hidden tab is ignored, so make sure we're in front first.
      if (document.hidden && ensureVisible) {
        await ensureVisible();
        await waitUntilVisible();
      }
      const btn = await waitForSendReady();
      if (attempt % 2 === 1) {
        clickLikeUser(btn);
      } else {
        pressEnter(findEditor() || editor);
      }
      if (await waitFor(() => messageWasSent(editor, initialCount), 5000, 300)) return;
    }
    throw new Error(`${SITE.label} did not send the message (the prompt and image are in the box, but the send button did nothing).`);
  }

  function getAssistantMessages() {
    for (const sel of SITE.messages) {
      const found = document.querySelectorAll(sel);
      if (found.length > 0) return found;
    }
    return [];
  }

  function getAssistantText(msgEl) {
    const contentEl = queryFirst(SITE.content, msgEl) || (SITE.contentStrict ? null : msgEl);
    return contentEl ? (contentEl.innerText || '').trim() : '';
  }

  // Waits for the new reply to finish. Done means: not generating, text present,
  // and the text unchanged for a while (measured in time, not loop counts, so a
  // slowed background tab can't cut it short). On a site with a "finished"
  // marker (Qwen's footer) the marker is required, so thinking text that pauses
  // is never returned as the answer.
  async function waitForAssistantResponse(previousCount, timeoutMs = 170000) {
    const start = Date.now();
    let lastText = '';
    let stableSince = 0;
    const settleMs = SITE.doneMark ? 1000 : 2500;

    const result = await waitFor(() => {
      const assistantMsgs = getAssistantMessages();
      if (assistantMsgs.length <= previousCount) return null;
      const latest = assistantMsgs[assistantMsgs.length - 1];
      const text = getAssistantText(latest);
      const finished = SITE.doneMark ? Boolean(latest.querySelector(SITE.doneMark)) : true;
      const now = Date.now();

      if (isGenerating() || !text || !finished || text !== lastText) {
        lastText = text;
        stableSince = now;
        return null;
      }
      return now - stableSince >= settleMs ? text : null;
    }, timeoutMs, 500);

    if (result) return result;
    if (lastText) return lastText;
    throw new Error(`Timed out after ${Math.round((Date.now() - start) / 1000)}s waiting for the ${SITE.label} response.`);
  }

  // Tuned for phone photos / scans of handwritten pages taken at an angle, where
  // a letter written a little higher than its neighbours was being read as a
  // superscript (e.g. "z" → "²") and stray accents were invented (e.g. "ŵ").
  const DEFAULT_OCR_PROMPT = [
    'Transcribe the text in the attached image exactly as it is written.',
    'The image may be a photo or scan of a handwritten or printed page that is rotated, tilted, skewed, curved or unevenly lit: first straighten it in your mind and read each line along its own slanted baseline.',
    'Rules:',
    '(1) Output plain text only. Never use superscripts or subscripts (such as ² ³ ₂), math or LaTeX notation, or special symbols unless they are unmistakably written on the page. A letter or digit that sits slightly higher or lower than its neighbours because of handwriting or the tilt is an ordinary character on the same line, e.g. a raised "z" is "z", not "²".',
    '(2) Use only characters that are really there; prefer plain letters, digits and normal punctuation, and do not add accents or diacritics (such as ŵ é ü) unless they are clearly written.',
    '(3) Keep the original words, order and line breaks, reading top to bottom and left to right relative to the page, not the photo frame.',
    '(4) The text may be random letters, codes, names or non-words, so read it letter by letter from the shapes, never from what a word usually looks like: one written letter becomes exactly one output letter, never split a letter into two (e.g. do not read "n" as "qu" or "m" as "rn") and never merge two into one, and do not apply spelling patterns such as adding "u" after "q". Count the humps to tell m from n, and check open vs closed tops to tell n, u, h and q apart.',
    '(5) Do not correct spelling, complete or guess words, translate, or summarize; write [?] for a character you cannot read.',
    '(6) If there is no readable text, reply exactly [no text].',
    'Reply with the transcription only: no quotes, code blocks, headings or explanations.',
  ].join(' ');

  // Many chat sites ignore a send while their tab is hidden (background tabs
  // pause animation frames and some sites skip work until visible). The
  // background script brings this tab to the front on request and restores the
  // user's tab afterwards.
  async function waitUntilVisible(timeoutMs = 4000) {
    if (!document.hidden) return true;
    return Boolean(await waitFor(() => !document.hidden, timeoutMs, 200));
  }

  async function runImageOcr(dataUrl, promptText, focus = { acquire: async () => {}, release: () => {} }) {
    await focus.acquire();
    let sent;
    try {
      sent = await composeAndSend(dataUrl, promptText, focus.acquire);
    } finally {
      focus.release();
    }
    // Reading the reply works in the background (it re-checks on page changes).
    return waitForAssistantResponse(sent.initialCount);
  }

  async function composeAndSend(dataUrl, promptText, ensureVisible) {
    await waitUntilVisible();
    const editor = await waitForEditor();
    const initialCount = getAssistantMessages().length;

    const file = dataUrlToFile(await enhanceForOcr(dataUrl), `ocr_${Date.now()}`);
    if (!(await attachImage(file, editor))) {
      throw new Error(`Could not attach the image in ${SITE.label}.`);
    }
    await waitForUploadDone();

    // Kept on one line: a newline typed into a chat composer can split or send the message.
    const prompt = promptText || DEFAULT_OCR_PROMPT;

    setPromptText(editor, prompt);
    await sleep(400);
    if (!editorText(findEditor() || editor)) {
      throw new Error(`Could not type the prompt into ${SITE.label}.`);
    }

    await sendAndConfirm(editor, initialCount, ensureVisible);
    return { initialCount };
  }

  // Long-lived Port listener so MV3 never drops slow responses
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'chat-ocr-channel') return;
    let focusAckResolver = null;

    port.onMessage.addListener(async (msg) => {
      if (msg.action === 'ping') {
        port.postMessage({
          ok: true,
          pong: true,
          site: SITE_KEY,
          url: location.href,
          hasEditor: Boolean(findEditor()),
        });
        return;
      }
      if (msg.action === 'focus_ack') {
        focusAckResolver?.();
        return;
      }
      if (msg.action !== 'extract_image') return;
      const focus = {
        acquire: () =>
          new Promise((resolve) => {
            focusAckResolver = resolve;
            // Another chat tab may be sending; wait for our turn (bounded).
            setTimeout(resolve, 120000);
            try {
              port.postMessage({ action: 'focus_request' });
            } catch (_e) {
              resolve();
            }
          }),
        release: () => {
          try {
            port.postMessage({ action: 'focus_release' });
          } catch (_e) {}
        },
      };
      try {
        const text = await runImageOcr(msg.dataUrl, msg.prompt, focus);
        port.postMessage({ ok: true, text });
      } catch (err) {
        console.error(`[Chat OCR] ${SITE.label} failed:`, err);
        port.postMessage({ ok: false, error: err?.message || String(err) });
      }
    });
  });
}
