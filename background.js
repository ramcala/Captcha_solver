// Clicking the toolbar icon opens the extension in Chrome's side panel (on the
// right). The panel stays open while tabs switch, unlike a popup.
chrome.sidePanel
  ?.setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.warn('[OCR] side panel setup failed:', err));

// background.js — Runs OCR on demand through a Gemini or Qwen browser tab and
// stores results in chrome.storage.local.
// -----------------------------------------------------------------------------

async function updateStoredScan(mutator) {
  const stored = await chrome.storage.local.get(['ocrScanResults']);
  const scan = stored.ocrScanResults;
  if (!scan || !Array.isArray(scan.ocrResults)) return null;
  mutator(scan);
  await chrome.storage.local.set({ ocrScanResults: scan });
  return scan;
}

// -----------------------------------------------------------------------------
// Chat-site OCR (Gemini, Qwen) in a browser tab, without switching
//    tabs. chat_ocr.js runs in that tab and answers over a Port.
// -----------------------------------------------------------------------------
const CHAT_PROVIDERS = {
  gemini: {
    label: 'Gemini',
    urls: ['https://gemini.google.com/*'],
    home: 'https://gemini.google.com/app',
  },
  qwen: {
    label: 'Qwen',
    urls: ['https://chat.qwen.ai/*'],
    home: 'https://chat.qwen.ai/',
  },
};

const CHAT_PORT_NAME = 'chat-ocr-channel';

function waitForTabComplete(tabId, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('Timed out waiting for the chat tab to load.'));
    }, timeoutMs);

    function listener(updatedId, changeInfo) {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        if (done) return;
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        setTimeout(resolve, 1500);
      }
    }

    chrome.tabs.onUpdated.addListener(listener);

    // Handle case where tab already completed before listener attached
    chrome.tabs.get(tabId).then((t) => {
      if (t && t.status === 'complete' && !t.discarded && !done) {
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        setTimeout(resolve, 500);
      }
    }).catch(() => {});
  });
}

// Rejects if `promise` doesn't settle within `ms` (chrome.scripting.executeScript
// can hang forever on a frozen/background tab).
function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`TIMEOUT: ${label} (${ms / 1000}s)`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function setStatus(text) {
  console.log('[Background] Chat OCR:', text);
  return updateStoredScan((s) => {
    s.engineStatus = text;
  });
}

async function openChatTab(p) {
  const created = await chrome.tabs.create({ url: p.home, active: false });
  chrome.tabs.update(created.id, { autoDiscardable: false }).catch(() => {});
  await waitForTabComplete(created.id);
  return created.id;
}

async function getOrCreateChatTab(p) {
  await setStatus(`⏳ Looking for an open ${p.label} tab…`);
  const existing = await chrome.tabs.query({ url: p.urls });
  if (existing && existing.length > 0) {
    // Prefer a tab that is not discarded
    const tab = existing.find((t) => !t.discarded) || existing[0];
    // Keep Chrome Memory Saver from discarding it while we work
    chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    if (tab.discarded) {
      await setStatus(`⏳ ${p.label} tab was put to sleep by Chrome — reloading it…`);
      await chrome.tabs.reload(tab.id);
      await waitForTabComplete(tab.id);
    } else if (tab.status !== 'complete') {
      await setStatus(`⏳ Waiting for the ${p.label} tab to finish loading…`);
      await waitForTabComplete(tab.id);
    }
    return tab.id;
  }

  await setStatus(`⏳ Opening a new ${p.label} tab in the background…`);
  return openChatTab(p);
}

async function injectTopFrame(tabId) {
  const [check] = await withTimeout(
    chrome.scripting.executeScript({
      target: { tabId },
      injectImmediately: true,
      func: () => Boolean(window.__chatOcrInjected),
    }),
    5000,
    'checking chat tab'
  );

  if (!check || !check.result) {
    await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId },
        injectImmediately: true,
        files: ['chat_ocr.js'],
      }),
      5000,
      'injecting script into chat tab'
    );
  }
}

// Briefly brings the chat tab (and its window, if minimized/behind) to the
// front to wake a frozen tab, injects, then restores the user's tab/window.
async function injectWithBriefFocus(tabId) {
  const restore = await bringChatTabToFront(tabId);
  try {
    await new Promise((r) => setTimeout(r, 1500));
    await injectTopFrame(tabId);
  } finally {
    restore();
  }
}

// Asks the chat_ocr.js listener in the tab to answer over the Port. Resolves
// to the pong payload, or null if nothing answers (script missing / tab frozen).
function pingChatTab(tabId, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let settled = false;
    let port;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        port?.disconnect();
      } catch (_e) {}
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      port = chrome.tabs.connect(tabId, { name: CHAT_PORT_NAME });
    } catch (_e) {
      finish(null);
      return;
    }
    port.onMessage.addListener((msg) => finish(msg && msg.pong ? msg : null));
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish(null);
    });
    try {
      port.postMessage({ action: 'ping' });
    } catch (_e) {
      finish(null);
    }
  });
}

// Pings repeatedly until the script answers or `totalMs` runs out.
async function waitForPong(tabId, totalMs) {
  const start = Date.now();
  while (Date.now() - start < totalMs) {
    const pong = await pingChatTab(tabId, 2500);
    if (pong) return pong;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

async function describeTab(tabId) {
  try {
    const t = await chrome.tabs.get(tabId);
    let host = '';
    try {
      host = new URL(t.url || t.pendingUrl || '').host;
    } catch (_e) {}
    return `tab ${host || 'unknown page'}, status=${t.status}${t.discarded ? ', discarded' : ''}${t.frozen ? ', frozen' : ''}`;
  } catch (_e) {
    return 'tab was closed';
  }
}

// Returns the id of the tab the script is answering in (may be a new tab).
// chat_ocr.js is a declared content script on the chat sites, so any tab opened
// or reloaded after the extension loaded already has it; executeScript is only
// a fallback for older tabs.
async function ensureChatScript(p, tabId) {
  const problems = [];

  await setStatus(`⏳ Connecting to the ${p.label} tab…`);
  const hasAccess = await chrome.permissions.contains({ origins: p.urls }).catch(() => true);
  if (!hasAccess) {
    throw new Error(
      `The extension has no access to ${p.label} (Site access is restricted). In chrome://extensions → Details → Site access, choose "On all sites"`
    );
  }
  if (await pingChatTab(tabId)) return tabId;

  try {
    await injectTopFrame(tabId);
    if (await waitForPong(tabId, 4000)) return tabId;
    problems.push('existing tab: script injected but not answering');
  } catch (err) {
    problems.push(`existing tab: ${err.message}`);
    console.warn('[Background] Injection into existing tab failed:', err.message);
  }

  // The existing tab is unresponsive (frozen, blocked by a dialog such as
  // "Leave site?", or opened before the extension was reloaded). Don't reload it,
  // since that can raise a blocking dialog. Open a fresh tab instead; the
  // declared content script loads in it automatically.
  await setStatus(`⏳ Existing ${p.label} tab not responding — opening a fresh one in the background…`);
  let freshId = null;
  try {
    freshId = await openChatTab(p);
  } catch (err) {
    problems.push(`fresh tab: ${err.message}`);
  }

  if (freshId != null) {
    if (await waitForPong(freshId, 15000)) return freshId;
    try {
      await injectTopFrame(freshId);
      if (await waitForPong(freshId, 4000)) return freshId;
      problems.push('fresh tab: script injected but not answering');
    } catch (err) {
      problems.push(`fresh tab: ${err.message}`);
    }
  }

  // Last resort: bring the tab to the front for a moment to wake it.
  const target = freshId ?? tabId;
  await setStatus(`⏳ Waking the ${p.label} tab (switching to it for a moment)…`);
  try {
    await injectWithBriefFocus(target);
    if (await waitForPong(target, 4000)) return target;
    problems.push('after focusing: script not answering');
  } catch (err) {
    problems.push(`after focusing: ${err.message}`);
  }

  const where = await describeTab(target);
  throw new Error(
    `Could not connect to the ${p.label} tab [${where}; ${problems.join('; ')}]. Make sure ${p.home} opens and you're logged in, then try again.`
  );
}

// Loads a new, empty chat in the tab so a read can't see earlier answers.
async function startNewChat(p, tabId) {
  await chrome.tabs.update(tabId, { url: p.home });
  await new Promise((r) => setTimeout(r, 500));
  await waitForTabComplete(tabId);
  if (await waitForPong(tabId, 15000)) return tabId;
  return ensureChatScript(p, tabId);
}

// Brings the chat tab (and its window) to the front and returns a function that
// puts back whatever tab/window the user had in front before.
// Only one tab per window can be visible, and chat sites ignore a send from a
// hidden tab. So chat tabs take turns at the front: a tab waits here until no
// other chat tab is sending. The tab/window the user had in front is saved when
// the first chat tab takes the front and put back when the last one is done.
const FOCUS_HOLD_MAX_MS = 90000;
const focusWaiters = [];
let focusHeld = false;
let savedUserView = null; // { focusedWindowId, activeTabByWindow: Map }

async function rememberUserView(windowId) {
  if (!savedUserView) {
    const win = await chrome.windows.getLastFocused().catch(() => null);
    savedUserView = { focusedWindowId: win?.id ?? null, activeTabByWindow: new Map() };
  }
  if (!savedUserView.activeTabByWindow.has(windowId)) {
    const [active] = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
    savedUserView.activeTabByWindow.set(windowId, active?.id ?? null);
  }
}

function restoreUserView() {
  const view = savedUserView;
  savedUserView = null;
  if (!view) return;
  for (const tabId of view.activeTabByWindow.values()) {
    if (tabId != null) chrome.tabs.update(tabId, { active: true }).catch(() => {});
  }
  if (view.focusedWindowId != null) {
    chrome.windows.update(view.focusedWindowId, { focused: true }).catch(() => {});
  }
}

// Brings the chat tab (and its window) to the front once no other chat tab is
// using it. Returns a release function (safe to call more than once).
async function bringChatTabToFront(tabId) {
  if (focusHeld) await new Promise((resolve) => focusWaiters.push(resolve));
  focusHeld = true;

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(guard);
    const next = focusWaiters.shift();
    if (next) {
      next(); // hand the front straight to the next chat tab
    } else {
      focusHeld = false;
      restoreUserView();
    }
  };
  const guard = setTimeout(release, FOCUS_HOLD_MAX_MS);

  try {
    const chatTab = await chrome.tabs.get(tabId);
    await rememberUserView(chatTab.windowId);
    await chrome.tabs.update(tabId, { active: true });
    const chatWin = await chrome.windows.get(chatTab.windowId).catch(() => null);
    if (chatWin && (chatWin.state === 'minimized' || !chatWin.focused)) {
      const winUpdate = { focused: true };
      if (chatWin.state === 'minimized') winUpdate.state = 'normal';
      await chrome.windows.update(chatTab.windowId, winUpdate).catch(() => {});
    }
  } catch (err) {
    release();
    throw err;
  }
  return release;
}

function sendImageOverPort(p, tabId, dataUrl, timeoutMs = 180000) {
  return new Promise((resolve) => {
    let settled = false;
    let port;
    let restoreFocus = null;
    const releaseFocus = () => {
      const fn = restoreFocus;
      restoreFocus = null;
      fn?.();
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      releaseFocus();
      try {
        port?.disconnect();
      } catch (_e) {}
      resolve({ ok: false, error: `Timed out waiting for the ${p.label} tab response (${timeoutMs / 1000}s).` });
    }, timeoutMs);

    try {
      port = chrome.tabs.connect(tabId, { name: CHAT_PORT_NAME });
    } catch (err) {
      clearTimeout(timer);
      resolve({ ok: false, error: `Failed to connect to the ${p.label} tab: ${err.message}` });
      return;
    }

    port.onMessage.addListener(async (msg) => {
      if (settled) return;
      // The chat page asks to be in front only while it attaches and sends.
      if (msg?.action === 'focus_request') {
        try {
          if (!restoreFocus) {
            const release = await bringChatTabToFront(tabId);
            if (settled) release(); // read ended while waiting for our turn
            else restoreFocus = release;
          } else {
            // Already ours but hidden again (e.g. the user clicked away): re-show it.
            const t = await chrome.tabs.get(tabId);
            await chrome.tabs.update(tabId, { active: true });
            await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
          }
        } catch (_e) {}
        try {
          port.postMessage({ action: 'focus_ack' });
        } catch (_e) {}
        return;
      }
      if (msg?.action === 'focus_release') {
        releaseFocus();
        return;
      }
      settled = true;
      releaseFocus();
      clearTimeout(timer);
      try {
        port.disconnect();
      } catch (_e) {}
      resolve(msg || { ok: false, error: `Empty response from the ${p.label} tab.` });
    });

    port.onDisconnect.addListener(() => {
      if (settled) return;
      settled = true;
      releaseFocus();
      clearTimeout(timer);
      const errMsg =
        chrome.runtime.lastError?.message ||
        `${p.label} tab disconnected before replying (page may have reloaded).`;
      resolve({ ok: false, error: errMsg });
    });

    port.postMessage({ action: 'extract_image', dataUrl });
  });
}

// For comparing reads: ignore whitespace differences only.
function normalizeOcrText(text) {
  return (text || '').replace(/\s+/g, ' ').trim();
}

// "Read twice & compare": two reads, each in a new chat. If they disagree, a
// third read breaks the tie. Returns { ok, text, reads, agreement } where
// agreement is 'match' (2/2), 'majority' (2 of 3) or 'differ' (all different).
async function readWithComparison(p, tabRef, dataUrl, onProgress) {
  const reads = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt === 3) {
      const [a, b] = reads.map(normalizeOcrText);
      if (a === b) break;
    }
    await onProgress(attempt);
    tabRef.id = await startNewChat(p, tabRef.id);
    const reply = await sendImageOverPort(p, tabRef.id, dataUrl);
    if (!reply || !reply.ok) return { ok: false, error: reply?.error || 'Unknown error', reads };
    reads.push(reply.text || '[no text]');
  }

  const norm = reads.map(normalizeOcrText);
  if (reads.length === 2) return { ok: true, text: reads[0], reads, agreement: 'match' };
  if (norm[2] === norm[0] || norm[2] === norm[1]) {
    return { ok: true, text: reads[2], reads, agreement: 'majority' };
  }
  return { ok: true, text: reads[0], reads, agreement: 'differ' };
}

const chatQueueBusy = {};

async function runChatOcrQueue(providerKey, indices, doubleCheck) {
  const p = CHAT_PROVIDERS[providerKey];
  if (!p) return;
  const field = providerKey; // results are stored as item.gemini / item.qwen

  const now = Date.now();
  if (chatQueueBusy[providerKey] && now - chatQueueBusy[providerKey] < 900000) {
    await setStatus(`⏳ ${p.label} OCR is already running…`);
    return;
  }

  chatQueueBusy[providerKey] = now;
  const keepAlive = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => {});
  }, 15000);

  try {
    const stored = await chrome.storage.local.get(['ocrScanResults']);
    const scan = stored.ocrScanResults;
    if (!scan || !Array.isArray(scan.ocrResults) || scan.ocrResults.length === 0) {
      return;
    }

    const validIndices = (indices || []).filter(
      (i) => scan.ocrResults[i] && scan.ocrResults[i].dataUrl
    );
    if (validIndices.length === 0) {
      await setStatus(`⚠️ No readable image data available for ${p.label}.`);
      return;
    }

    const tabRef = { id: await getOrCreateChatTab(p) };
    tabRef.id = await ensureChatScript(p, tabRef.id);

    let hadError = false;
    for (let step = 0; step < validIndices.length; step++) {
      const idx = validIndices[step];
      const progress = `${step + 1}/${validIndices.length}`;
      await updateStoredScan((s) => {
        s.engineStatus = `🤖 Running ${p.label} OCR (${progress})…`;
        if (s.ocrResults[idx]) {
          s.ocrResults[idx][field] = { text: `⏳ Waiting for ${p.label}…`, pending: true };
        }
      });

      const currentStored = await chrome.storage.local.get(['ocrScanResults']);
      const item = currentStored.ocrScanResults?.ocrResults?.[idx];
      if (!item || !item.dataUrl) continue;

      let result;
      if (doubleCheck) {
        result = await readWithComparison(p, tabRef, item.dataUrl, (attempt) =>
          setStatus(
            attempt === 3
              ? `🤖 ${p.label} (${progress}): the two reads differ — reading a third time in a new chat…`
              : `🤖 ${p.label} (${progress}): read ${attempt} of 2 in a new chat…`
          )
        );
      } else {
        // Each image gets a new chat: no earlier replies to confuse, and a
        // freshly loaded page isn't yet slowed down by Chrome's background-tab
        // timer throttling (an old idle tab may only run timers once a minute).
        await setStatus(`🤖 ${p.label} (${progress}): opening a new chat…`);
        tabRef.id = await startNewChat(p, tabRef.id);
        const reply = await sendImageOverPort(p, tabRef.id, item.dataUrl);
        result = reply && reply.ok
          ? { ok: true, text: reply.text || '[no text]' }
          : { ok: false, error: reply?.error || 'Unknown error' };
      }

      await updateStoredScan((s) => {
        if (!s.ocrResults[idx]) return;
        if (result.ok) {
          const entry = { text: result.text, pending: false };
          if (result.reads) {
            entry.reads = result.reads;
            entry.agreement = result.agreement;
          }
          s.ocrResults[idx][field] = entry;
        } else {
          hadError = true;
          s.ocrResults[idx][field] = { text: `[Error: ${result.error}]`, pending: false, error: true };
          s.engineStatus = `❌ ${p.label} tab error: ${result.error}`;
        }
      });
    }

    if (!hadError) {
      await setStatus(
        `✅ ${p.label} OCR finished (${validIndices.length} image${validIndices.length > 1 ? 's' : ''}${doubleCheck ? ', read twice & compared' : ''}).`
      );
    }
  } catch (err) {
    console.error(`[Background] ${p.label} OCR error:`, err);
    await updateStoredScan((s) => {
      for (const idx of indices || []) {
        if (s.ocrResults[idx] && s.ocrResults[idx][field]?.pending) {
          s.ocrResults[idx][field] = { text: `[Error: ${err.message}]`, pending: false, error: true };
        }
      }
      s.engineStatus = `❌ ${p.label} tab error: ${err.message}`;
    });
  } finally {
    clearInterval(keepAlive);
    chatQueueBusy[providerKey] = 0;
  }
}

// Cross-origin images taint the page canvas, so content.js asks us to fetch
// the bytes: the service worker's <all_urls> host permission bypasses CORS.
async function fetchImageAsDataUrl(src) {
  // 'omit' first: CDNs that send `Access-Control-Allow-Origin: *` reject
  // credentialed requests. Only fall back to credentials for same-origin requests
  // to avoid leaking cookies to arbitrary third-party domains.
  let resp;
  let isSameOrigin = false;
  try {
    const srcUrl = new URL(src);
    const extUrl = new URL(chrome.runtime.getURL('/'));
    isSameOrigin = srcUrl.origin === extUrl.origin;
  } catch (_e) {
    // If URL parsing fails, treat as cross-origin
    isSameOrigin = false;
  }

  try {
    resp = await fetch(src, { credentials: 'omit' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  } catch (_e) {
    // Only use credentials for same-origin; never send cookies to third parties
    resp = await fetch(src, { credentials: isSameOrigin ? 'include' : 'omit' });
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const mime = (resp.headers.get('content-type') || 'image/png').split(';')[0].trim();
  const bytes = new Uint8Array(await resp.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

// -----------------------------------------------------------------------------
// Per-frame scan merging: content.js runs in every frame (the page and its
// iframes). Each frame reports here, and the popup sees one combined list.
// -----------------------------------------------------------------------------
let frameScanChain = Promise.resolve();

function storeFrameScan(msg, sender) {
  const tabId = sender.tab?.id;
  const frameId = sender.frameId || 0;
  if (tabId == null) return Promise.resolve();

  frameScanChain = frameScanChain.then(async () => {
    const stored = await chrome.storage.local.get(['ocrFrameScans', 'ocrScanResults']);
    let frames = stored.ocrFrameScans;
    const topUrl = frameId === 0 ? msg.url : sender.tab?.url;
    const isNewPage =
      !frames || frames.tabId !== tabId || (frameId === 0 && frames.topUrl !== msg.url);
    if (isNewPage) frames = { tabId, topUrl, frames: {} };
    if (frameId === 0) frames.topUrl = msg.url;
    frames.frames[frameId] = { url: msg.url, ocrResults: msg.ocrResults || [], inputs: msg.inputs || [], buttons: msg.buttons || [] };

    // Keep engine results already obtained for the same image.
    const previous = new Map();
    const prevScan = stored.ocrScanResults;
    if (!isNewPage && prevScan && Array.isArray(prevScan.ocrResults)) {
      for (const item of prevScan.ocrResults) previous.set(`${item.frameId}|${item.src}`, item);
    }

    const ocrResults = [];
    const inputs = [];
    const buttons = [];
    const ids = Object.keys(frames.frames).map(Number).sort((a, b) => a - b);
    for (const id of ids) {
      const f = frames.frames[id];
      for (const item of f.ocrResults) {
        const old = previous.get(`${id}|${item.src}`);
        ocrResults.push(old && item.dataUrl ? { ...old, ...item, text: old.text ?? item.text } : { ...item, frameId: id });
        ocrResults[ocrResults.length - 1].frameId = id;
      }
      inputs.push(...f.inputs.map((inp) => ({ ...inp, frameId: id })));
      buttons.push(...f.buttons.map((btn) => ({ ...btn, frameId: id })));
    }

    await chrome.storage.local.set({
      ocrFrameScans: frames,
      ocrScanResults: { tabId: frames.tabId, url: frames.topUrl, timestamp: Date.now(), ocrResults, inputs, buttons },
    });
    // Not awaited: the OCR can take minutes and must not hold up other frames.
    maybeRunAutoFlow(tabId, frames.topUrl, ocrResults, inputs, buttons).catch((err) =>
      console.error('[Background] auto flow failed:', err)
    );
  }).catch((err) => console.error('[Background] storeFrameScan failed:', err));
  return frameScanChain;
}

// -----------------------------------------------------------------------------
// Flow: OCR one chosen image, then type the answer into one chosen input on the
// page. Never runs on CAPTCHAs (content.js marks those and refuses to fill).
// -----------------------------------------------------------------------------
// Runs inside the page (via executeScript), so it must be self-contained.
// Uses the same CAPTCHA rules as content.js: never fills on CAPTCHA pages or fields.
function fillInputInPage(target, value, onlyIfEmpty) {
  const CAPTCHA_RE = /captcha|recaptcha|hcaptcha|turnstile|not a robot|verification code|security code|verify you are human/i;
  const deep = (sel) => {
    const out = [];
    const stack = [document];
    while (stack.length) {
      const root = stack.pop();
      out.push(...root.querySelectorAll(sel));
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) stack.push(el.shadowRoot);
    }
    return out;
  };
  const pageHasCaptcha =
    deep('[data-sitekey], .g-recaptcha, .h-captcha, .cf-turnstile').length > 0 ||
    deep('iframe').some((f) => /recaptcha|hcaptcha|challenges\.cloudflare\.com|captcha/i.test(f.src || ''));
  if (pageHasCaptcha) return { ok: false, error: 'This page has a CAPTCHA; the extension does not fill inputs here.' };
  // Find the input by selector, then id, then name (scans made by an older
  // content.js have no selector).
  const fields = deep('input, textarea');
  let el = null;
  if (target.selector) {
    try { el = deep(target.selector)[0] || null; } catch (_) { el = null; }
  }
  if (!el && target.id) el = fields.find((f) => f.id === target.id) || null;
  if (!el && target.name) el = fields.find((f) => f.getAttribute('name') === target.name) || null;
  const label = target.selector || (target.id ? '#' + target.id : target.name ? `[name=${target.name}]` : '(no id or name)');
  if (!el) return { ok: false, error: `Input not found: ${label}. Scan the tab again and pick the input again.` };
  let node = el;
  for (let d = 0; node && node.nodeType === 1 && d < 5; d++, node = node.parentElement) {
    // if (d === 0 && node.hasAttribute('data-sitekey')) return { ok: false, error: 'That input looks like a CAPTCHA field; skipped.' };
    for (const a of ['id', 'name', 'class', 'alt', 'title', 'placeholder', 'aria-label', 'src', 'data-sitekey']) {
      const v = node.getAttribute(a);
      // if (v && CAPTCHA_RE.test(v)) return { ok: false, error: 'That input looks like a CAPTCHA field; skipped.' };
    }
  }
  if (el.disabled || el.readOnly) return { ok: false, error: 'That input is disabled or read-only.' };
  // The automatic flow never overwrites what is already there (e.g. typed by the user).
  if (onlyIfEmpty && el.value) return { ok: false, skipped: true, error: 'The input already has a value; left unchanged.' };
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  el.focus();
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const oldOutline = el.style.outline;
  el.style.outline = '3px solid #34a853';
  setTimeout(() => { el.style.outline = oldOutline; }, 2000);
  return { ok: true };
}

// Clicks a button in the page (via executeScript). Never clicks on CAPTCHA pages.
function clickButtonInPage(target) {
  const CAPTCHA_RE = /captcha|recaptcha|hcaptcha|turnstile|not a robot|verification code|security code|verify you are human/i;
  const deep = (sel) => {
    const out = [];
    const stack = [document];
    while (stack.length) {
      const root = stack.pop();
      out.push(...root.querySelectorAll(sel));
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) stack.push(el.shadowRoot);
    }
    return out;
  };
  const pageHasCaptcha =
    deep('[data-sitekey], .g-recaptcha, .h-captcha, .cf-turnstile').length > 0 ||
    deep('iframe').some((f) => /recaptcha|hcaptcha|challenges\.cloudflare\.com|captcha/i.test(f.src || ''));
  if (pageHasCaptcha) return { ok: false, error: 'This page has a CAPTCHA; the extension does not click buttons here.' };
  // Find the button by selector, then id, then name.
  const buttons = deep('button');
  let el = null;
  if (target.selector) {
    try { el = deep(target.selector)[0] || null; } catch (_) { el = null; }
  }
  if (!el && target.id) el = buttons.find((b) => b.id === target.id) || null;
  if (!el && target.name) el = buttons.find((b) => b.getAttribute('name') === target.name) || null;
  const label = target.selector || (target.id ? '#' + target.id : target.name ? `[name=${target.name}]` : '(no id or name)');
  if (!el) return { ok: false, error: `Button not found: ${label}. Scan the tab again and pick the button again.` };
  // Check ancestors for CAPTCHA attributes
  let node = el;
  for (let d = 0; node && node.nodeType === 1 && d < 5; d++, node = node.parentElement) {
    for (const a of ['id', 'name', 'class', 'alt', 'title', 'aria-label', 'src', 'data-sitekey']) {
      const v = node.getAttribute(a);
      if (v && CAPTCHA_RE.test(v)) return { ok: false, error: 'That button looks like a CAPTCHA button; skipped.' };
    }
  }
  if (el.disabled) return { ok: false, error: 'That button is disabled.' };
  // Click like a user: full pointer/mouse sequence
  const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.click();
  // Visual feedback
  const oldOutline = el.style.outline;
  el.style.outline = '3px solid #1a73e8';
  setTimeout(() => { el.style.outline = oldOutline; }, 2000);
  return { ok: true };
}

async function runFlow({ provider: providerKey, imageIndex, inputIndex, imageSelector, inputSelector, doubleCheck, buttonIndex, buttonSelector }) {
  const p = CHAT_PROVIDERS[providerKey];
  if (!p) return;
  const stored = await chrome.storage.local.get(['ocrScanResults', 'ocrFrameScans']);
  const scan = stored.ocrScanResults;
  // The page may have been re-scanned since the choice was made: find the
  // elements again by selector, falling back to the list position.
  const imgPos = imageSelector ? (scan?.ocrResults || []).findIndex((it) => it.selector === imageSelector) : -1;
  if (imgPos !== -1) imageIndex = imgPos;
  const inpPos = inputSelector ? (scan?.inputs || []).findIndex((it) => it.selector === inputSelector) : -1;
  if (inpPos !== -1) inputIndex = inpPos;

  const image = scan?.ocrResults?.[imageIndex];
  const input = scan?.inputs?.[inputIndex];
  const tabId = stored.ocrFrameScans?.tabId;
  if (!image || !input || tabId == null) {
    await setStatus('⚠️ Flow: pick an image and an input first (scan the tab again if the lists are empty).');
    return;
  }
  if (image.captcha || input.captcha) {
    await setStatus('🚫 Flow: that image or input looks like a CAPTCHA. The extension does not run on CAPTCHAs.');
    return;
  }
  // Take the image again from the page as it is now, so a changed or reloaded
  // image is read instead of the copy from the last scan.
  await setStatus('▶ Flow: taking the newest copy of the image from the page…');
  const fresh = await captureFreshImage(tabId, image);
  if (fresh?.captcha) {
    await setStatus('🚫 Flow: that image is part of a CAPTCHA. The extension does not run on CAPTCHAs.');
    return;
  }
  if (fresh?.ok && fresh.dataUrl) {
    await updateStoredScan((s) => {
      const item = s.ocrResults?.[imageIndex];
      if (!item) return;
      item.dataUrl = fresh.dataUrl;
      if (fresh.src) item.src = fresh.src;
      // Answers from the old image no longer apply.
      for (const key of Object.keys(CHAT_PROVIDERS)) delete item[key];
    });
  } else if (!image.dataUrl) {
    await setStatus(`⚠️ Flow: that image could not be read (${fresh?.error || 'cross-origin'}).`);
    return;
  }

  await setStatus(`▶ Flow 1/2: reading the image with ${p.label}…`);
  await runChatOcrQueue(providerKey, [imageIndex], Boolean(doubleCheck));

  const after = await chrome.storage.local.get(['ocrScanResults']);
  const entry = after.ocrScanResults?.ocrResults?.[imageIndex]?.[providerKey];
  if (!entry || entry.pending || entry.error) {
    await setStatus(`❌ Flow: no OCR answer from ${p.label}${entry?.error ? ` (${entry.text})` : ''}; the input was not filled.`);
    return;
  }
  const value = String(entry.text || '').trim();
  if (!value || value === '[no text]') {
    await setStatus('⚠️ Flow: the OCR answer was empty; the input was not filled.');
    return;
  }

  await setStatus('▶ Flow 2/2: filling the input…');
  // Fill through executeScript rather than a message to content.js: the page's
  // content script may be gone (extension reloaded) or older than this version.
  // Every arg must be serializable, so missing fields become null.
  const target = {
    selector: input.selector || null,
    id: input.id || null,
    name: input.name || null,
  };
  let reply;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [input.frameId || 0] },
      func: fillInputInPage,
      args: [target, value, false],
    });
    reply = res?.result || { ok: false, error: 'no answer from the page' };
  } catch (err) {
    reply = { ok: false, error: `The page could not be reached (${err?.message || err}). Reload it and scan again.` };
  }
  const name = input.id ? `#${input.id}` : input.name ? `[name=${input.name}]` : input.selector;
  if (!reply?.ok) {
    await setStatus(`❌ Flow: ${reply?.error || 'could not fill the input.'}`);
    return;
  }
  await setStatus(`✅ Flow: "${value.length > 60 ? value.slice(0, 60) + '…' : value}" was put into ${name}.`);

  // If a button was selected, click it after filling the input
  if (buttonSelector || (buttonIndex !== undefined && buttonIndex !== null)) {
    const scanAfter = await chrome.storage.local.get(['ocrScanResults']);
    const buttons = scanAfter.ocrScanResults?.buttons || [];
    let btnPos = buttonSelector ? buttons.findIndex((it) => it.selector === buttonSelector) : -1;
    if (btnPos !== -1) buttonIndex = btnPos;
    const button = buttons[buttonIndex];
    if (button && !button.captcha) {
      await setStatus('▶ Flow 3/3: clicking the button…');
      const btnTarget = {
        selector: button.selector || null,
        id: button.id || null,
        name: button.name || null,
      };
      let btnReply;
      try {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [button.frameId || 0] },
          func: clickButtonInPage,
          args: [btnTarget],
        });
        btnReply = res?.result || { ok: false, error: 'no answer from the page' };
      } catch (err) {
        btnReply = { ok: false, error: `The page could not be reached (${err?.message || err}).` };
      }
      const btnName = button.id ? `#${button.id}` : button.name ? `[name=${button.name}]` : button.selector || button.text?.slice(0, 30) || 'button';
      await setStatus(
        btnReply?.ok
          ? `✅ Flow done: clicked ${btnName}.`
          : `❌ Flow: ${btnReply?.error || 'could not click the button.'}`
      );
    } else if (button?.captcha) {
      await setStatus('🚫 Flow: that button looks like a CAPTCHA button; not clicked.');
    } else {
      await setStatus('⚠️ Flow: button not found or not selected; skipping click.');
    }
  }
}

// -----------------------------------------------------------------------------
// Automatic flow: when a page with a saved rule (Flow card → "Run
// automatically") loads, OCR its image and fill its input, but only if the
// input is empty. Runs at most once per page load per tab. Never on CAPTCHAs.
// -----------------------------------------------------------------------------
function pageKeyOf(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch (_e) {
    return url || '';
  }
}

// tabId → page URL the automatic flow already ran on (kept in session storage
// so a service-worker restart doesn't run it again for the same load).
const autoFlowRan = new Map();
const autoFlowRanLoaded = chrome.storage.session
  .get(['autoFlowRan'])
  .then((s) => {
    for (const [k, v] of Object.entries(s.autoFlowRan || {})) autoFlowRan.set(Number(k), v);
  })
  .catch(() => {});

function saveAutoFlowRan() {
  chrome.storage.session.set({ autoFlowRan: Object.fromEntries(autoFlowRan) }).catch(() => {});
}

// A new load (reload or navigation) of the tab may run the flow again.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' && autoFlowRan.delete(tabId)) saveAutoFlowRan();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (autoFlowRan.delete(tabId)) saveAutoFlowRan();
});

async function maybeRunAutoFlow(tabId, pageUrl, ocrResults, inputs, buttons) {
  const stored = await chrome.storage.local.get(['ocrFlows', 'ocrDoubleCheck']);
  const rule = (stored.ocrFlows || {})[pageKeyOf(pageUrl)];
  if (!rule || !rule.auto || !rule.image || !rule.input || !CHAT_PROVIDERS[rule.engine]) return;

  // Wait until both the image (readable) and the input have been scanned.
  const image = ocrResults.find((it) => it.selector === rule.image);
  const input = inputs.find((it) => it.selector === rule.input);
  if (!image || !input || !image.dataUrl) return;
  if (image.captcha || input.captcha) return;
  watchInput(tabId, input);

  await autoFlowRanLoaded;
  // Check and mark with no await in between, so frames reporting at the same
  // time can't start it twice.
  if (autoFlowRan.get(tabId) === pageUrl) return;
  autoFlowRan.set(tabId, pageUrl);
  saveAutoFlowRan();

  if (input.filled) {
    await setStatus('⏭ Auto flow: the input already has a value; nothing to do.');
    return;
  }
  await runAutoFlow(tabId, rule.engine, image, input, buttons, Boolean(stored.ocrDoubleCheck), rule.button, rule.buttonSelector);
}

// Re-captures the chosen image from the page right now, so the newest image
// it shows is read (not the copy from the first scan). Null if it can't.
async function captureFreshImage(tabId, image) {
  try {
    return await chrome.tabs.sendMessage(
      tabId,
      { action: 'capture_image', selector: image.selector },
      { frameId: image.frameId || 0 }
    );
  } catch (_err) {
    return null;
  }
}

// Checks the input in the page again: true only if it is still empty.
async function inputStillEmpty(tabId, input) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [input.frameId || 0] },
      func: (sel) => {
        const roots = [document];
        for (let i = 0; i < roots.length; i++) {
          const el = roots[i].querySelector(sel);
          if (el) return !el.value;
          for (const n of roots[i].querySelectorAll('*')) if (n.shadowRoot) roots.push(n.shadowRoot);
        }
        return null;
      },
      args: [input.selector],
    });
    return res?.result !== false;
  } catch (_err) {
    return true; // fillInputInPage checks again before filling
  }
}

async function runAutoFlow(tabId, providerKey, image, input, buttons, doubleCheck, buttonSelector, buttonIndex) {
  const p = CHAT_PROVIDERS[providerKey];
  if (!(await inputStillEmpty(tabId, input))) {
    await setStatus('⏭ Auto flow: the input already has a value; nothing to do.');
    return;
  }
  // Reload the image from the page and use the newest one.
  const fresh = await captureFreshImage(tabId, image);
  if (fresh?.captcha) {
    await setStatus('⏭ Auto flow: the image is part of a CAPTCHA; not allowed.');
    return;
  }
  const dataUrl = fresh?.ok && fresh.dataUrl ? fresh.dataUrl : image.dataUrl;
  if (!dataUrl) {
    await setStatus(`❌ Auto flow: the image could not be read (${fresh?.error || 'unknown'}).`);
    return;
  }
  if (chatQueueBusy[providerKey] && Date.now() - chatQueueBusy[providerKey] < 900000) {
    await setStatus(`⏭ Auto flow skipped: ${p.label} OCR is busy with another read.`);
    return;
  }
  chatQueueBusy[providerKey] = Date.now();
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 15000);

  let value = '';
  try {
    await setStatus(`▶ Auto flow 1/2: reading the image with ${p.label}…`);
    const tabRef = { id: await getOrCreateChatTab(p) };
    tabRef.id = await ensureChatScript(p, tabRef.id);
    let result;
    if (doubleCheck) {
      result = await readWithComparison(p, tabRef, dataUrl, (attempt) =>
        setStatus(`▶ Auto flow 1/2: ${p.label} read ${attempt}${attempt === 3 ? ' (tie-break)' : ' of 2'}…`)
      );
    } else {
      tabRef.id = await startNewChat(p, tabRef.id);
      const reply = await sendImageOverPort(p, tabRef.id, dataUrl);
      result = reply && reply.ok ? { ok: true, text: reply.text } : { ok: false, error: reply?.error || 'Unknown error' };
    }
    if (!result.ok) {
      await setStatus(`❌ Auto flow: no OCR answer from ${p.label} (${result.error}); the input was not filled.`);
      return;
    }
    value = String(result.text || '').trim();
  } catch (err) {
    await setStatus(`❌ Auto flow: ${p.label} error: ${err.message}`);
    return;
  } finally {
    clearInterval(keepAlive);
    chatQueueBusy[providerKey] = 0;
  }

  if (!value || value === '[no text]') {
    await setStatus('⚠️ Auto flow: the OCR answer was empty; the input was not filled.');
    return;
  }

  await setStatus('▶ Auto flow 2/2: filling the input…');
  const target = { selector: input.selector || null, id: input.id || null, name: input.name || null };
  let reply;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [input.frameId || 0] },
      func: fillInputInPage,
      args: [target, value, true],
    });
    reply = res?.result || { ok: false, error: 'no answer from the page' };
  } catch (err) {
    reply = { ok: false, error: `The page could not be reached (${err?.message || err}).` };
  }
  const name = input.id ? `#${input.id}` : input.name ? `[name=${input.name}]` : input.selector;
  if (!reply.ok) {
    await setStatus(`${reply.skipped ? '⏭' : '❌'} Auto flow: ${reply.error}`);
    return;
  }
  await setStatus(`✅ Auto flow: "${value.length > 60 ? value.slice(0, 60) + '…' : value}" was put into ${name}.`);

  // If a button was selected, click it after filling the input
  if (buttonSelector || (buttonIndex !== undefined && buttonIndex !== null)) {
    let btnPos = buttonSelector ? buttons.findIndex((it) => it.selector === buttonSelector) : -1;
    if (btnPos !== -1) buttonIndex = btnPos;
    const button = buttons[buttonIndex];
    if (button && !button.captcha) {
      await setStatus('▶ Auto flow 3/3: clicking the button…');
      const btnTarget = {
        selector: button.selector || null,
        id: button.id || null,
        name: button.name || null,
      };
      let btnReply;
      try {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [button.frameId || 0] },
          func: clickButtonInPage,
          args: [btnTarget],
        });
        btnReply = res?.result || { ok: false, error: 'no answer from the page' };
      } catch (err) {
        btnReply = { ok: false, error: `The page could not be reached (${err?.message || err}).` };
      }
      const btnName = button.id ? `#${button.id}` : button.name ? `[name=${button.name}]` : button.selector || button.text?.slice(0, 30) || 'button';
      await setStatus(
        btnReply?.ok
          ? `✅ Auto flow done: clicked ${btnName}.`
          : `❌ Auto flow: ${btnReply?.error || 'could not click the button.'}`
      );
    } else if (button?.captcha) {
      await setStatus('🚫 Auto flow: that button looks like a CAPTCHA button; not clicked.');
    } else {
      await setStatus('⚠️ Auto flow: button not found or not selected; skipping click.');
    }
  }
}

// After the page loads, the content script in the input's frame watches the
// chosen input. If the input is cleared (by you or by the page), the
// automatic flow runs again with the newest image: at most once every 5 s and
// at most 5 times per page load, so it can never loop.
const AUTO_RERUN_MAX = 5;
const AUTO_RERUN_GAP_MS = 5000;
const autoFlowReruns = new Map(); // tabId → { url, count, last }

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') autoFlowReruns.delete(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => autoFlowReruns.delete(tabId));

function watchInput(tabId, input) {
  chrome.tabs
    .sendMessage(tabId, { action: 'watch_input', selector: input.selector }, { frameId: input.frameId || 0 })
    .catch(() => {});
}

async function onInputCleared(tabId, frameId, selector) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  const stored = await chrome.storage.local.get(['ocrFlows', 'ocrDoubleCheck', 'ocrScanResults', 'ocrFrameScans']);
  const rule = (stored.ocrFlows || {})[pageKeyOf(tab.url)];
  if (!rule || !rule.auto || rule.input !== selector || !CHAT_PROVIDERS[rule.engine]) return;
  if (stored.ocrFrameScans?.tabId !== tabId) return;
  const scan = stored.ocrScanResults;
  const image = (scan?.ocrResults || []).find((it) => it.selector === rule.image);
  const input = (scan?.inputs || []).find((it) => it.selector === rule.input && (it.frameId || 0) === frameId);
  if (!image || !input || image.captcha || input.captcha) return;

  const prev = autoFlowReruns.get(tabId);
  const state = prev && prev.url === tab.url ? prev : { url: tab.url, count: 0, last: 0 };
  if (Date.now() - state.last < AUTO_RERUN_GAP_MS) return;
  if (state.count >= AUTO_RERUN_MAX) {
    await setStatus(`⏭ Auto flow: the input was cleared again, but it was already refilled ${AUTO_RERUN_MAX} times on this page load. Reload the page to start over.`);
    return;
  }
  state.count++;
  state.last = Date.now();
  autoFlowReruns.set(tabId, state);
  await setStatus('🔁 Auto flow: the input was cleared; reading the newest image again…');
  await runAutoFlow(tabId, rule.engine, image, input, Boolean(stored.ocrDoubleCheck));
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'input_cleared' && sender.tab) {
    onInputCleared(sender.tab.id, sender.frameId || 0, msg.selector);
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === 'run_flow') {
    runFlow(msg);
    sendResponse({ ok: true, started: true });
    return false;
  }

  if (msg.action === 'store_frame_scan') {
    storeFrameScan(msg, sender).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.action === 'fetch_image_dataurl') {
    fetchImageAsDataUrl(msg.src)
      .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === 'run_chat_ocr') {
    runChatOcrQueue(msg.provider, msg.indices || [], Boolean(msg.doubleCheck));
    sendResponse({ ok: true, started: true });
    return false;
  }
});
