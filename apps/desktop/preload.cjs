// Bridge between the Restro OS pages and the desktop app. Exposes no Node.js or file-system access.
// - isDesktop: the web app shows staff PIN sign-in only inside this app.
// - getDevice: this computer's outlet registration (restaurant, outlet, device token), set up once.
// - setBranding: window title and taskbar icon after sign-in.
// - activate: used by the local setup page to register the computer with a setup code.
const { contextBridge, ipcRenderer } = require("electron");

// The offline counter page (a file inside the app) uses these; the main process refuses them from any other page.
const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args).then((r) => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
});
contextBridge.exposeInMainWorld("restroOffline", {
  state: () => call("offline:state"),
  create: (input) => call("offline:create", input),
  add: (clientId, line) => call("offline:add", clientId, line),
  qty: (clientId, lineId, qty) => call("offline:qty", clientId, lineId, qty),
  send: (clientId) => call("offline:send", clientId),
  bill: (clientId) => call("offline:bill", clientId),
  reprintBill: (clientId) => call("offline:reprint-bill", clientId),
  pay: (clientId, payment) => call("offline:pay", clientId, payment),
  cancel: (clientId, reason) => call("offline:cancel", clientId, reason),
  returnOnline: () => call("offline:return"),
  onStatus: (cb) => ipcRenderer.on("offline:status", (_e, s) => cb(s)),
});

contextBridge.exposeInMainWorld("restroDesktop", {
  isDesktop: true,
  version: (process.env && process.env.RESTRO_DESKTOP_VERSION) || "",
  platform: process.platform,
  getDevice: () => ipcRenderer.invoke("restro:device"),
  deviceInvalid: () => ipcRenderer.send("restro:device-invalid"),
  activate: (code) => ipcRenderer.invoke("restro:activate", String(code || "").slice(0, 20)),
  setBranding: (b) => {
    const clean =
      b && typeof b === "object"
        ? { name: String(b.name || "").slice(0, 60), logoUrl: typeof b.logoUrl === "string" ? b.logoUrl.slice(0, 500) : null }
        : null;
    ipcRenderer.send("restro:branding", clean);
  },
});
