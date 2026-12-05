// Print agent: takes this computer's print jobs from the Restro OS API and sends the ESC/POS bytes to the printers.
//
// - network printers: raw TCP (usually port 9100).
// - system printers (USB or Bluetooth, installed on this computer): raw bytes through the OS print spooler:
//   Windows via winspool (a small PowerShell script, no native modules); macOS and Linux via `lp -o raw`.
// The API builds every ticket; this only moves bytes. It asks for jobs every 2 seconds, backing off while the API
// can't be reached, and reports the printers installed here every 2 minutes so the dashboard can offer them.
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

const POLL_MS = 2000;
const HELLO_MS = 2 * 60 * 1000;

/** Sends bytes to a network printer and waits until the printer has taken them. */
function sendNetwork(host, port, data, timeoutMs = 7000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      socket.destroy();
      err ? reject(err) : resolve();
    };
    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs, () => finish(new Error(`The printer at ${host}:${port} did not respond`)));
    socket.on("error", (e) =>
      finish(new Error(e.code === "ECONNREFUSED" || e.code === "EHOSTUNREACH" || e.code === "ETIMEDOUT"
        ? `Can't reach the printer at ${host}:${port}. Check it is on and connected to the network.`
        : `Printer ${host}:${port}: ${e.message}`)));
    socket.on("connect", () => socket.end(data));
    // Some printers never close their side: once our bytes are flushed, the job is delivered.
    socket.on("finish", () => setTimeout(() => finish(), 300));
    socket.on("close", (hadError) => !hadError && finish());
  });
}

const RAW_PS1 = `param([string]$Printer, [string]$Path)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RestroRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr h, byte[] buf, int len, out int written);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("Printer not found on this computer: " + printer);
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = "Restro OS";
      di.pDataType = "RAW";
      if (StartDocPrinter(h, 1, di) == 0) throw new Exception("Could not start a print job on " + printer);
      try {
        StartPagePrinter(h);
        int written;
        if (!WritePrinter(h, data, data.Length, out written) || written != data.Length) throw new Exception("Could not send the ticket to " + printer);
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
"@
[RestroRawPrint]::Send($Printer, [System.IO.File]::ReadAllBytes($Path))
`;

function run(cmd, args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, _stdout, stderr) => {
      if (!err) return resolve();
      const msg = String(stderr || err.message).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("At ") && !l.startsWith("+")) || err.message;
      reject(new Error(msg.replace(/^Exception calling "Send".*?: "?/, "").replace(/"$/, "").slice(0, 280)));
    });
  });
}

/** Sends raw bytes to a printer installed on this computer. The spooler takes it; the printer prints when it can. */
async function sendSystem(printerName, data, workDir = os.tmpdir()) {
  const file = path.join(workDir, `restro-print-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(file, data);
  try {
    if (process.platform === "win32") {
      const script = path.join(workDir, "restro-raw-print.ps1");
      if (!fs.existsSync(script) || fs.readFileSync(script, "utf8") !== RAW_PS1) fs.writeFileSync(script, RAW_PS1);
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Printer", printerName, "-Path", file]);
    } else {
      await run("lp", ["-d", printerName, "-o", "raw", file]);
    }
  } finally {
    fs.rm(file, { force: true }, () => {});
  }
}

/** Sends one job's bytes to its printer, trying once more after 2 seconds (a printer waking up, paper just changed). */
async function sendJob(job, opts = {}) {
  const data = Buffer.from(job.data, "base64");
  const p = job.printer;
  const once = () => (p.connection === "network" ? sendNetwork(p.host, p.port, data, opts.timeoutMs) : sendSystem(p.systemName, data, opts.workDir));
  try {
    await once();
  } catch (first) {
    await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 2000));
    try {
      await once();
    } catch {
      throw first;
    }
  }
}

/**
 * Starts the agent. getDeviceToken() returns this computer's device token, or null while it isn't set up.
 * listSystemPrinters() returns the names of the printers installed here.
 */
function startPrintAgent({ apiUrl, getDeviceToken, listSystemPrinters, onDeviceRevoked, log = console, pollMs = POLL_MS, sendOpts = {} }) {
  let stopped = false;
  let timer = null;
  let running = false;
  let failures = 0;
  let lastHello = 0;

  async function call(pathname, token, body) {
    const res = await fetch(new URL(pathname, apiUrl), {
      method: "POST",
      headers: { "content-type": "application/json", "x-device-token": token },
      body: JSON.stringify(body || {}),
    });
    if (res.status === 401) {
      const err = new Error("device revoked");
      err.revoked = true;
      throw err;
    }
    if (!res.ok) throw new Error(`${pathname}: HTTP ${res.status}`);
    return res.json();
  }

  async function tick() {
    const token = getDeviceToken();
    if (!token) return;
    if (Date.now() - lastHello > HELLO_MS) {
      const names = await Promise.resolve(listSystemPrinters ? listSystemPrinters() : []).catch(() => []);
      await call("/print/agent/hello", token, { systemPrinters: names.slice(0, 50) });
      lastHello = Date.now();
    }
    const { jobs } = await call("/print/agent/claim", token);
    for (const job of jobs) {
      let result;
      try {
        await sendJob(job, sendOpts);
        result = { ok: true };
      } catch (e) {
        result = { ok: false, error: String(e.message || e).slice(0, 300) };
        log.warn?.(`[print] ${job.title} on ${job.printer.name}: ${result.error}`);
      }
      await call(`/print/agent/jobs/${job.id}/result`, token, result).catch((e) => log.warn?.(`[print] could not report ${job.id}: ${e.message}`));
    }
  }

  async function loop() {
    if (stopped || running) return;
    running = true;
    try {
      await tick();
      failures = 0;
    } catch (e) {
      if (e.revoked) {
        onDeviceRevoked?.();
        lastHello = 0;
      }
      failures++;
    } finally {
      running = false;
      // Offline or API down: wait longer between tries, up to 30 seconds.
      if (!stopped) timer = setTimeout(loop, failures ? Math.min(30000, pollMs * 2 ** Math.min(failures, 4)) : pollMs);
    }
  }

  timer = setTimeout(loop, 0);
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    /** Report the installed printers again on the next round (e.g. after a printer was added). */
    refreshPrinters() {
      lastHello = 0;
    },
  };
}

module.exports = { startPrintAgent, sendJob, sendNetwork, sendSystem };
