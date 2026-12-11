/* PlugOut — Test DAW window.
   Runs the uploaded plug-in or a built kit through the local session host. */
(function () {
  'use strict';

  const H = window.PlugOutHost;
  const LOADABLE = ['clap', 'lv2', 'ladspa', 'vst3'];
  const BUILDABLE = ['clap', 'lv2', 'ladspa', 'source', 'vst3'];
  let hostFormats = LOADABLE;
  let hostBuild = BUILDABLE;

  let current = null;
  let busy = false;

  function fixed(value, digits) {
    if (value == null || !Number.isFinite(Number(value))) return '—';
    return Number(value).toFixed(digits == null ? 1 : digits);
  }

  function timeLabel(ms) {
    if (ms == null) return '—';
    return ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : Math.round(ms) + ' ms';
  }

  function open(startMode) {
    const shell = window.PlugOutShell;
    if (!shell) return;
    if (current) {
      current.close();
      current = null;
    }
    if (!H) {
      shell.makeWindow({
        title: 'Test DAW',
        width: 420,
        content: shell.el('div', 'dialog-content', 'The test host client did not load. Reload the page.')
      });
      return;
    }

    const snap = shell.snapshot();
    function availability(state) {
      return {
        source: !!(state.report && state.entries && state.entries.length && hostFormats.includes(state.format)),
        kit: !!(state.kit && hostBuild.includes(state.kit.target.id))
      };
    }
    const startAvailable = availability(snap);
    let mode = startMode === 'kit' ? 'kit' : startMode === 'source' ? 'source' : startAvailable.source ? 'source' : 'kit';
    if (mode === 'source' && !startAvailable.source) mode = startAvailable.kit ? 'kit' : 'source';
    if (mode === 'kit' && !startAvailable.kit && startAvailable.source) mode = 'source';
    let healthOk = false;

    const content = shell.el('div', 'dialog-content testdaw');

    const status = shell.el('div', 'td-status');
    const dot = shell.el('span', 'td-dot');
    const statusText = shell.el('span', 'td-status-text', 'Checking the local test host…');
    status.append(dot, statusText);
    content.appendChild(status);

    content.appendChild(shell.el('p', 'td-intro',
      'A native session host for stability checks. It loads a plug-in, plays a short audio session and reports a crash, no output or bad samples. Each test runs in a separate process.'));

    const modes = shell.el('div', 'td-modes');
    let sourceInput = null;
    let kitInput = null;
    function addMode(id, label, available) {
      const wrap = shell.el('label', 'td-mode');
      const input = shell.el('input');
      input.type = 'radio';
      input.name = 'testDawMode';
      input.value = id;
      input.checked = mode === id;
      input.disabled = !available;
      if (id === 'source') sourceInput = input;
      else kitInput = input;
      input.addEventListener('change', function () {
        if (input.checked) {
          mode = id;
          refresh();
        }
      });
      wrap.append(input, shell.el('span', null, label));
      modes.appendChild(wrap);
    }
    addMode('source', 'Uploaded plug-in', startAvailable.source);
    addMode('kit', 'Converted kit (build & test)', startAvailable.kit);
    content.appendChild(modes);

    const modeNote = shell.el('p', 'td-note');
    content.appendChild(modeNote);

    const transport = shell.el('div', 'td-transport');
    function addSelect(label, values, selected) {
      const field = shell.el('div', 'td-field');
      const caption = shell.el('label', null, label);
      const button = shell.el('button', 'popup td-picker');
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'listbox');
      button.setAttribute('aria-expanded', 'false');
      const valueLabel = shell.el('span', 'popup-label');
      const arrow = shell.el('span', 'arrowbox');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.innerHTML = '<svg viewBox="0 0 7 11"><path d="M3.5 0 7 4.5H0z"/><path d="M3.5 6.5 7 11H0z"/></svg>';
      button.append(valueLabel, arrow);
      let current = String(selected);
      const options = values.map(function (value) {
        return { id: String(value[0]), label: value[1] };
      });
      function labelFor(id) {
        const found = options.find(function (option) { return option.id === id; });
        return found ? found.label : id;
      }
      function showValue(id) {
        current = String(id);
        valueLabel.textContent = labelFor(current);
      }
      showValue(current);
      button.addEventListener('click', function (event) {
        event.stopPropagation();
        shell.openChoice(button, options, current, showValue);
      });
      field.append(caption, button);
      transport.appendChild(field);
      return { get value() { return current; } };
    }
    const rate = addSelect('Sample rate', [[44100, '44.1 kHz'], [48000, '48 kHz'], [96000, '96 kHz']], 48000);
    const block = addSelect('Block', [[128, '128'], [256, '256'], [512, '512'], [1024, '1024']], 512);
    const seconds = addSelect('Session', [[5, '5 s'], [15, '15 s'], [30, '30 s']], 5);
    const instances = addSelect('Instances', [[1, '1'], [2, '2']], 1);
    content.appendChild(transport);

    const actions = shell.el('div', 'td-actions');
    const runBtn = shell.el('button', 'btn default', 'Run Test');
    runBtn.type = 'button';
    const recheckBtn = shell.el('button', 'btn', 'Recheck Host');
    recheckBtn.type = 'button';
    const runState = shell.el('span', 'td-runstate', '');
    actions.append(runBtn, recheckBtn, runState);
    content.appendChild(actions);

    const meterWrap = shell.el('div', 'td-meter-wrap');
    const meterLabel = shell.el('div', 'td-meter-label', 'Output peak');
    const meter = shell.el('div', 'td-meter');
    const bars = [];
    for (let i = 0; i < 48; i++) {
      const bar = shell.el('div', 'td-bar');
      meter.appendChild(bar);
      bars.push(bar);
    }
    meterWrap.append(meterLabel, meter);
    const peakLabel = shell.el('div', 'td-peak', '—');
    meterWrap.appendChild(peakLabel);
    content.appendChild(meterWrap);

    const verdict = shell.el('div', 'td-verdict', 'Not run');
    content.appendChild(verdict);

    const metrics = shell.el('div', 'td-metrics');
    content.appendChild(metrics);

    const logBox = shell.el('pre', 'td-log', '');
    content.appendChild(logBox);

    const offline = shell.el('div', 'td-offline');
    offline.innerHTML =
      '<p><b>The local test host is not running.</b></p>' +
      '<p>Open a terminal in the PlugOut folder and start it:</p>' +
      '<pre>node host/server.js</pre>' +
      '<p>Keep that window open, then press Recheck Host.</p>';
    offline.hidden = true;
    content.appendChild(offline);

    content.appendChild(shell.el('p', 'td-safe',
      'The host runs the plug-in as native code in a separate process. A crash stops the test, not the page. Only test files you trust.'));

    const win = shell.makeWindow({ title: 'Test DAW — Session Host', width: 566, content: content, className: 'testdaw-window' });
    current = win;

    function logLine(text) {
      const stamp = new Date().toTimeString().slice(0, 8);
      logBox.textContent += (logBox.textContent ? '\n' : '') + stamp + '  ' + text;
      logBox.scrollTop = logBox.scrollHeight;
    }

    function setStatus(text, tone) {
      statusText.textContent = text;
      dot.className = 'td-dot' + (tone ? ' ' + tone : '');
    }

    function modeReason(state) {
      if (mode === 'source') {
        if (!state.report) return 'Load a plug-in first.';
        if (!state.entries || !state.entries.length) return 'The loaded item has no files the host can read.';
        if (!state.format) return 'The format of this file is unknown. Set the source format by hand, or convert it.';
        if (!hostFormats.includes(state.format)) {
          return 'The source format is ' + String(state.format).toUpperCase() + '. The host loads CLAP, LV2, LADSPA and VST 3. Convert it, then test the kit.';
        }
        return 'The host loads the uploaded binary from this machine.';
      }
      if (!state.kit) return 'Convert the plug-in first.';
      if (!hostBuild.includes(state.kit.target.id)) {
        return 'This kit targets ' + state.kit.target.name + '. The host builds CLAP, LV2, LADSPA, VST 3 and Open Source kits only.';
      }
      return 'The host compiles this kit with the local compiler, then loads the result.';
    }

    function refresh() {
      const state = shell.snapshot();
      const available = availability(state);
      if (sourceInput) sourceInput.disabled = !available.source;
      if (kitInput) kitInput.disabled = !available.kit;
      if (mode === 'source' && !available.source && available.kit) {
        mode = 'kit';
        if (kitInput) kitInput.checked = true;
      }
      if (mode === 'kit' && !available.kit && available.source) {
        mode = 'source';
        if (sourceInput) sourceInput.checked = true;
      }
      modeNote.textContent = modeReason(state);
      runBtn.disabled = busy || !healthOk || (mode === 'source' ? !available.source : !available.kit);
      runBtn.textContent = mode === 'kit' ? 'Build & Test' : 'Run Test';
      recheckBtn.disabled = busy;
    }

    async function checkHealth() {
      setStatus('Checking the local test host…', '');
      try {
        const data = await H.health();
        healthOk = !!data.ok;
        offline.hidden = healthOk;
        if (healthOk) {
          if (Array.isArray(data.formats)) hostFormats = data.formats;
          if (Array.isArray(data.buildTargets)) hostBuild = data.buildTargets;
          setStatus('Host online · ' + data.platform + ' · compiler ' + (data.compiler || 'none'), 'on');
          logLine('Host ready on ' + H.base + ' (' + data.platform + ', ' + (data.compiler || 'no compiler') + ').');
        } else {
          setStatus('Host offline', 'off');
        }
      } catch (err) {
        healthOk = false;
        offline.hidden = false;
        setStatus('Host offline', 'off');
        logLine(err.message || 'The host did not answer.');
      }
      refresh();
    }

    function clearResult() {
      verdict.textContent = 'Running…';
      verdict.className = 'td-verdict run';
      metrics.replaceChildren();
      peakLabel.textContent = '—';
      for (const bar of bars) bar.style.height = '2%';
    }

    function addMetric(label, value) {
      metrics.appendChild(shell.el('span', 'td-metric-label', label));
      metrics.appendChild(shell.el('span', 'td-metric-value', value));
    }

    function render(result) {
      const crashed = !!result.crashed;
      const stable = result.ok && result.stable && !crashed;
      let text = 'STABLE';
      let cls = 'good';
      if (result.unsupported) {
        text = 'NOT SUPPORTED';
        cls = 'warn';
      } else if (crashed) {
        text = 'CRASHED';
        cls = 'bad';
      } else if (!result.ok) {
        text = result.stage === 'build' ? 'BUILD FAILED' : 'STOPPED';
        cls = 'bad';
      } else if (!result.stable) {
        text = 'UNSTABLE OUTPUT';
        cls = 'bad';
      } else if (result.silent) {
        text = 'STABLE · NO OUTPUT';
        cls = 'warn';
        logLine('The output is silent. Check the audio ports and the DSP.');
      }
      verdict.textContent = text;
      verdict.className = 'td-verdict ' + cls;

      metrics.replaceChildren();
      addMetric('Blocks', result.blocks != null ? String(result.blocks) : '—');
      addMetric('Peak', result.peakDbfs != null ? fixed(result.peakDbfs, 1) + ' dBFS' : '—');
      addMetric('RMS', result.rmsDbfs != null ? fixed(result.rmsDbfs, 1) + ' dBFS' : '—');
      addMetric('CPU', result.cpuPercent != null ? fixed(result.cpuPercent, 2) + ' %' : '—');
      addMetric('NaN', result.nan != null ? String(result.nan) : '—');
      addMetric('Inf', result.inf != null ? String(result.inf) : '—');
      addMetric('Time', timeLabel(result.ms));
      addMetric('Build', timeLabel(result.buildMs));

      const envelope = Array.isArray(result.envelope) ? result.envelope : [];
      const max = envelope.reduce(function (a, b) { return Math.max(a, b); }, 0);
      bars.forEach(function (bar, index) {
        const value = envelope.length ? envelope[Math.floor((index / bars.length) * envelope.length)] || 0 : 0;
        const level = max > 0 ? value / max : 0;
        bar.style.height = Math.max(2, Math.min(100, Math.round(level * 100))) + '%';
      });
      peakLabel.textContent = result.peakDbfs != null ? fixed(result.peakDbfs, 1) + ' dBFS peak' : '—';

      if (result.error) {
        logLine('Error: ' + String(result.error).split('\n').slice(-6).join(' '));
      }
      if (result.crashed) {
        logLine('The plug-in stopped the host process. The page is still running.');
      }
      if (result.stderr) {
        logLine('Host stderr: ' + String(result.stderr).split('\n').slice(-3).join(' '));
      }
      if (Array.isArray(result.notes)) {
        for (const note of result.notes) logLine(note);
      }
      if (result.format) logLine('Format ' + result.format + ', ' + (result.blocks || 0) + ' blocks.');
      if (result.file) logLine('File: ' + result.file);
    }

    async function run() {
      if (busy) return;
      const latest = shell.snapshot();
      const latestAvailable = availability(latest);
      if (mode === 'source' && !latestAvailable.source) {
        modeNote.textContent = 'The uploaded plug-in cannot be loaded by the host.';
        return;
      }
      if (mode === 'kit' && !latestAvailable.kit) {
        modeNote.textContent = 'The converted kit cannot be built by the host.';
        return;
      }

      busy = true;
      refresh();
      runState.textContent = mode === 'kit' ? 'Building the kit…' : 'Loading the plug-in…';
      clearResult();
      logLine(mode === 'kit'
        ? 'Build and test ' + latest.kit.zipName + '.'
        : 'Test ' + (latest.report.name || 'the uploaded plug-in') + ' (' + String(latest.format).toUpperCase() + ').');

      const options = {
        rate: Number(rate.value),
        block: Number(block.value),
        seconds: Number(seconds.value),
        instances: Number(instances.value)
      };

      try {
        let result;
        if (mode === 'source') {
          result = await H.test({
            name: latest.report.name,
            format: latest.format,
            entries: H.encodeEntries(latest.entries),
            ...options
          });
        } else {
          result = await H.buildTest({
            name: latest.kit.zipName,
            entries: H.encodeEntries(latest.kit.files),
            ...options
          });
        }
        render(result);
        runState.textContent = '';
      } catch (err) {
        verdict.textContent = 'ERROR';
        verdict.className = 'td-verdict bad';
        runState.textContent = '';
        logLine(err.message || 'The test failed.');
      } finally {
        busy = false;
        refresh();
      }
    }

    runBtn.addEventListener('click', run);
    recheckBtn.addEventListener('click', checkHealth);
    checkHealth();
  }

  window.PlugOutTestDaw = { open: open };
})();
