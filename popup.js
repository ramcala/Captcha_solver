// popup.js — Handles tab scanning, OCR through the Gemini / Qwen tabs,
// results display, and changelog toggle.
// ---------------------------------------------------------------------------

const statusEl = document.getElementById('status');
const emptyState = document.getElementById('empty-state');
const imagesSection = document.getElementById('images-section');
const imgCountEl = document.getElementById('img-count');
const imagesResults = document.getElementById('images-results');
const inputsSection = document.getElementById('inputs-section');
const inputCountEl = document.getElementById('input-count');
const inputsResults = document.getElementById('inputs-results');
const changelogPanel = document.getElementById('changelog-panel');
const changelogContent = document.getElementById('changelog-content');
const changelogBtn = document.getElementById('changelogBtn');
const resultsPanel = document.getElementById('results-panel');
const doubleCheckBox = document.getElementById('doubleCheckBox');
const flowImage = document.getElementById('flowImage');
const flowEngine = document.getElementById('flowEngine');
const flowInput = document.getElementById('flowInput');
const flowButton = document.getElementById('flowButton');
const flowRunBtn = document.getElementById('flowRunBtn');
const flowAuto = document.getElementById('flowAuto');

// Chat sites the extension can drive. `key` is also the result field on each
// image (item.gemini / item.qwen).
const CHAT_PROVIDERS = [
  { key: 'gemini', label: 'Gemini', icon: '✨', origins: ['https://gemini.google.com/*'] },
  { key: 'qwen', label: 'Qwen', icon: '🟠', origins: ['https://chat.qwen.ai/*'] },
];
const chatAllButtons = {
  gemini: document.getElementById('geminiAllBtn'),
  qwen: document.getElementById('qwenAllBtn'),
};

function setChatButtonsDisabled(disabled) {
  for (const btn of Object.values(chatAllButtons)) btn.disabled = disabled;
}

// Remember the "Read twice & compare" choice between popup openings.
chrome.storage.local.get(['ocrDoubleCheck'], (stored) => {
  doubleCheckBox.checked = Boolean(stored.ocrDoubleCheck);
});
doubleCheckBox.addEventListener('change', () => {
  chrome.storage.local.set({ ocrDoubleCheck: doubleCheckBox.checked });
});

let currentOcrResults = [];

// ---- Safe Markdown -> DOM renderer for CHANGELOG.md ----
function appendInlineMarkdown(parent, text) {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIdx = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parent.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
    }
    const token = match[0];
    if (token.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function renderChangelogMarkdown(container, markdown) {
  container.innerHTML = '';
  const lines = markdown.split(/\r?\n/);
  let rootUl = null;
  let nestedUl = null;
  let lastTopLi = null;

  const flushLists = () => {
    rootUl = null;
    nestedUl = null;
    lastTopLi = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushLists();
      continue;
    }

    if (trimmed.startsWith('# ')) {
      flushLists();
      const h2 = document.createElement('h2');
      appendInlineMarkdown(h2, trimmed.slice(2));
      container.appendChild(h2);
      continue;
    }

    if (trimmed.startsWith('## ')) {
      flushLists();
      const headingText = trimmed.slice(3);
      const h3 = document.createElement('h3');
      const parts = headingText.split(/\s+[–-]\s+/);
      if (parts.length >= 2) {
        const ver = document.createElement('span');
        ver.textContent = `v${parts[0]}`;
        h3.appendChild(ver);
        const dateSpan = document.createElement('span');
        dateSpan.className = 'cl-date';
        dateSpan.textContent = parts.slice(1).join(' – ');
        h3.appendChild(dateSpan);
      } else {
        appendInlineMarkdown(h3, headingText);
      }
      container.appendChild(h3);
      continue;
    }

    const nestedMatch = rawLine.match(/^\s{2,}-\s+(.*)$/);
    if (nestedMatch && lastTopLi) {
      if (!nestedUl) {
        nestedUl = document.createElement('ul');
        lastTopLi.appendChild(nestedUl);
      }
      const li = document.createElement('li');
      appendInlineMarkdown(li, nestedMatch[1]);
      nestedUl.appendChild(li);
      continue;
    }

    if (trimmed.startsWith('- ')) {
      nestedUl = null;
      if (!rootUl) {
        rootUl = document.createElement('ul');
        container.appendChild(rootUl);
      }
      const li = document.createElement('li');
      appendInlineMarkdown(li, trimmed.slice(2));
      rootUl.appendChild(li);
      lastTopLi = li;
      continue;
    }

    flushLists();
    const p = document.createElement('p');
    appendInlineMarkdown(p, trimmed);
    container.appendChild(p);
  }
}

// ---- Changelog toggle ----
let changelogLoaded = false;
changelogBtn.addEventListener('click', () => {
  const isVisible = changelogPanel.classList.toggle('visible');
  resultsPanel.style.display = isVisible ? 'none' : '';
  changelogBtn.textContent = isVisible ? '← Results' : '📋 Changelog';
  if (isVisible && !changelogLoaded) {
    fetch(chrome.runtime.getURL('CHANGELOG.md'))
      .then((r) => r.text())
      .then((text) => {
        renderChangelogMarkdown(changelogContent, text);
        changelogLoaded = true;
      })
      .catch((err) => {
        changelogContent.textContent = 'Failed to load changelog: ' + err;
      });
  }
});

// ---- Render helpers ----
function truncateSrc(src, maxLen = 60) {
  if (!src) return '(unknown)';
  if (src.startsWith('data:')) {
    return src.substring(0, 30) + '…' + src.substring(src.length - 10);
  }
  if (src.length > maxLen) {
    return '…' + src.substring(src.length - maxLen);
  }
  return src;
}

function appendEngineRow(container, labelText, valueText, { labelClass = '', isError = false } = {}) {
  const row = document.createElement('div');
  row.className = 'result-text';

  const label = document.createElement('span');
  label.className = labelClass ? `label ${labelClass}` : 'label';
  label.textContent = labelText + ' ';
  row.appendChild(label);

  const val = document.createElement('span');
  if (isError) {
    val.className = 'value error-text';
  } else if (!valueText || valueText === '[no text]') {
    val.className = 'value no-text';
  } else {
    val.className = 'value';
  }
  val.textContent = valueText || '[no text]';
  row.appendChild(val);

  container.appendChild(row);
  return row;
}

const AGREEMENT_TEXT = {
  match: '✓ 2 reads match',
  majority: '⚠ 2 of 3 reads match',
  differ: '✗ reads differ',
};

// A chat-site result, plus (with "Read twice & compare") whether the reads
// agreed and, when they didn't, every read so the user can judge.
function appendChatResult(container, provider, entry) {
  const row = appendEngineRow(container, `${provider.key}:`, entry.text, {
    labelClass: `${provider.key}-label`,
    isError: Boolean(entry.error),
  });
  if (!entry.agreement) return;

  const tag = document.createElement('span');
  tag.className = `agree ${entry.agreement}`;
  tag.textContent = AGREEMENT_TEXT[entry.agreement] || entry.agreement;
  row.appendChild(tag);

  if (entry.agreement !== 'match' && Array.isArray(entry.reads)) {
    entry.reads.forEach((readText, i) => {
      const line = document.createElement('div');
      line.className = 'reads';
      line.appendChild(document.createTextNode(`read ${i + 1}: `));
      const val = document.createElement('span');
      val.className = 'value';
      val.textContent = readText;
      line.appendChild(val);
      container.appendChild(line);
    });
  }
}

// Chrome lets users withhold host access ("Site access: On click / specific
// sites"). Without access to the chat site the content script never loads there
// and the background cannot connect, so ask for it from the button click
// (a user gesture). If access is already granted this resolves with no prompt.
async function triggerChatOcr(provider, indices) {
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins: provider.origins });
  } catch (err) {
    granted = await chrome.permissions.contains({ origins: provider.origins }).catch(() => false);
  }
  if (!granted) {
    statusEl.textContent = `❌ The extension has no access to ${provider.label}. In chrome://extensions → Details → Site access, choose "On all sites", then try again.`;
    return;
  }
  chrome.runtime.sendMessage({
    action: 'run_chat_ocr',
    provider: provider.key,
    indices,
    doubleCheck: doubleCheckBox.checked,
  });
}

function makeEngineButton(label, pendingLabel, entry, onClick, extraClass = '') {
  const btn = document.createElement('button');
  btn.className = extraClass ? `engine-btn ${extraClass}` : 'engine-btn';
  btn.disabled = Boolean(entry && entry.pending);
  btn.textContent = entry && entry.pending ? pendingLabel : label;
  btn.addEventListener('click', onClick);
  return btn;
}

function renderImageResults(ocrResults) {
  currentOcrResults = ocrResults || [];
  imagesResults.innerHTML = '';

  const hasReadableImages = currentOcrResults.some((item) => Boolean(item.dataUrl));
  setChatButtonsDisabled(!hasReadableImages);

  if (currentOcrResults.length === 0) {
    imagesSection.style.display = 'none';
    return;
  }
  imagesSection.style.display = '';
  imgCountEl.textContent = currentOcrResults.length;

  currentOcrResults.forEach((item, index) => {
    const card = document.createElement('div');
    card.className = 'result-card';

    // Thumbnail
    const img = document.createElement('img');
    img.src = item.dataUrl || item.src || '';
    img.alt = 'detected image';
    img.onerror = () => {
      img.style.display = 'none';
    };
    card.appendChild(img);

    // Info
    const info = document.createElement('div');
    info.className = 'result-info';

    const srcDiv = document.createElement('div');
    srcDiv.className = 'result-src';
    srcDiv.textContent = truncateSrc(item.src);
    info.appendChild(srcDiv);

    for (const provider of CHAT_PROVIDERS) {
      if (item[provider.key]) appendChatResult(info, provider, item[provider.key]);
    }

    if (!item.dataUrl && item.text) {
      appendEngineRow(info, 'status:', item.text);
    }

    // Per-image engine buttons
    if (item.dataUrl) {
      const actions = document.createElement('div');
      actions.className = 'card-actions';

      for (const provider of CHAT_PROVIDERS) {
        const entry = item[provider.key];
        actions.appendChild(
          makeEngineButton(
            entry ? `↻ ${provider.label}` : `${provider.icon} ${provider.label}`,
            `⏳ ${provider.label}…`,
            entry,
            () => triggerChatOcr(provider, [index]),
            `${provider.key}-btn`
          )
        );
      }

      info.appendChild(actions);
    }

    card.appendChild(info);
    imagesResults.appendChild(card);
  });
}

function renderInputResults(inputs) {
  inputsResults.innerHTML = '';
  if (!inputs || inputs.length === 0) {
    inputsSection.style.display = 'none';
    return;
  }
  inputsSection.style.display = '';
  inputCountEl.textContent = inputs.length;

  for (const inp of inputs) {
    const card = document.createElement('div');
    card.className = 'input-card';

    const field = document.createElement('span');
    field.className = 'field';

    const entries = [];
    if (inp.id) entries.push(['id:', inp.id]);
    if (inp.name) entries.push(['name:', inp.name]);
    entries.push(['type:', inp.type || 'text']);
    if (inp.placeholder) entries.push(['placeholder:', `"${inp.placeholder}"`]);

    entries.forEach(([k, v], i) => {
      if (i > 0) field.appendChild(document.createTextNode('  |  '));
      const b = document.createElement('b');
      b.textContent = k + ' ';
      field.appendChild(b);
      field.appendChild(document.createTextNode(v));
    });

    card.appendChild(field);
    inputsResults.appendChild(card);
  }
}

// ---- Flow: image → OCR → input → click ----
// Choices are saved per page (host + path) by element selector, so the same
// image and input are picked again on the next visit.
let flowPageKey = '';
let flowSaved = {};
let currentInputs = [];
let currentButtons = [];

function pageKeyOf(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch (_e) {
    return url || '';
  }
}

function inputLabel(inp) {
  const bits = [];
  if (inp.id) bits.push(`#${inp.id}`);
  if (inp.name) bits.push(`name=${inp.name}`);
  bits.push(inp.type || 'text');
  if (inp.placeholder) bits.push(`"${inp.placeholder}"`);
  return bits.join('  ');
}

function buttonLabel(btn) {
  const bits = [];
  if (btn.id) bits.push(`#${btn.id}`);
  if (btn.name) bits.push(`name=${btn.name}`);
  bits.push(btn.type || 'button');
  if (btn.text) bits.push(`"${btn.text.slice(0, 30)}"`);
  return bits.join('  ');
}

function fillSelect(select, items, labelOf, savedSelector) {
  const prev = select.value !== '' ? select.options[select.selectedIndex]?.dataset.selector : null;
  const want = prev || savedSelector;
  select.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = items.length ? '— choose —' : '— none found, scan the tab —';
  select.appendChild(none);
  items.forEach((item, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.dataset.selector = item.selector || '';
    opt.textContent = `${i + 1}. ${labelOf(item)}${item.captcha ? '  (CAPTCHA — not allowed)' : ''}`;
    opt.disabled = Boolean(item.captcha);
    if (want && item.selector === want && !item.captcha) opt.selected = true;
    select.appendChild(opt);
  });
}

// Thumbnail picker for the Flow image: shows the images themselves instead of
// their selectors. It drives the hidden #flowImage select, which keeps the value.
const flowImageGrid = document.getElementById('flowImageGrid');
const flowImageHint = document.getElementById('flowImageHint');

function renderImageGrid() {
  flowImageGrid.innerHTML = '';
  currentOcrResults.forEach((img, i) => {
    const cell = document.createElement('div');
    cell.className = 'thumb';
    cell.dataset.index = String(i);
    const why = img.captcha ? 'CAPTCHA — not allowed' : !img.dataUrl ? 'cannot be read' : '';
    cell.title = `${i + 1}. ${img.selector || img.src}${why ? `\n(${why})` : ''}`;
    if (img.captcha || !img.dataUrl) cell.classList.add('disabled');
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(i + 1);
    if (img.captcha) {
      const t = document.createElement('div');
      t.className = 'nopic';
      t.textContent = '🚫 CAPTCHA';
      cell.appendChild(t);
    } else if (img.dataUrl) {
      const pic = document.createElement('img');
      pic.src = img.dataUrl;
      pic.alt = '';
      cell.appendChild(pic);
    } else {
      const t = document.createElement('div');
      t.className = 'nopic';
      t.textContent = 'cannot read';
      cell.appendChild(t);
    }
    cell.appendChild(num);
    cell.addEventListener('click', () => {
      if (cell.classList.contains('disabled')) return;
      flowImage.value = String(i);
      flowImage.dispatchEvent(new Event('change'));
    });
    flowImageGrid.appendChild(cell);
  });
  if (!currentOcrResults.length) flowImageHint.textContent = 'No images found — scan the tab.';
}

function updateFlowControls() {
  const chosen = flowImage.value;
  for (const cell of flowImageGrid.children) cell.classList.toggle('selected', cell.dataset.index === chosen);
  if (currentOcrResults.length) {
    flowImageHint.textContent = chosen === '' ? 'Click an image below.' : `Image ${Number(chosen) + 1} selected.`;
  }
  // Button is optional, so only require image and input
  flowRunBtn.disabled = flowImage.value === '' || flowInput.value === '';
  flowAuto.disabled = flowRunBtn.disabled;
  if (flowAuto.disabled) flowAuto.checked = false;
}

function renderFlow(data) {
  flowPageKey = pageKeyOf(data?.url);
  currentInputs = data?.inputs || [];
  currentButtons = data?.buttons || [];
  chrome.storage.local.get(['ocrFlows'], (stored) => {
    flowSaved = (stored.ocrFlows || {})[flowPageKey] || {};
    fillSelect(flowImage, currentOcrResults, (img) => (img.selector ? `<img> ${img.selector}` : truncateSrc(img.src, 40)), flowSaved.image);
    fillSelect(flowInput, currentInputs, inputLabel, flowSaved.input);
    fillSelect(flowButton, currentButtons, buttonLabel, flowSaved.button);
    renderImageGrid();
    if (flowSaved.engine && !flowEngine.dataset.touched) flowEngine.value = flowSaved.engine;
    flowAuto.checked = Boolean(flowSaved.auto);
    updateFlowControls();
  });
}

function saveFlowChoice() {
  if (!flowPageKey) return;
  const choice = {
    image: flowImage.options[flowImage.selectedIndex]?.dataset.selector || null,
    input: flowInput.options[flowInput.selectedIndex]?.dataset.selector || null,
    button: flowButton.options[flowButton.selectedIndex]?.dataset.selector || null,
    engine: flowEngine.value,
    auto: flowAuto.checked && !flowAuto.disabled,
  };
  flowSaved = choice;
  chrome.storage.local.get(['ocrFlows'], (stored) => {
    const flows = stored.ocrFlows || {};
    flows[flowPageKey] = choice;
    chrome.storage.local.set({ ocrFlows: flows });
  });
}

flowImage.addEventListener('change', () => { updateFlowControls(); saveFlowChoice(); });
flowInput.addEventListener('change', () => { updateFlowControls(); saveFlowChoice(); });
flowButton.addEventListener('change', () => { updateFlowControls(); saveFlowChoice(); });
flowAuto.addEventListener('change', async () => {
  if (flowAuto.checked) {
    // The automatic run can't ask for access later, so ask now.
    const provider = CHAT_PROVIDERS.find((p) => p.key === flowEngine.value);
    const granted = provider
      ? await chrome.permissions.request({ origins: provider.origins }).catch(() =>
          chrome.permissions.contains({ origins: provider.origins }).catch(() => false))
      : false;
    if (!granted) {
      flowAuto.checked = false;
      statusEl.textContent = `❌ The extension has no access to ${provider?.label || 'the OCR site'}; the automatic run was not turned on.`;
      return;
    }
    statusEl.textContent = '✅ Automatic flow on: it runs when this page loads and the input is empty.';
  } else {
    statusEl.textContent = 'Automatic flow off for this page.';
  }
  saveFlowChoice();
});
flowEngine.addEventListener('change', () => { flowEngine.dataset.touched = '1'; saveFlowChoice(); });

flowRunBtn.addEventListener('click', async () => {
  const provider = CHAT_PROVIDERS.find((p) => p.key === flowEngine.value);
  if (!provider || flowImage.value === '' || flowInput.value === '') return;
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins: provider.origins });
  } catch (_err) {
    granted = await chrome.permissions.contains({ origins: provider.origins }).catch(() => false);
  }
  if (!granted) {
    statusEl.textContent = `❌ The extension has no access to ${provider.label}. In chrome://extensions → Details → Site access, choose "On all sites", then try again.`;
    return;
  }
  statusEl.textContent = `▶ Flow started with ${provider.label}…`;
  chrome.runtime.sendMessage({
    action: 'run_flow',
    provider: provider.key,
    imageIndex: Number(flowImage.value),
    inputIndex: Number(flowInput.value),
    imageSelector: flowImage.options[flowImage.selectedIndex]?.dataset.selector || null,
    inputSelector: flowInput.options[flowInput.selectedIndex]?.dataset.selector || null,
    buttonIndex: flowButton.value !== '' ? Number(flowButton.value) : undefined,
    buttonSelector: flowButton.options[flowButton.selectedIndex]?.dataset.selector || null,
    doubleCheck: doubleCheckBox.checked,
  });
});

function displayResults(data) {
  if (!data) {
    emptyState.style.display = '';
    imagesSection.style.display = 'none';
    inputsSection.style.display = 'none';
    imagesResults.innerHTML = '';
    inputsResults.innerHTML = '';
    setChatButtonsDisabled(true);
    currentOcrResults = [];
    renderFlow(null);
    return;
  }
  emptyState.style.display = 'none';
  renderImageResults(data.ocrResults || []);
  renderInputResults(data.inputs || []);
  renderFlow(data);
  if (data.engineStatus) {
    statusEl.textContent = data.engineStatus;
  }
}

function getReadableIndices() {
  return currentOcrResults
    .map((item, idx) => (item.dataUrl ? idx : -1))
    .filter((idx) => idx !== -1);
}

renderFlow(null);

// Track the tab ID we're currently showing results for
let currentTabId = null;
let currentTabUrl = '';

// ---- Load saved results on popup open ----
async function loadResultsForActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  currentTabId = tab.id;
  currentTabUrl = tab.url || '';

  const stored = await chrome.storage.local.get(['ocrScanResults']);
  const scan = stored.ocrScanResults;

  // Only show results if they belong to the current tab
  if (scan && scan.tabId === tab.id && scan.url === tab.url) {
    displayResults(scan);
    if (!scan.engineStatus) {
      statusEl.textContent = `Detected ${(scan.ocrResults || []).length} image(s). Choose an engine to run OCR.`;
    }
  } else {
    // Different tab or no results - show empty state
    displayResults(null);
    statusEl.textContent = 'Click "Scan Tab" to detect images & inputs on this page.';
  }
}

loadResultsForActiveTab();

// ---- Listen for tab activation changes (side panel stays open) ----
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  // Tab switched - reload results for the new active tab
  await loadResultsForActiveTab();
});

// Also handle tab updates (URL changes within same tab)
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (tabId === currentTabId && changeInfo.url && changeInfo.url !== currentTabUrl) {
    // URL changed in the current tab - clear results since they're stale
    currentTabUrl = changeInfo.url;
    displayResults(null);
    statusEl.textContent = 'Page navigated. Click "Scan Tab" to detect images & inputs.';
  }
});

// ---- Listen for live updates while popup is open ----
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.ocrScanResults) {
    const next = changes.ocrScanResults.newValue;
    // Only update UI if the new results are for our current tab
    if (next && next.tabId === currentTabId && next.url === currentTabUrl) {
      displayResults(next);
      if (!next?.engineStatus) {
        statusEl.textContent = `Detected ${(next?.ocrResults || []).length} image(s). Choose an engine to run OCR.`;
      }
    }
  }
});

// ---- Scan button ----
document.getElementById('scanBtn').addEventListener('click', async () => {
  statusEl.textContent = '⏳ Scanning tab for images & inputs…';
  emptyState.style.display = 'none';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      statusEl.textContent = '❌ No active tab found.';
      return;
    }

    try {
      await chrome.tabs.sendMessage(tab.id, { action: 'rescan' });
    } catch (_err) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ['content.js'],
      });
    }
  } catch (err) {
    statusEl.textContent = '❌ Error: ' + err.message;
  }
});

// ---- Batch engine buttons ----
for (const provider of CHAT_PROVIDERS) {
  chatAllButtons[provider.key].addEventListener('click', () => {
    const indices = getReadableIndices();
    if (indices.length === 0) return;
    statusEl.textContent = `⏳ Sending ${indices.length} image(s) to the ${provider.label} tab…`;
    triggerChatOcr(provider, indices);
  });
}
