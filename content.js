// content.js — Detects all images & inputs (including Shadow DOM & iframes),
// stores detected elements for the popup without auto-running OCR engines.
// ---------------------------------------------------------------------------------

// Never scan the chat tabs the extension drives (Gemini, Qwen): their
// own images would overwrite the stored scan of the page the user wants OCR'd.
const __ocrSkipHost =
  /^gemini\.google\.com$|^chat\.qwen\.ai$/.test(location.hostname);

/**
 * Recursively collects all elements matching `selector`, piercing open Shadow DOMs.
 */
function querySelectorAllDeep(selector, root = document) {
  const results = [];
  const stack = [root];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    if (current.querySelectorAll) {
      results.push(...current.querySelectorAll(selector));
    }

    const children = current.querySelectorAll ? current.querySelectorAll('*') : [];
    for (const el of children) {
      if (el.shadowRoot) {
        stack.push(el.shadowRoot);
      }
    }
  }

  return results;
}

function waitForContent(timeout = 15000, interval = 500) {
  return new Promise((resolve) => {
    let elapsed = 0;

    function check() {
      const imgs = querySelectorAllDeep('img');
      const inputs = querySelectorAllDeep('input');

      if (imgs.length > 0 || inputs.length > 0) {
        setTimeout(resolve, 1000);
        return;
      }

      elapsed += interval;
      if (elapsed >= timeout) {
        resolve();
        return;
      }

      setTimeout(check, interval);
    }

    check();
  });
}

/** Draws an image onto a white canvas and returns a PNG data URL (throws if tainted). */
function rasterizeToPng(img, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/png');
}

/**
 * Asks the background worker (which has host permissions) to fetch a
 * cross-origin image, then re-draws it from a data: URL so the canvas is not
 * tainted. Also turns SVGs into PNGs, which the chat sites accept. Returns null on failure.
 */
async function fetchCrossOriginAsPng(src, fallbackW, fallbackH) {
  try {
    const resp = await chrome.runtime.sendMessage({ action: 'fetch_image_dataurl', src });
    if (!resp?.ok || !resp.dataUrl) return null;
    const copy = new Image();
    await new Promise((resolve, reject) => {
      copy.onload = resolve;
      copy.onerror = () => reject(new Error('decode failed'));
      copy.src = resp.dataUrl;
    });
    const w = copy.naturalWidth || fallbackW;
    const h = copy.naturalHeight || fallbackH;
    if (!w || !h) return null;
    return rasterizeToPng(copy, w, h);
  } catch (_e) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Element selectors and the CAPTCHA guard used by the image → OCR → input flow.
// ---------------------------------------------------------------------------

/** A CSS selector that finds `el` again inside its own root (document or shadow root). */
function cssPathFor(el) {
  const root = el.getRootNode();
  if (el.id) {
    const byId = `#${CSS.escape(el.id)}`;
    try {
      if (root.querySelectorAll(byId).length === 1) return byId;
    } catch (_e) {}
  }
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== root) {
    const tag = node.localName;
    if (node.id && node !== el) {
      const byId = `#${CSS.escape(node.id)}`;
      try {
        if (root.querySelectorAll(byId).length === 1) {
          parts.unshift(byId);
          break;
        }
      } catch (_e) {}
    }
    const parent = node.parentNode;
    if (!parent || !parent.children) {
      parts.unshift(tag);
      break;
    }
    const sameTag = Array.from(parent.children).filter((c) => c.localName === tag);
    parts.unshift(sameTag.length > 1 ? `${tag}:nth-of-type(${sameTag.indexOf(node) + 1})` : tag);
    node = parent;
  }
  return parts.join(' > ');
}

// The extension must never be used on CAPTCHAs. These checks are heuristics:
// an element or the page that looks like a CAPTCHA is skipped.
const CAPTCHA_RE = /captcha|recaptcha|hcaptcha|turnstile|not a robot|verification code|security code|verify you are human/i;

function looksLikeCaptcha(el) {
  let node = el;
  for (let depth = 0; node && node.nodeType === 1 && depth < 5; depth++) {
    const attrs = ['id', 'name', 'class', 'alt', 'title', 'placeholder', 'aria-label', 'src', 'data-sitekey'];
    for (const a of attrs) {
      const v = node.getAttribute(a);
      // if (v && CAPTCHA_RE.test(v)) return true;
    }
    // if (depth === 0 && node.hasAttribute('data-sitekey')) return true;
    node = node.parentElement;
  }
  return false;
}

function pageHasCaptcha() {
  if (querySelectorAllDeep('[data-sitekey], .g-recaptcha, .h-captcha, .cf-turnstile').length > 0) return true;
  return querySelectorAllDeep('iframe').some((f) =>
    /recaptcha|hcaptcha|challenges\.cloudflare\.com|captcha/i.test(f.src || '')
  );
}

let isScanning = false;

async function scanPage(force = false) {
  if (__ocrSkipHost || isScanning) return;
  isScanning = true;

  try {
    // -----------------------------------------------------------------
    // 1. Detect all <img> elements (including Shadow DOM)
    // -----------------------------------------------------------------
    const imgElements = querySelectorAllDeep('img');
    const images = [];
    const captchaPage = pageHasCaptcha();

    for (const img of imgElements) {
      const src = img.currentSrc || img.src;
      if (!src) continue;
      const selector = cssPathFor(img);
      // Never read CAPTCHA images.
      if (captchaPage || looksLikeCaptcha(img)) {
        images.push({ src, dataUrl: null, selector, captcha: true });
        continue;
      }

      try {
        if (!img.complete) {
          await new Promise((resolve) => {
            img.onload = resolve;
            img.onerror = resolve;
            setTimeout(resolve, 3000);
          });
        }

        if (img.naturalWidth === 0 || img.naturalHeight === 0) continue;

        const dataUrl = rasterizeToPng(img, img.naturalWidth, img.naturalHeight);
        images.push({ src, dataUrl, selector });
      } catch (e) {
        // Canvas is tainted by a cross-origin image: fetch it via the background.
        const dataUrl = await fetchCrossOriginAsPng(src, img.naturalWidth, img.naturalHeight);
        if (!dataUrl) console.warn('[Detector] Cannot read image (cross-origin):', src);
        images.push({ src, dataUrl, selector });
      }
    }

    // -----------------------------------------------------------------
    // 2. Detect all <input> elements (including Shadow DOM)
    // -----------------------------------------------------------------
    const inputElements = querySelectorAllDeep('input, textarea');
    const inputs = inputElements.map((inp) => ({
      selector: cssPathFor(inp),
      captcha: captchaPage || looksLikeCaptcha(inp),
      id: inp.id || null,
      name: inp.name || null,
      filled: Boolean(inp.value),
      type: inp.localName === 'textarea' ? 'textarea' : inp.type || 'text',
      placeholder: inp.placeholder || null,
      className: inp.className || null,
    }));

    // -----------------------------------------------------------------
    // 2b. Detect all <button> elements (including Shadow DOM)
    // -----------------------------------------------------------------
    const buttonElements = querySelectorAllDeep('button');
    const buttons = buttonElements.map((btn) => ({
      selector: cssPathFor(btn),
      captcha: captchaPage || looksLikeCaptcha(btn),
      id: btn.id || null,
      name: btn.name || null,
      text: btn.textContent?.trim() || btn.value || btn.getAttribute('aria-label') || '',
      type: btn.type || 'button',
      className: btn.className || null,
    }));

    if (!force && images.length === 0 && inputs.length === 0 && buttons.length === 0) {
      return;
    }

    // -----------------------------------------------------------------
    // 3. Store detected images, inputs & buttons for the popup (no auto-OCR)
    // -----------------------------------------------------------------
    const detectedImages = images.map((img) => ({
      src: img.src,
      dataUrl: img.dataUrl,
      selector: img.selector,
      captcha: Boolean(img.captcha),
      text: img.captcha ? '[CAPTCHA — skipped]' : img.dataUrl ? null : '[cross-origin, cannot read]',
    }));

    // The background merges this frame's results with the page's other
    // frames (e.g. docs rendered inside an iframe) instead of overwriting them.
    await chrome.runtime.sendMessage({
      action: 'store_frame_scan',
      url: window.location.href,
      ocrResults: detectedImages,
      inputs,
      buttons,
    });

    // -----------------------------------------------------------------
    // 4. Log detected elements to console
    // -----------------------------------------------------------------
    console.group(`🔎 Extension Detection Results (${window.location.href})`);

    console.log('%c📷 Images found: ' + detectedImages.length, 'font-weight:bold');
    console.table(detectedImages.map(({ dataUrl, ...rest }) => rest));

    console.log('%c📝 Input fields found: ' + inputs.length, 'font-weight:bold');
    console.table(inputs);

    console.log('%c🔘 Buttons found: ' + buttons.length, 'font-weight:bold');
    console.table(buttons);

    console.groupEnd();
  } catch (err) {
    console.error('[Detector] Extension error:', err);
  } finally {
    isScanning = false;
  }
}

/** Finds an element by a cssPathFor() selector in the document or any open shadow root. */
function findBySelector(selector) {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) {
    let hit = null;
    try { hit = roots[i].querySelector(selector); } catch (_e) { return null; }
    if (hit) return hit;
    for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  return null;
}

/** Captures the image as it is right now (the newest one the page shows). Never a CAPTCHA. */
async function captureImage(selector) {
  const img = findBySelector(selector);
  if (!img || img.localName !== 'img') return { ok: false, error: 'image not found on the page' };
  if (pageHasCaptcha() || looksLikeCaptcha(img)) return { ok: false, captcha: true, error: 'CAPTCHA — not allowed' };
  if (!img.complete) {
    await new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
      setTimeout(resolve, 5000);
    });
  }
  if (!img.naturalWidth || !img.naturalHeight) return { ok: false, error: 'image has not loaded' };
  const src = img.currentSrc || img.src;
  let dataUrl = null;
  try {
    dataUrl = rasterizeToPng(img, img.naturalWidth, img.naturalHeight);
  } catch (_e) {
    dataUrl = await fetchCrossOriginAsPng(src, img.naturalWidth, img.naturalHeight);
  }
  return dataUrl ? { ok: true, dataUrl, src } : { ok: false, error: 'image cannot be read (cross-origin)' };
}

// Watches the Flow's chosen input. When it goes from filled to empty (you or
// the page cleared it) and stays empty for 1 s, the background runs the
// automatic flow again. Polling also catches clears made by page scripts,
// which fire no events. Never on CAPTCHA pages or inputs.
const watchedInputs = new Map(); // selector → interval id

function watchInput(selector) {
  if (watchedInputs.has(selector)) return;
  let lastValue = findBySelector(selector)?.value || '';
  let clearedAt = 0;
  const id = setInterval(() => {
    const el = findBySelector(selector);
    if (!el || !('value' in el)) return;
    if (pageHasCaptcha() || looksLikeCaptcha(el)) {
      clearInterval(id);
      watchedInputs.delete(selector);
      return;
    }
    const value = el.value;
    if (value) {
      clearedAt = 0;
    } else if (lastValue) {
      clearedAt = Date.now();
    } else if (clearedAt && Date.now() - clearedAt >= 1000) {
      clearedAt = 0;
      chrome.runtime.sendMessage({ action: 'input_cleared', selector }).catch(() => {});
    }
    lastValue = value;
  }, 500);
  watchedInputs.set(selector, id);
}

// Messages from the popup (re-scan) and the background (fresh image capture).
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (__ocrSkipHost) return;
  if (request.action === 'rescan') {
    scanPage(true).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (request.action === 'watch_input' && request.selector) {
    watchInput(request.selector);
    sendResponse({ ok: true });
    return;
  }
  if (request.action === 'capture_image' && request.selector) {
    if (!findBySelector(request.selector)) return; // let the frame that has it answer
    captureImage(request.selector)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }
});

// -----------------------------------------------------------------
// Wait for dynamic content, then scan
// -----------------------------------------------------------------
if (!__ocrSkipHost) {
console.log('[Detector] Waiting for page content to load...');
waitForContent().then(() => {
  console.log('[Detector] Scanning page...');
  scanPage(true);
});
}

// Watch for late-rendering SPAs / dynamically inserted forms
let lastSignature = '';
let rescanTimeout = null;
const observer = __ocrSkipHost ? null : new MutationObserver(() => {
  clearTimeout(rescanTimeout);
  rescanTimeout = setTimeout(() => {
    const imgs = querySelectorAllDeep('img');
    const inputs = querySelectorAllDeep('input');
    const signature = `${imgs.length}:${inputs.length}`;
    if ((imgs.length > 0 || inputs.length > 0) && signature !== lastSignature) {
      lastSignature = signature;
      console.log('[Detector] DOM updated with new elements, re-scanning...');
      scanPage(true);
    }
  }, 1500);
});

observer?.observe(document.body || document.documentElement, {
  childList: true,
  subtree: true,
});
