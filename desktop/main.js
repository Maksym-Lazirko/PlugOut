'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, shell, utilityProcess } = require('electron');
const http = require('http');
const path = require('path');

const PORT = Number(process.env.PLUGOUT_HOST_PORT || 8124);
const HEADLESS = process.env.PLUGOUT_DESKTOP_HEADLESS === '1';
const BASE = 'http://127.0.0.1:' + PORT + '/';

let mainWindow = null;
let helper = null;
let helperExternal = false;
let quitting = false;

function healthOnce() {
  return new Promise(function (resolve) {
    const req = http.get(BASE + 'api/health', { timeout: 1200 }, function (res) {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', function (chunk) { body += chunk; });
      res.on('end', function () {
        try {
          const data = JSON.parse(body);
          resolve(!!data && data.ok === true);
        } catch (err) {
          resolve(false);
        }
      });
    });
    req.on('timeout', function () { req.destroy(); resolve(false); });
    req.on('error', function () { resolve(false); });
  });
}

async function waitForHealth(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await healthOnce()) return true;
    await new Promise(function (resolve) { setTimeout(resolve, 250); });
  }
  return false;
}

function wireHelperLogs(child) {
  if (child.stdout) child.stdout.on('data', function (chunk) { console.log('[helper] ' + String(chunk).trim()); });
  if (child.stderr) child.stderr.on('data', function (chunk) { console.error('[helper] ' + String(chunk).trim()); });
  child.on('exit', function (code) {
    console.log('Local helper exited with code ' + code + '.');
    helper = null;
  });
}

async function ensureHelper() {
  if (await healthOnce()) {
    helperExternal = true;
    return { ok: true, external: true };
  }

  const serverPath = path.join(__dirname, '..', 'host', 'server.js');
  const env = Object.assign({}, process.env, { PLUGOUT_HOST_PORT: String(PORT) });
  if (app.isPackaged) env.PLUGOUT_DESKTOP_APP = process.execPath;

  try {
    helper = utilityProcess.fork(serverPath, [], { env: env, stdio: 'pipe' });
    wireHelperLogs(helper);
  } catch (err) {
    return { ok: false, error: 'The local helper could not start.\n' + (err && err.message ? err.message : String(err)) };
  }

  if (!(await waitForHealth(20000))) {
    if (helper) {
      try { helper.kill(); } catch (err) { /* already stopped */ }
      helper = null;
    }
    return { ok: false, error: 'The local helper did not answer on ' + BASE + '. Port ' + PORT + ' may be in use.' };
  }
  return { ok: true, external: false };
}

function stopHelper() {
  if (helper && !helperExternal) {
    try { helper.kill(); } catch (err) { /* already stopped */ }
  }
  helper = null;
  helperExternal = false;
}

function createWindow() {
  const icon = path.join(__dirname, '..', 'PlugOut.ico');
  mainWindow = new BrowserWindow({
    show: false,
    width: 1280,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    frame: false,
    hasShadow: false,
    backgroundColor: '#dcdcdc',
    title: 'PlugOut',
    icon: icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  mainWindow.once('ready-to-show', function () {
    if (!HEADLESS) mainWindow.show();
  });

  mainWindow.on('closed', function () {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(function (details) {
    if (/^https?:/i.test(details.url)) shell.openExternal(details.url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('render-process-gone', function (_event, details) {
    console.error('The PlugOut window stopped: ' + (details && details.reason ? details.reason : 'unknown'));
  });

  return mainWindow.loadURL(BASE).catch(function (err) {
    console.error('Could not load the PlugOut window: ' + (err && err.message ? err.message : String(err)));
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', function () {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('before-quit', function () {
    quitting = true;
    stopHelper();
  });

  ipcMain.on('plugout:close', function () {
    app.quit();
  });

  app.on('window-all-closed', function () {
    if (!quitting) app.quit();
  });

  app.whenReady().then(async function () {
    app.setAppUserModelId('local.plugout.app');
    Menu.setApplicationMenu(null);

    const started = await ensureHelper();
    if (!started.ok) {
      dialog.showErrorBox('PlugOut could not start', started.error);
      app.quit();
      return;
    }

    if (started.external) {
      console.log('Using the running PlugOut helper on ' + BASE + '.');
    }

    await createWindow();

    app.on('activate', function () {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch(function (err) {
    dialog.showErrorBox('PlugOut could not start', err && err.message ? err.message : String(err));
    app.quit();
  });
}
