/* PlugOut — interface behaviour
   Classic Mac window handling, menus, drag and drop, and the convert flow. */
(function () {
  'use strict';

  const F = window.PlugOutFormats;
  const I = window.PlugOutInspect;
  const Z = window.PlugOutZip;
  const G = window.PlugOutGenerate;

  const $ = function (id) { return document.getElementById(id); };
  const layer = $('windowLayer');
  const shade = $('shade');

  const state = {
    report: null,
    sourceId: 'auto',
    targetId: F.DEFAULT_TARGET,
    busy: false,
    kit: null,
    zip: null,
    analysis: null,
    kitTarget: null,
    entries: null
  };

  let dialogCount = 0;
  let zTop = 140;
  let openMenuEl = null;
  let openMenuAnchor = null;
  let mouseMoved = false;
  let diskSeq = 0;
  let iconSeq = 0;
  let savePluginBusy = false;
  const COMPILED_TARGETS = ['clap', 'lv2', 'ladspa', 'source', 'vst3'];

  /* ------------------------------------------------------------- helpers */

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function capturePointer(node, pointerId) {
    try { node.setPointerCapture(pointerId); } catch (err) { /* synthetic or inactive pointer */ }
  }

  function stamp() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (n) { return String(n).padStart(2, '0'); }).join(':');
  }

  function log(text, cls) {
    const box = $('log');
    const line = el('div', 'line' + (cls ? ' ' + cls : ''));
    const time = el('span', 't', stamp() + ' ');
    line.appendChild(time);
    const body = document.createElement('span');
    body.textContent = text;
    line.appendChild(body);
    box.appendChild(line);
    while (box.childElementCount > 400) box.removeChild(box.firstElementChild);
    box.scrollTop = box.scrollHeight;
  }

  function clearLog() {
    $('log').replaceChildren();
  }

  function setStatus(text) {
    $('statusText').textContent = text;
  }

  function setProgress(pct, caption) {
    const bar = $('progressBar');
    bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('progress').setAttribute('aria-valuenow', String(Math.round(pct)));
    if (caption) $('progressCaption').textContent = caption;
  }

  function svgIcon(id, cls) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    if (cls) svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + id);
    svg.appendChild(use);
    return svg;
  }

  function shortSize(n) {
    return I.bytesLabel(n);
  }

  function spaceLabel(n) {
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1099511627776) return (n / 1099511627776).toFixed(1) + ' TB';
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }

  function updateDiskInfo() {
    const sizeEl = $('diskSize');
    const freeEl = $('diskFree');
    if (!sizeEl || !freeEl) return;

    let size = null;
    let where = 'file';
    if (state.kit && state.zip) { size = state.zip.length; where = 'kit'; }
    else if (state.report) { size = state.report.size; where = 'file'; }
    sizeEl.textContent = size != null ? spaceLabel(size) + ' in ' + where : 'No file';

    const seq = ++diskSeq;
    freeEl.textContent = '— available (browser storage)';
    freeEl.title = 'Free space reported by the browser for this site.';

    function browserEstimate() {
      if (seq !== diskSeq) return;
      if (!navigator.storage || !navigator.storage.estimate) return;
      navigator.storage.estimate().then(function (est) {
        if (seq !== diskSeq) return;
        const quota = Number(est.quota) || 0;
        const usage = Number(est.usage) || 0;
        if (!quota) return;
        freeEl.textContent = spaceLabel(Math.max(0, quota - usage)) + ' available (browser storage)';
        freeEl.title = 'Free space the browser reports for this site. A browser cannot read the free space of the selected file\'s disk.';
      }).catch(function () {
        if (seq === diskSeq) freeEl.textContent = '— available (browser storage)';
      });
    }

    if (window.PlugOutHost && window.PlugOutHost.disk) {
      window.PlugOutHost.disk().then(function (info) {
        if (seq !== diskSeq) return;
        if (info && info.ok && Number(info.free) > 0) {
          freeEl.textContent = spaceLabel(Number(info.free)) + ' available (PlugOut disk)';
          freeEl.title = 'Free space on the disk that holds the PlugOut folder. A browser cannot read the free space of the selected file\'s disk.';
        } else {
          browserEstimate();
        }
      }).catch(browserEstimate);
    } else {
      browserEstimate();
    }
  }

  /* -------------------------------------------------------------- menus */

  function closeMenu() {
    if (openMenuEl) {
      openMenuEl.remove();
      openMenuEl = null;
    }
    if (openMenuAnchor) {
      openMenuAnchor.classList.remove('open');
      openMenuAnchor.setAttribute('aria-expanded', 'false');
      openMenuAnchor = null;
    }
  }

  function buildMenu(items) {
    const menu = el('div', 'menu-popup');
    menu.setAttribute('role', 'menu');
    for (const item of items) {
      if (item === 'sep') {
        menu.appendChild(el('div', 'menu-sep'));
        continue;
      }
      const row = el('div', 'menu-item' + (item.disabled ? ' disabled' : ''));
      row.setAttribute('tabindex', '-1');
      if (item.checked != null) {
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', item.checked ? 'true' : 'false');
      } else {
        row.setAttribute('role', 'menuitem');
      }
      row.appendChild(el('span', 'm-check', item.checked ? '✓' : ''));
      row.appendChild(document.createTextNode(item.label));
      if (item.hint) row.appendChild(el('span', 'm-extra', item.hint));
      if (item.run && !item.disabled) {
        row.addEventListener('click', function (event) {
          event.stopPropagation();
          closeMenu();
          item.run();
        });
      }
      menu.appendChild(row);
    }
    return menu;
  }

  function placeMenu(menu, x, y, minWidth) {
    if (minWidth) menu.style.minWidth = minWidth + 'px';
    menu.style.visibility = 'hidden';
    document.body.appendChild(menu);
    const box = menu.getBoundingClientRect();
    const left = Math.max(4, Math.min(window.innerWidth - box.width - 4, x));
    let top = y;
    if (top + box.height > window.innerHeight - 4) top = Math.max(4, y - box.height - 28);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    menu.style.visibility = '';
    return menu;
  }

  function onDocumentMouseDown(event) {
    if (openMenuEl && !openMenuEl.contains(event.target) &&
        !(openMenuAnchor && openMenuAnchor.contains(event.target))) closeMenu();
  }

  function onMenuKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
    }
  }

  function unhookMenuListeners() {
    document.removeEventListener('mousedown', onDocumentMouseDown, true);
    document.removeEventListener('keydown', onMenuKeyDown, true);
  }

  /* Patch closeMenu so document listeners always come off. */
  const baseCloseMenu = closeMenu;
  closeMenu = function () {
    baseCloseMenu();
    unhookMenuListeners();
  };

  /* ------------------------------------------------------------ popups */

  function openChoice(anchor, options, currentId, onPick) {
    closeMenu();
    const items = options.map(function (option) {
      if (option.sep) return 'sep';
      return {
        label: option.label,
        hint: option.hint,
        checked: option.id === currentId,
        run: function () { onPick(option.id); }
      };
    });
    const rect = anchor.getBoundingClientRect();
    const menu = buildMenu(items);
    menu.setAttribute('role', 'listbox');
    menu.style.minWidth = Math.max(rect.width, 220) + 'px';
    placeMenu(menu, rect.left, rect.bottom + 2);
    openMenuEl = menu;
    openMenuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    anchor.classList.add('open');
    setTimeout(function () {
      if (!openMenuEl || openMenuEl !== menu) return;
      document.addEventListener('mousedown', onDocumentMouseDown, true);
      document.addEventListener('keydown', onMenuKeyDown, true);
      const checked = menu.querySelector('.menu-item[aria-selected="true"], .menu-item[aria-checked="true"]');
      if (checked) checked.scrollIntoView({ block: 'nearest' });
    }, 0);
  }

  function openFilePicker(kind) {
    if ($('mainWindow').classList.contains('minimized')) restoreMain();
    const input = kind === 'folder' ? $('folderInput') : $('fileInput');
    input.click();
  }

  function topMenuItems(name) {
    const hasReport = !!state.report;
    const hasAnalysis = !!(state.report || state.analysis);
    const hasKit = !!(state.kit && state.zip);
    const canCompile = hasKit && COMPILED_TARGETS.indexOf(state.kitTarget) !== -1;
    const minimized = $('mainWindow').classList.contains('minimized');

    if (name === 'apple') {
      return [
        { label: 'About PlugOut…', run: showAbout },
        'sep',
        { label: 'Documentation…', run: showHelp },
        { label: 'Format Reference…', run: showReference },
        { label: 'Desktop Shortcut…', run: makeDesktopShortcut }
      ];
    }
    if (name === 'file') {
      const dialogOpen = !!layer.querySelector('.dialog-window');
      return [
        { label: 'Open File…', hint: '⌘O', run: function () { openFilePicker('file'); } },
        { label: 'Open Folder…', run: function () { openFilePicker('folder'); } },
        'sep',
        { label: 'Save Kit…', hint: '⌘S', disabled: !hasKit, run: saveKit },
        { label: 'Save Plug-in…', disabled: !canCompile, run: savePlugin },
        { label: 'Analysis…', hint: '⌘I', disabled: !hasAnalysis, run: showAnalysis },
        'sep',
        { label: 'Close Window', hint: '⌘W', disabled: minimized && !dialogOpen, run: closeFrontWindow },
        { label: 'Quit PlugOut', hint: '⌘Q', run: quitApp }
      ];
    }
    if (name === 'edit') {
      return [
        { label: 'Copy Summary', disabled: !hasReport, run: copySummary },
        'sep',
        { label: 'Clear Log', run: function () { clearLog(); setStatus('Log cleared.'); } }
      ];
    }
    if (name === 'view') {
      return [
        { label: 'Analysis…', disabled: !hasAnalysis, run: showAnalysis },
        { label: 'Documentation…', run: showHelp },
        { label: 'Format Reference…', run: showReference },
        'sep',
        { label: 'Zoom Window', disabled: minimized, run: toggleZoom }
      ];
    }
    if (name === 'special') {
      return [
        { label: 'Convert', hint: '⌘R', disabled: state.busy || !hasReport, run: doConvert },
        { label: 'Decompile', hint: '⌘D', disabled: state.busy, run: decompile },
        { label: 'Test in DAW…', hint: '⌘T', disabled: state.busy, run: openTestDaw },
        'sep',
        { label: 'Reset', disabled: state.busy, run: resetAll },
        { label: 'Desktop Shortcut…', run: makeDesktopShortcut }
      ];
    }
    return [];
  }

  function openTopMenu(anchor) {
    closeMenu();
    const items = topMenuItems(anchor.dataset.menu);
    if (!items.length) return;
    const menu = buildMenu(items);
    const rect = anchor.getBoundingClientRect();
    placeMenu(menu, rect.left, rect.bottom + 1, anchor.dataset.menu === 'apple' ? 205 : 238);
    openMenuEl = menu;
    openMenuAnchor = anchor;
    anchor.classList.add('open');
    anchor.setAttribute('aria-expanded', 'true');
    setTimeout(function () {
      if (!openMenuEl || openMenuEl !== menu) return;
      document.addEventListener('mousedown', onDocumentMouseDown, true);
      document.addEventListener('keydown', onMenuKeyDown, true);
    }, 0);
    menu.addEventListener('keydown', function (event) {
      const rows = Array.from(menu.querySelectorAll('.menu-item:not(.disabled)'));
      const index = rows.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = event.key === 'ArrowDown'
          ? (index + 1 + rows.length) % rows.length
          : (index - 1 + rows.length) % rows.length;
        if (rows[next]) rows[next].focus();
      } else if (event.key === 'Enter' || event.key === ' ') {
        if (index !== -1) {
          event.preventDefault();
          rows[index].click();
        }
      }
    });
  }

  function currentSourceLabel() {
    if (state.sourceId !== 'auto') {
      const f = F.byId[state.sourceId];
      return f ? f.name : 'Auto-detect';
    }
    if (state.report) return 'Auto-detect (' + (state.report.formatName || 'unknown') + ')';
    return 'Auto-detect';
  }

  function refreshFormatLabels() {
    $('sourceLabel').textContent = currentSourceLabel();
    const target = F.byId[state.targetId];
    $('targetLabel').textContent = target.name;
    $('targetNote').innerHTML = target.outputNote;
    $('convertBtn').textContent = state.targetId === 'source' ? 'Decompile' : 'Convert';
  }

  function setTarget(id) {
    if (!F.byId[id]) return;
    state.targetId = id;
    refreshFormatLabels();
    if (state.kit && state.kitTarget !== id) {
      clearKit();
      setStatus('Output changed. Convert again.');
      log('Output format changed to ' + F.byId[id].name + '. Convert again for a new kit.', 'dim');
    }
  }

  function setSource(id) {
    state.sourceId = id;
    refreshFormatLabels();
    if (state.report) log('Source format set to ' + (id === 'auto' ? 'auto-detect' : F.byId[id].name) + '.', 'dim');
  }

  /* -------------------------------------------------------------- windows */

  function makeWindow(opts) {
    const win = el('section', 'window dialog-window' + (opts.className ? ' ' + opts.className : ''));
    const bar = el('header', 'titlebar');
    const closeBtn = el('button', 'box close');
    closeBtn.type = 'button';
    closeBtn.title = 'Close';
    closeBtn.setAttribute('aria-label', 'Close');
    const title = el('span', 'title', opts.title || 'PlugOut');
    bar.append(closeBtn, title);

    const body = el('div', 'window-body');
    body.appendChild(opts.content);
    win.append(bar, body);

    const width = opts.width || 420;
    win.style.width = width + 'px';
    const left = Math.max(8, Math.round((window.innerWidth - width) / 2) + (dialogCount % 3) * 18);
    const top = Math.max(34, opts.top || 96 + (dialogCount % 4) * 22);
    win.style.left = left + 'px';
    win.style.top = top + 'px';
    win.style.zIndex = String(++zTop);
    dialogCount++;

    layer.appendChild(win);

    function close() {
      if (!win.isConnected) return;
      win.remove();
      if (typeof opts.onClose === 'function') opts.onClose();
    }

    closeBtn.addEventListener('click', close);
    if (opts.closable === false) { closeBtn.disabled = true; closeBtn.style.visibility = 'hidden'; }

    let dragging = null;
    bar.addEventListener('pointerdown', function (event) {
      if (event.target.closest('button')) return;
      dragging = { x: event.clientX, y: event.clientY, left: win.offsetLeft, top: win.offsetTop };
      capturePointer(bar, event.pointerId);
      event.preventDefault();
    });
    bar.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      const nx = dragging.left + (event.clientX - dragging.x);
      const ny = dragging.top + (event.clientY - dragging.y);
      win.style.left = Math.max(-win.offsetWidth + 90, Math.min(window.innerWidth - 70, nx)) + 'px';
      win.style.top = Math.max(26, Math.min(window.innerHeight - 40, ny)) + 'px';
    });
    bar.addEventListener('pointerup', function () { dragging = null; });
    bar.addEventListener('pointercancel', function () { dragging = null; });

    win.addEventListener('pointerdown', function () {
      if (win.style.zIndex !== String(zTop)) win.style.zIndex = String(++zTop);
    });

    return { el: win, body: body, close: close };
  }

  function showAlert(opts) {
    return new Promise(function (resolve) {
      shade.hidden = false;
      const content = el('div', 'dialog-content');
      const row = el('div', 'dialog-row');
      row.appendChild(svgIcon(opts.icon === 'warn' ? 'i-warn' : 'i-info', 'dialog-icon'));
      const text = el('div', 'dialog-text');
      const lines = String(opts.message || '').split('\n');
      for (const line of lines) text.appendChild(el('p', null, line));
      row.appendChild(text);
      content.appendChild(row);

      const buttons = el('div', 'dialog-buttons');
      const labels = opts.buttons || ['OK'];
      let win;
      labels.forEach(function (label, index) {
        const btn = el('button', 'btn' + (index === labels.length - 1 ? ' default' : ''), label);
        btn.type = 'button';
        btn.addEventListener('click', function () {
          win.close();
          shade.hidden = true;
          resolve(label);
        });
        if (index === labels.length - 1) btn.dataset.default = '1';
        buttons.appendChild(btn);
      });
      content.appendChild(buttons);

      win = makeWindow({ title: opts.title || 'PlugOut', width: opts.width || 380, content: content, closable: false, className: 'alert-window' });
      win.el.style.zIndex = String(++zTop);
      win.el.setAttribute('role', 'dialog');
      win.el.setAttribute('aria-modal', 'true');
      shade.style.zIndex = '100';
      const first = win.el.querySelector('.btn.default');
      if (first) first.focus();
      if (opts.focusButton) {
        const all = win.el.querySelectorAll('.btn');
        const match = Array.from(all).find(function (b) { return b.textContent === opts.focusButton; });
        if (match) match.focus();
      }
    });
  }

  /* -------------------------------------------------------------- report */

  function addSpec(dt, dd, good) {
    const row = el('div', 'spec-row');
    row.appendChild(el('dt', null, dt));
    const value = el('dd' + (good ? ' good' : ''), null, dd);
    row.appendChild(value);
    $('specs').appendChild(row);
    return value;
  }

  function setIconVisible(element, visible) {
    if (visible) element.removeAttribute('hidden');
    else element.setAttribute('hidden', '');
  }

  function setWellIcon(report) {
    const fallback = $('wellIconDefault');
    const folder = $('wellIconFolder');
    const img = $('wellIconImg');
    if (!fallback || !folder || !img) return;

    const seq = ++iconSeq;
    setIconVisible(img, false);
    img.removeAttribute('src');
    setIconVisible(folder, false);
    setIconVisible(fallback, true);
    if (!report) return;

    const entries = state.entries || [];
    const fileWithFolderPath = entries.some(function (entry) {
      return entry.path && entry.path.indexOf('/') !== -1;
    });
    if (report.inputKind === 'bundle' || (report.inputKind === 'file' && fileWithFolderPath)) {
      setIconVisible(fallback, false);
      setIconVisible(folder, true);
      return;
    }

    const mainPath = report.mainBinary || report.name || '';
    const ext = (mainPath.split('.').pop() || '').toLowerCase();
    const isPe = /PE32|portable executable/i.test(report.container || '');
    if (!isPe && ['dll', 'exe', 'ico', 'icl', 'scr', 'cpl'].indexOf(ext) === -1) return;
    if (!window.PlugOutHost || !window.PlugOutHost.icon || !window.PlugOutHost.encodeEntries) return;

    const base = mainPath.split('/').pop();
    const entry = entries.find(function (item) { return item.path === mainPath; }) ||
      entries.find(function (item) { return item.path.split('/').pop() === base; });
    if (!entry || !entry.data || entry.data.length > 16 * 1024 * 1024) return;

    const encoded = window.PlugOutHost.encodeEntries([{ path: base || 'plugout.bin', data: entry.data }])[0];
    const payload = { name: encoded.path.split('/').pop(), data: encoded.data };
    window.PlugOutHost.icon(payload).then(function (result) {
      if (seq !== iconSeq || !result || !result.ok || !result.icon) return;
      img.onload = function () {
        if (seq !== iconSeq) return;
        setIconVisible(fallback, false);
        setIconVisible(folder, false);
        setIconVisible(img, true);
      };
      img.onerror = function () {
        if (seq !== iconSeq) return;
        setIconVisible(img, false);
        setIconVisible(fallback, true);
      };
      img.src = result.icon;
    }).catch(function () {});
  }

  function renderReport(report) {
    $('wellEmpty').hidden = true;
    $('wellFilled').hidden = false;
    $('wellName').textContent = report.name;
    const arch = report.arch.length ? report.arch.join(', ') : 'unknown machine';
    $('wellMeta').textContent = arch + ' · ' + shortSize(report.size);
    setWellIcon(report);

    $('specs').replaceChildren();
    const formatRow = addSpec('Format', '');
    if (report.formatId) {
      formatRow.textContent = report.formatName || report.formatId;
      const pill = el('span', 'pill', report.confidence);
      formatRow.appendChild(document.createTextNode(' '));
      formatRow.appendChild(pill);
      formatRow.classList.add('good');
    } else {
      formatRow.textContent = 'Unknown';
      formatRow.classList.add('muted');
    }
    addSpec('Evidence', report.reason || '—');
    const others = (report.candidates || []).filter(function (id) { return id !== report.formatId; }).slice(0, 2);
    if (others.length && report.confidence !== 'certain') {
      addSpec('Also', others.map(function (id) { return F.byId[id] ? F.byId[id].name : id; }).join(', '));
    }
    addSpec('Container', report.container);
    addSpec('Machine', arch + (report.bits ? ' / ' + report.bits + '-bit' : ''));

    const entries = (report.symbols || []).filter(function (s) {
      return /^(VSTPluginMain|clap_entry|lv2_descriptor|ladspa_descriptor|dssi_descriptor|GetPluginFactory|AUFactory|AAX_Init|DllGetClassObject|DllRegisterServer)$/i.test(s);
    });
    addSpec('Entry points', entries.length ? entries.slice(0, 3).join(', ') : (report.symbols.length ? report.symbols.slice(0, 2).join(', ') : 'none readable'));
    addSpec('Parameters', report.params && report.params.length ? report.params.length + ' from the container' : 'none — neutral map');
    if (report.inputKind === 'bundle' || report.inputKind === 'archive') {
      addSpec('Bundle', report.bundleFiles.length + ' files');
    }
    addSpec('Fingerprint', (report.sha256 || '').slice(0, 16) + (report.sha256 ? '…' : '—'));

    setStatus('Loaded ' + report.name + '.');
    refreshFormatLabels();
    updateDiskInfo();
  }

  /* ------------------------------------------------------------- loading */

  async function readFileEntry(file, path) {
    const buffer = await file.arrayBuffer();
    return { path: path || file.name, data: new Uint8Array(buffer) };
  }

  async function collectDrop(dataTransfer) {
    const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
    const roots = [];
    const entries = [];
    let total = 0;
    let skipped = 0;

    if (items.length && items[0].webkitGetAsEntry) {
      const top = items.map(function (item) { return item.webkitGetAsEntry(); }).filter(Boolean);
      for (const entry of top) roots.push(entry.name);

      async function walk(entry, prefix) {
        if (entries.length >= 700 || total >= 96 * 1024 * 1024) return;
        if (entry.isFile) {
          const file = await new Promise(function (resolve, reject) { entry.file(resolve, reject); });
          if (file.size > 48 * 1024 * 1024) { skipped++; return; }
          const data = new Uint8Array(await file.arrayBuffer());
          total += data.length;
          entries.push({ path: prefix + entry.name, data: data });
        } else if (entry.isDirectory) {
          const reader = entry.createReader();
          let batch;
          do {
            batch = await new Promise(function (resolve, reject) { reader.readEntries(resolve, reject); });
            for (const child of batch) await walk(child, prefix + entry.name + '/');
          } while (batch.length && entries.length < 700);
        }
      }

      for (const entry of top) await walk(entry, '');
    } else {
      const files = Array.from(dataTransfer.files || []);
      for (const file of files) {
        if (file.size > 48 * 1024 * 1024) { skipped++; continue; }
        const entry = await readFileEntry(file, file.name);
        total += entry.data.length;
        entries.push(entry);
      }
      for (const file of files) roots.push(file.name);
    }

    return { entries: entries, roots: roots, skipped: skipped };
  }

  async function collectPicker(input) {
    const files = Array.from(input.files || []);
    const entries = [];
    let total = 0;
    let skipped = 0;
    for (const file of files) {
      if (file.size > 48 * 1024 * 1024) { skipped++; continue; }
      const path = file.webkitRelativePath || file.name;
      const entry = await readFileEntry(file, path);
      total += entry.data.length;
      entries.push(entry);
      if (total > 96 * 1024 * 1024) break;
    }
    const roots = files.map(function (f) { return (f.webkitRelativePath || f.name).split('/')[0]; });
    return { entries: entries, roots: Array.from(new Set(roots)), skipped: skipped };
  }

  function flashWell() {
    const well = $('dropZone');
    well.classList.add('drag');
    setTimeout(function () { well.classList.remove('drag'); }, 260);
  }

  async function loadFromDrop(dataTransfer) {
    setStatus('Reading drop…');
    try {
      const result = await collectDrop(dataTransfer);
      if (!result.entries.length) {
        await showAlert({ title: 'Nothing to read', message: 'The drop had no files PlugOut can read.\nTry a plug-in binary, a bundle folder, or a .zip.', icon: 'warn' });
        return;
      }
      if (result.skipped) log('Skipped ' + result.skipped + ' file(s) over 48 MB.', 'dim');
      const name = result.roots.length === 1 ? result.roots[0] : 'Dropped items';
      await loadEntries(result.entries, name);
    } catch (err) {
      await showAlert({ title: 'Cannot read drop', message: err && err.message ? err.message : String(err), icon: 'warn' });
    } finally {
      setStatus('Ready.');
    }
  }

  async function loadEntries(entries, displayName) {
    if (state.busy) return;
    state.busy = true;
    $('dropZone').classList.add('busy');
    $('convertBtn').disabled = true;
    setStatus('Inspecting ' + displayName + '…');
    clearKit();
    log('Inspecting ' + displayName + ' (' + entries.length + ' file' + (entries.length === 1 ? '' : 's') + ')…', 'dim');
    try {
      const report = await I.inspect({ entries: entries, name: displayName });
      state.report = report;
      state.entries = report._entries || entries;
      state.sourceId = 'auto';
      state.analysis = null;
      renderReport(report);
      log('Container: ' + report.container + '.');
      log('Machine: ' + (report.arch.join(', ') || 'unknown') + (report.bits ? ' / ' + report.bits + '-bit' : '') + '.');
      log('Detected ' + (report.formatName || 'an unknown format') + ' — ' + report.confidence + '.', report.formatId ? 'ok' : 'warn');
      log('Evidence: ' + report.reason + '.');
      if (report.params.length) log('Recovered ' + report.params.length + ' control parameter(s) from the container.');
      if (report.warnings.length) report.warnings.forEach(function (w) { log('Warning: ' + w, 'warn'); });
    } catch (err) {
      state.report = null;
      state.entries = null;
      $('wellEmpty').hidden = false;
      $('wellFilled').hidden = true;
      $('wellName').textContent = '—';
      $('wellMeta').textContent = '—';
      $('specs').replaceChildren();
      addSpec('Status', 'No plug-in loaded.');
      await showAlert({
        title: 'Cannot read this file',
        message: (err && err.message ? err.message : String(err)) + '\nPlugOut reads PE, Mach-O, ELF, LV2 Turtle, zipped bundles and plain plug-in folders.',
        icon: 'warn'
      });
      setStatus('Ready.');
    } finally {
      state.busy = false;
      $('dropZone').classList.remove('busy');
      $('convertBtn').disabled = !state.report;
      setStatus(state.report ? 'Loaded ' + state.report.name + '.' : 'Ready.');
    }
  }

  /* -------------------------------------------------------------- convert */

  function kitReport(report) {
    if (state.sourceId === 'auto') return report;
    const f = F.byId[state.sourceId];
    if (!f) return report;
    return Object.assign({}, report, {
      formatId: f.id,
      formatName: f.name,
      reason: 'source format set by hand',
      confidence: 'manual'
    });
  }

  async function doConvert() {
    if (state.busy) return;
    if (!state.report) {
      flashWell();
      log('No plug-in loaded.', 'warn');
      await showAlert({
        title: 'No plug-in yet',
        message: 'Add a plug-in first.\nDrop a .dll, .so, .component, .vst3, .clap, .lv2 or .zip on the window, or click Choose File…',
        icon: 'warn'
      });
      return;
    }

    state.busy = true;
    $('convertBtn').disabled = true;
    $('resetBtn').disabled = true;
    $('kitStrip').hidden = true;
    clearLog();
    log('PlugOut 1.0.3 — ' + new Date().toLocaleString());
    log('Source: ' + state.report.name);

    const target = F.byId[state.targetId];
    const report = kitReport(state.report);
    const options = {
      analysis: $('optAnalysis').checked,
      build: $('optBuild').checked,
      params: $('optParams').checked
    };

    try {
      setProgress(6, 'Reading container…');
      log('Reading ' + report.container + '.');
      await sleep(170);

      setProgress(20, 'Checking entry points…');
      const entryList = (report.symbols || []).filter(function (s) {
        return /^(VSTPluginMain|clap_entry|lv2_descriptor|ladspa_descriptor|dssi_descriptor|GetPluginFactory|AUFactory|AAX_Init|DllGetClassObject)$/i.test(s);
      });
      log(entryList.length ? 'Entry points: ' + entryList.join(', ') + '.' : 'No named entry point. PlugOut uses the declared source format.');
      log('Source format: ' + (report.formatName || 'unknown') + ' (' + report.confidence + ').');
      await sleep(200);

      setProgress(36, 'Mapping parameters…');
      log(report.params && report.params.length ? 'Mapped ' + report.params.length + ' recovered parameter(s).' : 'No parameter metadata. Using the neutral Gain / Tone / Mix map.');
      await sleep(160);

      setProgress(52, 'Generating ' + target.short + ' sources…');
      const kit = G.buildKit(report, state.targetId, options);
      log('Writing ' + kit.files.length + ' files for ' + target.name + '.');
      kit.files.slice(0, 8).forEach(function (file) { log('  + ' + file.path); });
      if (kit.files.length > 8) log('  + ' + (kit.files.length - 8) + ' more…');
      await sleep(230);

      setProgress(72, 'Writing build files…');
      log(options.build && !['mas', 'rtas', 'rewire', 're', 'ara'].includes(state.targetId) ? 'CMakeLists.txt written. Entry point: ' + target.entry + '.' : 'No build project for this target. See PORTING.md.');
      await sleep(160);

      setProgress(86, 'Packing archive…');
      const bytes = await Z.pack(kit.files);
      await sleep(150);

      state.kit = kit;
      state.zip = bytes;
      state.kitTarget = state.targetId;
      state.analysis = kit.analysis || I.analysisText(report, 'KIT\n  Target ............ ' + target.name);
      renderKit(kit, bytes);

      setProgress(100, 'Done. ' + kit.files.length + ' files, ' + shortSize(bytes.length) + '.');
      log('Kit ready: ' + kit.zipName + ' (' + shortSize(bytes.length) + ').', 'ok');
      log('The DSP core is a placeholder: the original sound is not copied. See PORTING.md.', 'warn');
      log('Saved files stay local. Save Kit… writes the source .zip.', 'dim');
      if (COMPILED_TARGETS.indexOf(target.id) !== -1) {
        log('Save Plug-in… compiles only ' + compiledArtifactName(target.id) + '.', 'dim');
      } else {
        log('Save Plug-in is off: this target needs its vendor SDK.', 'dim');
      }
      setStatus('Kit ready — ' + kit.zipName);
    } catch (err) {
      setProgress(0, 'Stopped.');
      log('Error: ' + (err && err.message ? err.message : String(err)), 'warn');
      await showAlert({ title: 'Conversion stopped', message: err && err.message ? err.message : String(err), icon: 'warn' });
      setStatus('Ready.');
    } finally {
      state.busy = false;
      $('convertBtn').disabled = false;
      $('resetBtn').disabled = false;
    }
  }

  function renderKit(kit, bytes) {
    $('kitStrip').hidden = false;
    $('kitName').textContent = kit.zipName;
    $('kitMeta').textContent = kit.files.length + ' files · ' + shortSize(bytes.length) + ' · ' + kit.target.name + ' · ' + (kit.target.buildMode === 'open' ? 'open build' : kit.target.buildMode === 'sdk' ? 'SDK required' : 'brief only');
    const buildable = COMPILED_TARGETS.indexOf(kit.target.id) !== -1;
    $('savePlugin').disabled = !buildable;
    $('savePlugin').title = buildable
      ? 'Compile and save only ' + compiledArtifactName(kit.target.id)
      : 'The local helper compiles CLAP, LV2, LADSPA, VST 3 and Open Source kits only.';
    $('kitFiles').replaceChildren();
    for (const file of kit.files) {
      const li = el('li', null, file.path);
      li.title = file.path;
      $('kitFiles').appendChild(li);
    }
    updateDiskInfo();
  }

  function clearKit() {
    state.kit = null;
    state.zip = null;
    state.analysis = null;
    state.kitTarget = null;
    $('kitStrip').hidden = true;
    $('kitFiles').replaceChildren();
    $('progressBar').style.width = '0%';
    $('progress').setAttribute('aria-valuenow', '0');
    $('progressCaption').textContent = 'Ready.';
    updateDiskInfo();
  }

  function saveKit() {
    if (!state.zip || !state.kit) return;
    Z.download(state.zip, state.kit.zipName);
    log('Saved ' + state.kit.zipName + '.', 'ok');
    setStatus('Saved ' + state.kit.zipName + '.');
  }

  function artifactBaseName() {
    const report = state.report || {};
    const source = String(report.name || (report.meta && report.meta.pluginName) || 'plugin');
    const stem = F.stripExt(source.split(/[\\/]/).pop()) || F.stripExt(source) || 'plugin';
    const safe = stem.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/g, '').trim();
    return safe || 'plugin';
  }

  function compiledExtension(target) {
    if (target === 'clap' || target === 'source') return '.clap';
    if (target === 'lv2') return '.lv2';
    if (target === 'vst3') return '.vst3';
    const platform = String(navigator.platform || navigator.userAgent || '');
    if (/Mac|iPhone|iPad/.test(platform)) return '.dylib';
    if (/Linux/.test(platform)) return '.so';
    return '.dll';
  }

  function compiledArtifactName(target) {
    return artifactBaseName() + compiledExtension(target);
  }

  function base64Bytes(data) {
    const binary = atob(String(data || ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function writeHandleFile(handle, bytes) {
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  }

  async function chooseSaveDestination(target, base) {
    if ((target === 'lv2' || target === 'vst3') && typeof window.showDirectoryPicker === 'function') {
      const handle = await window.showDirectoryPicker({ id: 'plugout-' + target, mode: 'readwrite' });
      return { kind: 'folder', handle: handle };
    }
    if (target !== 'lv2' && target !== 'vst3' && typeof window.showSaveFilePicker === 'function') {
      const ext = compiledExtension(target);
      const handle = await window.showSaveFilePicker({
        id: 'plugout-plugin',
        suggestedName: base + ext,
        types: [{ description: 'Compiled plug-in', accept: { 'application/octet-stream': [ext] } }]
      });
      return { kind: 'file', handle: handle };
    }
    return { kind: 'download' };
  }

  async function savePlugin() {
    if (savePluginBusy || !state.kit || !state.kitTarget) return;
    if (COMPILED_TARGETS.indexOf(state.kitTarget) === -1) {
      await showAlert({
        title: 'Cannot compile this target',
        message: 'The local helper compiles CLAP, LV2, LADSPA, VST 3 and Open Source kits. This target needs its vendor SDK, so use Save Kit… for the sources.',
        icon: 'warn'
      });
      return;
    }
    if (!window.PlugOutHost || !window.PlugOutHost.buildOnly) {
      await showAlert({
        title: 'The local helper is not running',
        message: 'Start the helper first:\n\nnode host/server.js\n\nThen choose Save Plug-in… again.',
        icon: 'warn'
      });
      return;
    }

    const kit = state.kit;
    const target = state.kitTarget;
    const base = artifactBaseName();
    const artifactName = compiledArtifactName(target);
    let destination;
    savePluginBusy = true;
    try {
      destination = await chooseSaveDestination(target, base);
    } catch (err) {
      savePluginBusy = false;
      if (err && err.name === 'AbortError') return;
      await showAlert({ title: 'Cannot choose a save location', message: err && err.message ? err.message : String(err), icon: 'warn' });
      return;
    }

    state.busy = true;
    $('convertBtn').disabled = true;
    $('resetBtn').disabled = true;
    $('saveKit').disabled = true;
    $('savePlugin').disabled = true;
    log('Compiling ' + artifactName + ' with the local helper…', 'dim');
    setStatus('Compiling ' + artifactName + '…');

    try {
      const result = await window.PlugOutHost.buildOnly({ entries: window.PlugOutHost.encodeEntries(kit.files) });
      if (!result || !result.ok) {
        const message = result && result.error ? result.error : 'The helper did not return a compiled plug-in.';
        log('Save Plug-in failed: ' + message, 'warn');
        await showAlert({ title: 'Cannot save the compiled plug-in', message: message, icon: 'warn' });
        setStatus('Ready.');
        return;
      }
      const files = (result.files || []).map(function (file) {
        return { path: file.path, bytes: base64Bytes(file.data) };
      });
      if (!files.length) throw new Error('The helper returned no compiled files.');

      let saved;
      const bundleExt = target === 'vst3' ? '.vst3' : target === 'lv2' ? '.lv2' : '';
      if (bundleExt) {
        const bundleName = base + bundleExt;
        const innerPath = function (file) {
          return target === 'vst3' ? 'Contents/x86_64-win/' + bundleName : file.path;
        };
        if (destination.kind === 'folder') {
          let existing = false;
          try {
            await destination.handle.getDirectoryHandle(bundleName);
            existing = true;
          } catch (err) {
            if (!err || err.name !== 'NotFoundError') throw err;
          }
          if (existing) {
            const choice = await showAlert({
              title: 'Replace the existing bundle?',
              message: bundleName + ' is already in that folder.\nSave Plug-in replaces the whole bundle with the new compiled files.',
              icon: 'warn',
              buttons: ['Cancel', 'Replace'],
              focusButton: 'Cancel'
            });
            if (choice !== 'Replace') {
              log('Save Plug-in cancelled. The existing ' + bundleName + ' was not changed.', 'dim');
              setStatus('Save cancelled.');
              return;
            }
            await destination.handle.removeEntry(bundleName, { recursive: true });
          }
          const bundle = await destination.handle.getDirectoryHandle(bundleName, { create: true });
          for (const file of files) {
            const parts = innerPath(file).split('/');
            let folder = bundle;
            for (let i = 0; i < parts.length - 1; i++) {
              folder = await folder.getDirectoryHandle(parts[i], { create: true });
            }
            const handle = await folder.getFileHandle(parts[parts.length - 1], { create: true });
            await writeHandleFile(handle, file.bytes);
          }
          saved = bundleName;
          log('Saved ' + bundleName + ' (' + (target === 'vst3' ? 'VST 3' : 'LV2') + ' bundle, ' + files.length + ' files).', 'ok');
        } else {
          const zipFiles = files.map(function (file) {
            return { path: bundleName + '/' + innerPath(file), data: file.bytes };
          });
          const zip = await Z.pack(zipFiles);
          Z.download(zip, bundleName + '.zip');
          saved = bundleName + '.zip';
          log('Downloaded ' + saved + '. Unpack it to get ' + bundleName + '/.', 'ok');
        }
      } else {
        const ext = compiledExtension(target);
        const fileName = base + ext;
        const binary = files[0].bytes;
        if (destination.kind === 'file') {
          await writeHandleFile(destination.handle, binary);
          saved = destination.handle.name || fileName;
          log('Saved ' + saved + ' (' + result.target + ').', 'ok');
        } else {
          Z.downloadFile(binary, fileName, 'application/octet-stream');
          saved = fileName;
          log('Downloaded ' + saved + ' (' + result.target + ').', 'ok');
        }
      }
      setStatus('Saved ' + saved + '.');
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      log('Save Plug-in failed: ' + message, 'warn');
      await showAlert({ title: 'Cannot save the compiled plug-in', message: message, icon: 'warn' });
      setStatus('Ready.');
    } finally {
      savePluginBusy = false;
      state.busy = false;
      $('convertBtn').disabled = false;
      $('resetBtn').disabled = false;
      $('saveKit').disabled = false;
      $('savePlugin').disabled = !(state.kit && COMPILED_TARGETS.indexOf(state.kitTarget) !== -1);
    }
  }

  function saveAnalysis() {
    const text = state.analysis || (state.report ? I.analysisText(state.report) : null);
    if (!text) return;
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'PlugOut-analysis.txt';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 3000);
    log('Saved PlugOut-analysis.txt.', 'dim');
  }

  function copySummary() {
    if (!state.report) return;
    const r = state.report;
    const text = [
      r.name,
      'Format: ' + (r.formatName || 'unknown') + ' (' + r.confidence + ')',
      'Container: ' + r.container,
      'Machine: ' + r.arch.join(', ') + ' / ' + r.bits + '-bit',
      'Evidence: ' + r.reason,
      'SHA-256: ' + r.sha256
    ].join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { log('Summary copied to the clipboard.', 'dim'); }).catch(function () { log('Clipboard blocked by the browser.', 'dim'); });
    } else {
      log('Clipboard is not available.', 'dim');
    }
  }

  function resetAll() {
    state.report = null;
    state.entries = null;
    state.kit = null;
    state.zip = null;
    state.analysis = null;
    state.sourceId = 'auto';
    state.targetId = F.DEFAULT_TARGET;
    $('wellEmpty').hidden = false;
    $('wellFilled').hidden = true;
    $('specs').replaceChildren();
    addSpec('Status', 'No plug-in loaded.');
    clearKit();
    clearLog();
    refreshFormatLabels();
    log('PlugOut 1.0.3 ready.');
    log('Drop a plug-in to begin. Nothing leaves this machine.');
    setStatus('Ready.');
    $('fileInput').value = '';
    $('folderInput').value = '';
  }

  function decompile() {
    setTarget('source');
    if (!state.report) {
      log('Output set to source. Add a plug-in, then press Decompile.', 'dim');
      return;
    }
    doConvert();
  }

  /* --------------------------------------------------------------- windows */

  function showAbout() {
    const content = el('div', 'dialog-content about-window');
    const head = el('div', 'about-head');
    head.appendChild(svgIcon('i-chip', ''));
    const headCopy = el('div');
    headCopy.appendChild(el('div', 'about-title', 'PlugOut'));
    headCopy.appendChild(el('div', 'about-version', 'Version 1.0.3 · Platinum edition'));
    head.appendChild(headCopy);
    content.appendChild(head);

    const copy = el('div', 'about-copy');
    copy.innerHTML =
      '<p><b>PlugOut</b> reads a plug-in container, names the format from its real entry points, and writes a port kit for the format you pick.</p>' +
      '<p>Convert between VST, AU, CLAP, LV2, AAX, DX, DXi, MAS, RTAS, LADSPA, ReWire, DSSI, ARA and Rack Extensions — or export an open C++17 port kit.</p>';
    content.appendChild(copy);
    content.appendChild(el('div', 'about-rule'));
    const meta = el('div', 'about-meta');
    meta.innerHTML =
      F.FORMATS.filter(function (f) { return f.id !== 'source'; }).length + ' source formats · ' + F.TARGET_OPTIONS.filter(function (o) { return !o.sep; }).length + ' output formats<br>' +
      'Static inspection · PE / Mach-O / ELF / LV2 / zip<br>' +
      'Files stay in this app.<br>' +
      '© ' + new Date().getFullYear() + ' PlugOut Audio. 128K of ROM, no warranty.';
    content.appendChild(meta);

    const buttons = el('div', 'dialog-buttons');
    const ok = el('button', 'btn default', 'OK');
    ok.type = 'button';
    const win = makeWindow({ title: 'About PlugOut', width: 392, content: content, className: 'about-dialog' });
    ok.addEventListener('click', function () { win.close(); });
    buttons.appendChild(ok);
    content.appendChild(buttons);
    ok.focus();
  }

  function showActions() {
    const content = el('div', 'dialog-content');
    content.appendChild(el('p', 'help-p', 'Commands from the menu bar, collected in one window.'));
    const grid = el('div', 'action-grid');
    const summary = el('button', 'btn', 'Copy Summary');
    summary.type = 'button';
    summary.disabled = !state.report;
    const analysis = el('button', 'btn', 'Analysis…');
    analysis.type = 'button';
    analysis.disabled = !state.report && !state.analysis;
    const clear = el('button', 'btn', 'Clear Log');
    clear.type = 'button';
    const ref = el('button', 'btn', 'Format Reference…');
    ref.type = 'button';
    const about = el('button', 'btn', 'About PlugOut…');
    about.type = 'button';
    const buttons = el('div', 'dialog-buttons');
    const close = el('button', 'btn default', 'Close');
    close.type = 'button';
    const win = makeWindow({ title: 'PlugOut Actions', width: 420, content: content });
    function done(fn) {
      win.close();
      if (fn) fn();
    }
    summary.addEventListener('click', function () { done(copySummary); });
    analysis.addEventListener('click', function () { done(showAnalysis); });
    clear.addEventListener('click', function () {
      done(function () {
        clearLog();
        setStatus('Log cleared.');
      });
    });
    ref.addEventListener('click', function () { done(showReference); });
    about.addEventListener('click', function () { done(showAbout); });
    close.addEventListener('click', function () { win.close(); });
    grid.append(summary, analysis, clear, ref, about);
    content.append(grid, buttons);
    buttons.appendChild(close);
    close.focus();
  }

  function showHelp() {
    const content = el('div', 'dialog-content');
    const html = [
      '<p class="help-p"><b>1. Add a plug-in.</b> Drop a file or a whole bundle folder on the window. A .zip of a bundle works too. PlugOut reads the container, not the sound.</p>',
      '<p class="help-p"><b>2. Read the detection.</b> PlugOut names the format from exported entry points such as <span class="mono">VSTPluginMain</span>, <span class="mono">clap_entry</span> or <span class="mono">AUFactory</span>. If the detection is wrong, set the source format by hand.</p>',
      '<p class="help-p"><b>3. Choose the output.</b> Pick any format in the list, or Open Source (C++17) to decompile to a neutral core with CLAP, LV2, LADSPA and VST 3 adapters.</p>',
      '<p class="help-p"><b>4. Convert.</b> PlugOut writes the sources, manifests, build file and analysis, then packs a .zip. Use Save Kit… to write that source .zip to disk. Use Save Plug-in… to compile a CLAP, LV2, LADSPA, VST 3 or Open Source target with the local helper and write only the plug-in.</p>',
      '<p class="help-p">The compiled name comes from the uploaded file. <span class="mono">readelay.dll</span> becomes <span class="mono">readelay.lv2</span>. An LV2 plug-in is a folder: the save creates it with the compiled library, <span class="mono">manifest.ttl</span> and <span class="mono">plugin.ttl</span>. CLAP and LADSPA save as one file.</p>',
      '<p class="help-p"><b>Audio is not preserved.</b> The generated <span class="mono">Processor::process()</span> is a placeholder tone/gain block, not the original DSP. A null test against the original plug-in will fail until you replace that function. PlugOut recovers metadata, entry points and build structure, not machine code or sound.</p>',
      '<h3 class="help-h">What the kit gives you</h3>',
      '<ul class="help-list">',
      '<li>A parameter table with every range found in the container.</li>',
      '<li>The correct entry point and call shape for the target format.</li>',
      '<li>CMake build rules when the format can be built from open headers.</li>',
      '<li>A static report: machine, exports, strings and hashes.</li>',
      '</ul>',
      '<h3 class="help-h">What it does not do</h3>',
      '<p class="help-p">PlugOut does not translate machine code and cannot ship a vendor SDK. For closed formats it writes the scaffold and the port brief; you add the SDK and the real DSP. Its generated kits can pass structural and stability tests, but they do not pass an audio null test against the source. That limit is in the format list, the log and PORTING.md.</p>',
      '<h3 class="help-h">Test DAW</h3>',
      '<p class="help-p"><b>Test in DAW…</b> opens one window with an <b>Uploaded plug-in</b> / <b>Converted kit</b> switch. The uploaded plug-in loads in the local session host; the converted kit is compiled with the local C++ compiler and then loaded. Both run audio through one or two instances and report a crash, silence or bad samples.</p>',
      '<p class="help-p">The desktop app starts the helper itself. In a browser, start it with <span class="mono">host/start.cmd</span> on Windows, or <span class="mono">node host/server.js</span>. The helper serves this page at <span class="mono">http://127.0.0.1:8124/</span>. It builds CLAP, LV2, LADSPA, VST 3 and Open Source kits, and loads CLAP, LV2, LADSPA and VST 3. Other formats need their own SDK and host.</p>',
      '<h3 class="help-h">Menu bar and disk line</h3>',
      '<p class="help-p">The menu bar follows System 7. <b>Apple</b> has About, Documentation, Format Reference and Desktop Shortcut. <b>File</b> opens files, saves the kit, closes the window and quits. <b>Edit</b> copies the summary and clears the log. <b>View</b> opens the analysis and documentation. <b>Special</b> converts, decompiles, opens Test DAW and resets the desk.</p>',
      '<p class="help-p">The line under the title shows the current file or kit size and the free space on the disk that holds the PlugOut folder. It says “PlugOut disk” when the helper reports it, or “browser storage” when the helper is not running. A browser cannot read the free space of the disk that holds the selected file.</p>',
      '<p class="help-p"><b>Window controls.</b> The close box, <b>Close Window</b> and <b>File ▸ Close Window</b> put PlugOut on the desktop. Double-click the PlugOut icon, or press Enter on it, to open the window again. <b>File ▸ Quit</b> (⌘Q) closes the desktop app. In a browser it asks the tab to close. The zoom box fills the desktop below the menu bar.</p>',
      '<p class="help-p"><b>Actions…</b> holds Copy Summary, Analysis, Clear Log, Format Reference and About. <b>Documentation</b> opens this window.</p>',
      '<p class="help-p"><b>Desktop Shortcut…</b> creates a real shortcut on your Desktop. It starts the helper and opens PlugOut.</p>',
      '<h3 class="help-h">Keys</h3>',
      '<p class="help-p mono">⌘O open · ⌘S save kit · ⌘R convert · ⌘D decompile · ⌘I inspect · ⌘T test · ⌘W close · ⌘Q quit</p>'
    ].join('');
    content.innerHTML = html;
    const buttons = el('div', 'dialog-buttons');
    const refBtn = el('button', 'btn', 'Format Reference…');
    refBtn.type = 'button';
    refBtn.addEventListener('click', showReference);
    const aboutBtn = el('button', 'btn', 'About…');
    aboutBtn.type = 'button';
    aboutBtn.addEventListener('click', showAbout);
    const ok = el('button', 'btn default', 'OK');
    ok.type = 'button';
    const win = makeWindow({ title: 'PlugOut Help', width: 540, content: content });
    ok.addEventListener('click', function () { win.close(); });
    buttons.append(refBtn, aboutBtn, ok);
    content.appendChild(buttons);
  }

  function shortcutFile() {
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
    const isLinux = /Linux/.test(navigator.platform || '');
    const url = location.href.split('#')[0];
    if (isMac) {
      return {
        name: 'PlugOut.webloc',
        text: '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>URL</key><string>' + url + '</string></dict></plist>\n'
      };
    }
    if (isLinux) {
      return {
        name: 'PlugOut.desktop',
        text: '[Desktop Entry]\nType=Application\nName=PlugOut\nExec=xdg-open ' + url + '\nTerminal=false\n'
      };
    }
    return { name: 'PlugOut.url', text: '[InternetShortcut]\r\nURL=' + url + '\r\n' };
  }

  function downloadShortcut() {
    const file = shortcutFile();
    const blob = new Blob([file.text], { type: 'text/plain' });
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(objectUrl); }, 3000);
    return file.name;
  }

  async function makeDesktopShortcut() {
    const btn = $('shortcutBtn');
    if (btn) btn.disabled = true;
    setStatus('Creating the Desktop shortcut…');
    try {
      if (!window.PlugOutHost || !window.PlugOutHost.shortcut) throw new Error('The local helper is not running.');
      const result = await window.PlugOutHost.shortcut();
      if (!result || !result.ok) throw new Error((result && result.error) || 'The shortcut was not created.');
      setStatus('Desktop shortcut created.');
      await showAlert({
        title: 'Desktop Shortcut',
        message: 'PlugOut is on your Desktop.\n\n' + result.path + '\n\n' + (result.hint || 'Double-click it to open PlugOut.'),
        icon: 'info'
      });
    } catch (err) {
      const name = downloadShortcut();
      const reason = err && err.message ? err.message : 'The local helper is not running.';
      setStatus('Shortcut file downloaded.');
      await showAlert({
        title: 'Desktop Shortcut',
        message: 'The Desktop shortcut was not created.\n\n' + reason + '\n\nI downloaded ' + name + ' instead. Move it to your Desktop.\n\nFor a shortcut that starts the helper and uses the PlugOut icon, start host/start.cmd, then press Desktop Shortcut… again.',
        icon: 'info'
      });
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function showReference() {
    const content = el('div', 'dialog-content');
    const intro = el('p', 'help-p', 'Every format PlugOut can read or write. “Port status” says how far the generated kit goes.');
    intro.style.paddingBottom = '8px';
    content.appendChild(intro);

    const scroll = el('div', 'ref-scroll');
    const table = el('table', 'ref-table');
    const thead = el('thead');
    const hr = el('tr');
    ['Format', 'Entry point', 'Licence', 'Port status'].forEach(function (label) {
      const th = el('th', null, label);
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = el('tbody');
    F.FORMATS.forEach(function (f) {
      const tr = el('tr');
      const name = el('td', 'fmt', f.name);
      name.title = f.blurb;
      tr.appendChild(name);
      tr.appendChild(el('td', 'sym', f.entry));
      tr.appendChild(el('td', null, f.licence));
      const status = el('td', null, f.status);
      status.title = f.outputNote.replace(/<[^>]+>/g, '');
      tr.appendChild(status);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    scroll.appendChild(table);
    content.appendChild(scroll);

    const legend = el('div', 'legend-row');
    [
      ['Open', 'Builds from public headers'],
      ['System SDK', 'Platform SDK only'],
      ['Vendor SDK', 'Licensed SDK needed'],
      ['Brief only', 'Port notes, no build']
    ].forEach(function (pair) {
      const span = el('span');
      const key = el('span', 'legend-key' + (pair[0] === 'Open' ? ' on' : ''));
      span.append(key, document.createTextNode(pair[0] + ' — ' + pair[1]));
      legend.appendChild(span);
    });
    content.appendChild(legend);

    const buttons = el('div', 'dialog-buttons');
    const ok = el('button', 'btn default', 'OK');
    ok.type = 'button';
    const win = makeWindow({ title: 'PlugOut Format Reference', width: 700, content: content });
    ok.addEventListener('click', function () { win.close(); });
    buttons.appendChild(ok);
    content.appendChild(buttons);
  }

  function showAnalysis() {
    if (!state.report && !state.analysis) {
      log('No analysis yet. Add a plug-in first.', 'warn');
      return;
    }
    const text = state.analysis || I.analysisText(state.report);
    const content = el('div', 'dialog-content');
    const pre = el('pre', 'analysis-pane', text);
    content.appendChild(pre);

    const buttons = el('div', 'dialog-buttons');
    const save = el('button', 'btn', 'Save…');
    save.type = 'button';
    const close = el('button', 'btn default', 'Close');
    close.type = 'button';
    const win = makeWindow({ title: 'Analysis — ' + (state.report ? state.report.name : 'Plug-in'), width: 700, content: content });
    save.addEventListener('click', saveAnalysis);
    close.addEventListener('click', function () { win.close(); });
    buttons.append(save, close);
    content.appendChild(buttons);
    close.focus();
  }

  function openTestDaw(mode) {
    if (!window.PlugOutTestDaw) {
      showAlert({ title: 'Test DAW', message: 'The Test DAW module did not load. Reload the page.', icon: 'warn' });
      return;
    }
    window.PlugOutTestDaw.open(mode);
  }

  function quitApp() {
    const desktop = !!window.PlugOutDesktop;
    const quitLabel = desktop ? 'Quit' : 'Close Tab';
    showAlert({
      title: 'Quit PlugOut',
      message: desktop
        ? 'PlugOut runs in this desktop app.\nQuit closes the app. Your kit is not saved unless you press Save Kit…'
        : 'PlugOut runs inside this browser tab.\nClose the tab to quit. Your kit is not saved unless you press Save Kit…',
      icon: 'info',
      buttons: ['Stay', quitLabel],
      focusButton: 'Stay'
    }).then(function (choice) {
      if (choice !== quitLabel) return;
      if (desktop) {
        window.PlugOutDesktop.close();
        return;
      }
      try { window.close(); } catch (e) { /* browsers may refuse */ }
      setStatus('PlugOut is idle. Close the tab when you are ready.');
    });
  }

  /* ---------------------------------------------------------- main window */

  function showDesktopIcon() {
    const icons = $('desktopIcons');
    const icon = el('div', 'desk-icon');
    icon.appendChild(svgIcon('i-chip'));
    icon.appendChild(el('span', 'lbl', 'PlugOut'));
    icon.appendChild(el('span', 'hint', 'Double-click to open'));
    icon.style.left = '50%';
    icon.style.top = '44%';
    icon.style.transform = 'translate(-50%, -50%)';
    icon.setAttribute('tabindex', '0');
    icon.setAttribute('role', 'button');
    icon.setAttribute('aria-label', 'Open PlugOut. Double-click or press Enter.');
    icon.title = 'Double-click to open PlugOut';
    icons.replaceChildren(icon);
    icon.addEventListener('click', function () { icon.classList.add('selected'); });
    icon.addEventListener('dblclick', restoreMain);
    icon.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        restoreMain();
      }
    });
  }

  function restoreMain() {
    const win = $('mainWindow');
    $('desktopIcons').replaceChildren();
    win.classList.remove('minimized');
    win.classList.remove('closing');
    win.classList.add('opening');
    setTimeout(function () { win.classList.remove('opening'); }, 220);
    setStatus('Ready.');
  }

  function closeFrontWindow() {
    const dialogs = Array.from(layer.querySelectorAll('.dialog-window')).filter(function (win) { return win.isConnected; });
    if (dialogs.length) {
      dialogs.sort(function (a, b) { return Number(b.style.zIndex) - Number(a.style.zIndex); });
      const top = dialogs[0];
      const close = top.querySelector('.titlebar .box.close');
      if (!close || close.disabled || close.style.visibility === 'hidden') return;
      close.click();
      return;
    }
    closeMain();
  }

  function closeMain() {
    const win = $('mainWindow');
    if (win.classList.contains('minimized') || win.classList.contains('closing')) return;
    closeMenu();
    layer.replaceChildren();
    shade.hidden = true;
    win.classList.add('closing');
    setStatus('Closing window…');
    setTimeout(function () {
      if (!win.classList.contains('closing')) return;
      win.classList.remove('closing');
      win.classList.add('minimized');
      showDesktopIcon();
    }, 180);
  }

  function toggleZoom() {
    const win = $('mainWindow');
    if (win.classList.contains('minimized')) {
      restoreMain();
      return;
    }
    win.classList.toggle('zoomed');
    win.style.left = '';
    win.style.top = '';
    win.style.width = '';
    win.style.height = '';
    win.style.transform = '';
    win.classList.add('zoom-anim');
    setTimeout(function () { win.classList.remove('zoom-anim'); }, 200);
    setStatus(win.classList.contains('zoomed') ? 'Window zoomed.' : 'Window restored.');
  }

  function initMainDrag() {
    const win = $('mainWindow');
    const bar = $('mainTitlebar');
    let dragging = null;
    bar.addEventListener('pointerdown', function (event) {
      if (event.target.closest('button')) return;
      if (win.classList.contains('zoomed') || win.classList.contains('minimized')) return;
      const rect = win.getBoundingClientRect();
      dragging = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width };
      win.style.transform = 'none';
      win.style.width = rect.width + 'px';
      win.style.left = rect.left + 'px';
      win.style.top = rect.top + 'px';
      capturePointer(bar, event.pointerId);
      event.preventDefault();
    });
    bar.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      const nx = dragging.left + (event.clientX - dragging.x);
      const ny = dragging.top + (event.clientY - dragging.y);
      win.style.left = Math.max(-dragging.width + 120, Math.min(window.innerWidth - 100, nx)) + 'px';
      win.style.top = Math.max(24, Math.min(window.innerHeight - 60, ny)) + 'px';
    });
    bar.addEventListener('pointerup', function () { dragging = null; });
    bar.addEventListener('pointercancel', function () { dragging = null; });

    const grow = $('growBox');
    let resizing = null;
    if (grow) {
      grow.addEventListener('pointerdown', function (event) {
        if (win.classList.contains('zoomed') || win.classList.contains('minimized')) return;
        const rect = win.getBoundingClientRect();
        resizing = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        win.style.transform = 'none';
        win.style.left = rect.left + 'px';
        win.style.top = rect.top + 'px';
        win.style.width = rect.width + 'px';
        win.style.height = rect.height + 'px';
        capturePointer(grow, event.pointerId);
        event.preventDefault();
        event.stopPropagation();
      });
      grow.addEventListener('pointermove', function (event) {
        if (!resizing) return;
        const maxWidth = Math.max(1, window.innerWidth - 8 - resizing.left);
        const maxHeight = Math.max(1, window.innerHeight - 28 - resizing.top);
        const minWidth = Math.min(880, maxWidth);
        const minHeight = Math.min(600, maxHeight);
        const width = Math.max(minWidth, Math.min(maxWidth, resizing.width + event.clientX - resizing.x));
        const height = Math.max(minHeight, Math.min(maxHeight, resizing.height + event.clientY - resizing.y));
        win.style.width = width + 'px';
        win.style.height = height + 'px';
      });
      grow.addEventListener('pointerup', function () { resizing = null; });
      grow.addEventListener('pointercancel', function () { resizing = null; });
    }

    $('zoomBox').addEventListener('click', toggleZoom);
    $('closeBox').addEventListener('click', closeMain);
  }

  /* ---------------------------------------------------------------- wire */

  function wireEvents() {
    const well = $('dropZone');
    const fileInput = $('fileInput');
    const folderInput = $('folderInput');

    $('actionsBtn').addEventListener('click', showActions);
    $('docsBtn').addEventListener('click', showHelp);
    $('shortcutBtn').addEventListener('click', makeDesktopShortcut);
    $('closeWindowBtn').addEventListener('click', closeMain);

    document.querySelectorAll('#menuBar .mb-item').forEach(function (btn) {
      btn.addEventListener('click', function (event) {
        event.stopPropagation();
        if (openMenuAnchor === btn) {
          closeMenu();
          return;
        }
        openTopMenu(btn);
      });
      btn.addEventListener('keydown', function (event) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          openTopMenu(btn);
          const first = openMenuEl && openMenuEl.querySelector('.menu-item:not(.disabled)');
          if (first) first.focus();
        }
      });
    });

    well.addEventListener('click', function () { openFilePicker('file'); });
    well.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openFilePicker('file');
      }
    });
    $('chooseFile').addEventListener('click', function () { openFilePicker('file'); });
    $('chooseFolder').addEventListener('click', function () { openFilePicker('folder'); });

    fileInput.addEventListener('change', async function () {
      if (!fileInput.files || !fileInput.files.length) return;
      const file = fileInput.files[0];
      if (file.size > 48 * 1024 * 1024) {
        await showAlert({
          title: 'File is too large',
          message: file.name + ' is ' + shortSize(file.size) + '.\nPlugOut reads files up to 48 MB. A plug-in binary is usually much smaller.',
          icon: 'warn'
        });
        fileInput.value = '';
        return;
      }
      setStatus('Reading ' + file.name + '…');
      await loadEntries([{ path: file.name, data: new Uint8Array(await file.arrayBuffer()) }], file.name);
      fileInput.value = '';
    });

    folderInput.addEventListener('change', async function () {
      if (!folderInput.files || !folderInput.files.length) return;
      setStatus('Reading folder…');
      const result = await collectPicker(folderInput);
      if (!result.entries.length) {
        await showAlert({ title: 'Empty folder', message: 'That folder has no files PlugOut can read.', icon: 'warn' });
      } else {
        await loadEntries(result.entries, result.roots[0] || 'Folder');
      }
      folderInput.value = '';
    });

    $('sourceBtn').addEventListener('click', function (event) {
      event.stopPropagation();
      openChoice($('sourceBtn'), F.SOURCE_OPTIONS, state.sourceId, setSource);
    });
    $('targetBtn').addEventListener('click', function (event) {
      event.stopPropagation();
      openChoice($('targetBtn'), F.TARGET_OPTIONS, state.targetId, setTarget);
    });

    $('convertBtn').addEventListener('click', doConvert);
    $('resetBtn').addEventListener('click', resetAll);
    $('savePlugin').addEventListener('click', savePlugin);
    $('saveKit').addEventListener('click', saveKit);
    $('analysisBtn').addEventListener('click', showAnalysis);
    $('testSource').addEventListener('click', function () { openTestDaw('source'); });

    ['optAnalysis', 'optBuild', 'optParams'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        log(id === 'optAnalysis' ? 'Analysis report: ' + ($(id).checked ? 'on' : 'off') + '.' : id === 'optBuild' ? 'Build files: ' + ($(id).checked ? 'on' : 'off') + '.' : 'Parameter map: ' + ($(id).checked ? 'on' : 'off') + '.', 'dim');
      });
    });

    document.addEventListener('dragover', function (event) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      well.classList.add('drag');
    });
    document.addEventListener('dragleave', function (event) {
      if (event.relatedTarget === null) well.classList.remove('drag');
    });
    document.addEventListener('drop', function (event) {
      event.preventDefault();
      well.classList.remove('drag');
      if (event.dataTransfer) loadFromDrop(event.dataTransfer);
    });

    document.addEventListener('keydown', function (event) {
      const meta = event.metaKey || event.ctrlKey;
      if (!meta) return;
      const key = event.key.toLowerCase();
      if (key === 'o') { event.preventDefault(); openFilePicker('file'); }
      else if (key === 's') { event.preventDefault(); saveKit(); }
      else if (key === 'r') { event.preventDefault(); doConvert(); }
      else if (key === 'd') { event.preventDefault(); decompile(); }
      else if (key === 'i') { event.preventDefault(); showAnalysis(); }
      else if (key === 't') { event.preventDefault(); openTestDaw(); }
      else if (key === 'w') { event.preventDefault(); closeFrontWindow(); }
      else if (key === 'q') { event.preventDefault(); quitApp(); }
    });

    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    document.addEventListener('click', function () { closeMenu(); });
    mouseMoved = false;
  }

  function init() {
    initMainDrag();
    wireEvents();
    refreshFormatLabels();
    resetAll();
    setProgress(0, 'Ready.');
  }

  window.PlugOutShell = {
    el: el,
    makeWindow: makeWindow,
    openChoice: openChoice,
    snapshot: function () {
      let format = state.report ? state.report.formatId : null;
      if (state.sourceId !== 'auto' && F.byId[state.sourceId]) format = state.sourceId;
      return {
        report: state.report,
        entries: state.entries,
        format: format,
        kit: state.kit,
        kitTarget: state.kitTarget,
        busy: state.busy
      };
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
