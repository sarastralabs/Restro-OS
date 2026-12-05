// Restro OS desktop app: a locked-down window onto the Restro OS web app for one outlet's counter or kitchen PC.
//
// First launch: the installer recorded its own file name ("Restro OS Setup - BLR-IND [K7PQ-X9MA].exe"); the app
// reads the setup code from it and registers this computer for that outlet (or asks for the code if the name was
// changed). The device token is stored encrypted with the OS keychain (safeStorage) and handed only to Restro OS
// pages, which use it so every sign-in on this computer is locked to its outlet.
//
// Server addresses: RESTRO_WEB_URL / RESTRO_API_URL env, else config.json (set before building the installer).
const { app, BrowserWindow, Menu, shell, session, ipcMain, nativeImage, net, safeStorage } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { startPrintAgent } = require("./printing.cjs");
const { setupOffline } = require("./offline/main-offline.cjs");

const smoke = process.argv.includes("--smoke");
// RESTRO_USER_DATA: keep this instance's data (registration, offline orders) in its own folder, e.g. for tests.
// On Windows the APPDATA variable alone doesn't move it.
if (process.env.RESTRO_USER_DATA) app.setPath("userData", process.env.RESTRO_USER_DATA);
process.env.RESTRO_DESKTOP_VERSION = app.getVersion();

function config() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
  } catch {
    return {};
  }
}
const WEB = new URL(process.env.RESTRO_WEB_URL || config().webUrl || "http://localhost:3000");
const API = new URL(process.env.RESTRO_API_URL || config().apiUrl || "http://localhost:4100");
const SETUP_PAGE = path.join(__dirname, "setup.html");
const DEFAULT_TITLE = "Restro OS";

const sameOrigin = (url) => {
  try {
    return new URL(url).origin === WEB.origin;
  } catch {
    return false;
  }
};
const isSetupPage = (url) => {
  try {
    return url.startsWith("file:") && path.resolve(decodeURIComponent(new URL(url).pathname).replace(/^\/([A-Za-z]:)/, "$1")) === path.resolve(SETUP_PAGE);
  } catch {
    return false;
  }
};

// Device registration ----------------------------------------------------------------------

const deviceFile = () => path.join(app.getPath("userData"), "device.dat");

function loadDevice() {
  try {
    const raw = fs.readFileSync(deviceFile());
    const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8");
    const d = JSON.parse(text);
    return d && d.deviceToken && d.restaurant && d.outlet ? d : null;
  } catch {
    return null;
  }
}

function saveDevice(d) {
  const text = JSON.stringify(d);
  fs.mkdirSync(path.dirname(deviceFile()), { recursive: true });
  fs.writeFileSync(deviceFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text);
}

function forgetDevice() {
  try {
    fs.unlinkSync(deviceFile());
  } catch {
    // already gone
  }
}

/** Setup code from the installer's file name (or RESTRO_SETUP_CODE for testing). */
function codeFromInstaller() {
  if (process.env.RESTRO_SETUP_CODE) return process.env.RESTRO_SETUP_CODE;
  try {
    const name = fs.readFileSync(path.join(process.resourcesPath, "install-source.txt"), "utf8");
    const m = name.match(/\[([A-Z0-9]{4}-[A-Z0-9]{4})\]/i);
    return m ? m[1].toUpperCase() : null;
  } catch {
    return null;
  }
}

async function activate(code) {
  try {
    const res = await net.fetch(new URL("/devices/activate", API).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, label: os.hostname().slice(0, 60) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.warn(`[setup] activation refused (HTTP ${res.status}): ${data.error || "no reason given"}`);
      return { ok: false, error: data.error || "Could not set up this computer." };
    }
    const device = { deviceToken: data.deviceToken, restaurant: data.restaurant, outlet: data.outlet, activatedAt: new Date().toISOString() };
    saveDevice(device);
    return { ok: true, device };
  } catch (e) {
    console.warn(`[setup] activation failed: ${e && e.message}`);
    return { ok: false, error: "Can't reach Restro OS. Check the internet connection and try again." };
  }
}

/**
 * Refreshes what this computer shows (Restaurant ID, outlet, Counter ID) from the API. Keeps the saved copy when
 * offline; forgets the registration if the computer was removed.
 */
async function refreshDevice() {
  const d = loadDevice();
  if (!d) return;
  try {
    const res = await net.fetch(new URL("/devices/whoami", API).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceToken: d.deviceToken }),
    });
    if (res.status === 401) return forgetDevice();
    if (!res.ok) return;
    const info = await res.json();
    saveDevice({ ...d, restaurant: info.restaurant, outlet: info.outlet });
  } catch {
    // Offline: use the saved copy.
  }
}

// Window ------------------------------------------------------------------------------------

let win = null;
/** Offline mode (set up after the window exists; not in smoke runs). */
let offline = null;

function startPage() {
  const d = loadDevice();
  if (smoke && process.env.RESTRO_SMOKE_PATH) return win.loadURL(new URL(process.env.RESTRO_SMOKE_PATH, WEB).toString());
  if (d) return win.loadURL(new URL(`/r/${encodeURIComponent(d.restaurant.slug)}`, WEB).toString());
  return win.loadFile(SETUP_PAGE);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: DEFAULT_TITLE,
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: "#fafaf9",
    autoHideMenuBar: true,
    show: !smoke,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  // Links to other sites open in the normal browser; the app stays on Restro OS.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true } };
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!sameOrigin(url) && !url.startsWith("file:")) {
      event.preventDefault();
      if (url.startsWith("https://")) shell.openExternal(url);
    }
  });

  // F5 reloads, as in a browser.
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "F5" && !input.control && !input.alt) {
      event.preventDefault();
      win.webContents.reload();
    }
  });

  // Mouse back / forward side buttons (Windows).
  win.on("app-command", (_e, cmd) => {
    if (cmd === "browser-backward") goBack();
    if (cmd === "browser-forward") goForward();
  });

  // No connection: a friendly page that retries.
  win.webContents.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted */) return;
    if (smoke) {
      console.log(`SMOKE FAIL could not load ${url} (${code})`);
      app.exit(1);
    }
    // With a copy of the menu, the counter keeps working offline; without one, a page that retries.
    if (offline?.onLoadFailed()) return;
    win.loadFile(path.join(__dirname, "offline.html"));
  });

  if (smoke) {
    win.webContents.once("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 4000));
      // Optional: sign in with a staff PIN through the real page, to check the outlet lock end to end.
      if (process.env.RESTRO_SMOKE_PIN && /^\d{4,6}$/.test(process.env.RESTRO_SMOKE_PIN)) {
        // Start signed out, on this computer's sign-in page.
        await win.webContents.executeJavaScript("localStorage.removeItem('ros.token'); localStorage.removeItem('ros.user');");
        await win.loadURL(new URL(`/r/${loadDevice().restaurant.slug}`, WEB).toString());
        await new Promise((r) => setTimeout(r, 3000));
        await win.webContents.executeJavaScript(`(async () => {
          const keys = [...document.querySelectorAll('form button[type=button]')];
          for (const d of ${JSON.stringify(process.env.RESTRO_SMOKE_PIN)}) keys.find((b) => b.innerText.trim() === d).click();
          await new Promise((r) => setTimeout(r, 200));
          document.querySelector('form button[type=submit]').click();
        })()`);
        await new Promise((r) => setTimeout(r, 4000));
      }
      const info = await win.webContents.executeJavaScript(
        "({ path: location.pathname, title: document.title, desktop: !!window.restroDesktop?.isDesktop, text: document.body.innerText.slice(0, 240) })",
      );
      const d = loadDevice();
      console.log("SMOKE OK " + JSON.stringify({ ...info, device: d ? { restaurant: d.restaurant.slug, outlet: d.outlet.code } : null }));
      app.exit(0);
    });
  }

  startPage();
}

// Back / forward (no browser toolbar here): header buttons in the web app, Alt+←/→, mouse side buttons.
function goBack() {
  const h = win?.webContents.navigationHistory;
  if (h?.canGoBack()) h.goBack();
}
function goForward() {
  const h = win?.webContents.navigationHistory;
  if (h?.canGoForward()) h.goForward();
}

// IPC: only Restro OS pages get the device; only the local setup page may register the computer.
ipcMain.handle("restro:device", (event) => {
  if (!sameOrigin(event.senderFrame.url)) return null;
  const d = loadDevice();
  return d ? { deviceToken: d.deviceToken, restaurant: d.restaurant, outlet: d.outlet } : null;
});

ipcMain.handle("restro:activate", async (event, code) => {
  if (!isSetupPage(event.senderFrame.url)) return { ok: false, error: "Not allowed" };
  const r = await activate(String(code));
  if (r.ok) {
    await refreshDevice();
    startPage();
  }
  return r.ok ? { ok: true } : r;
});

// The API said this computer was removed (revoked): forget it and show setup again.
ipcMain.on("restro:device-invalid", (event) => {
  if (!sameOrigin(event.senderFrame.url)) return;
  forgetDevice();
  win.setTitle(DEFAULT_TITLE);
  win.loadFile(SETUP_PAGE);
});

/** Restaurant branding after sign-in: window title and taskbar icon. Logos only from the Restro OS API. */
ipcMain.on("restro:branding", async (event, b) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (!w || !sameOrigin(event.senderFrame.url)) return;
  if (!b) {
    w.setTitle(DEFAULT_TITLE);
    w.setIcon(path.join(__dirname, "icon.png"));
    return;
  }
  const d = loadDevice();
  w.setTitle([b.name || DEFAULT_TITLE, d?.outlet?.name].filter(Boolean).join(" · "));
  try {
    if (!b.logoUrl || new URL(b.logoUrl).origin !== API.origin) return;
    const res = await net.fetch(b.logoUrl);
    if (!res.ok) return;
    const img = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
    if (!img.isEmpty()) w.setIcon(img.resize({ width: 256, height: 256 }));
  } catch {
    // Keep the default icon.
  }
});

// One window only: a second launch focuses the running app.
if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(async () => {
  // Camera/mic/location etc. are never needed; deny every permission request.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
      {
        label: "View",
        submenu: [
          { label: "Back", accelerator: "Alt+Left", click: goBack },
          { label: "Forward", accelerator: "Alt+Right", click: goForward },
          { role: "reload" },
          { type: "separator" },
          { role: "togglefullscreen" },
          { type: "separator" },
          { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
        ],
      },
      { role: "editMenu" },
    ]),
  );

  // First launch: set up from the installer's file name when possible.
  if (!loadDevice()) {
    const code = codeFromInstaller();
    if (code) await activate(code);
  }
  await refreshDevice();

  createWindow();

  // Thermal printing: this computer prints the jobs for its printers, whether or not anyone is signed in.
  if (!smoke) {
    const workDir = path.join(app.getPath("userData"), "print");
    fs.mkdirSync(workDir, { recursive: true });
    startPrintAgent({
      apiUrl: API.toString(),
      getDeviceToken: () => loadDevice()?.deviceToken ?? null,
      listSystemPrinters: async () => (win && !win.isDestroyed() ? (await win.webContents.getPrintersAsync()).map((p) => p.name) : []),
      sendOpts: { workDir },
    });
    offline = setupOffline({
      app, ipcMain, safeStorage, getWindow: () => win, apiUrl: API.toString(), loadDevice,
      onlineStart: () => startPage(),
    });
  }

  app.on("second-instance", () => {
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
