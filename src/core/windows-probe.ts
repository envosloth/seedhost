import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { createInterface, type Interface } from 'node:readline';

export interface WindowsProcessReading {
  pid: number;
  cpuSeconds: number;
  memoryBytes: number;
  uptimeSeconds: number;
  identity: string;
}

export function windowsPowerShellPath(systemRoot: string | undefined): string {
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) throw new Error('Windows SystemRoot is unavailable');
  const root = path.win32.resolve(systemRoot);
  if (!/^[A-Za-z]:\\/i.test(root)) throw new Error('Windows SystemRoot must be on a local drive');
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const PROBE_CSHARP = [
  'using System;',
  'using System.Collections.Generic;',
  'using System.Diagnostics;',
  'using System.Runtime.InteropServices;',
  'using System.Globalization;',
  'using System.IO;',
  'using System.Text;',
  'using System.Threading;',
  'public static class SeedHostWinProbe {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
  '  struct ProcessEntry { public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);',
  '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);',
  '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);',
  '  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);',
  '  static Dictionary<int, List<int>> ChildMap() {',
  '    var map = new Dictionary<int, List<int>>();',
  '    IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);',
  '    if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1)) return map;',
  '    try {',
  '      var entry = new ProcessEntry(); entry.dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry));',
  '      if (!Process32FirstW(snapshot, ref entry)) return map;',
  '      do {',
  '        int child = (int)entry.th32ProcessID, parent = (int)entry.th32ParentProcessID;',
  '        if (child != parent && child != 0) { List<int> list; if (!map.TryGetValue(parent, out list)) { list = new List<int>(); map[parent] = list; } list.Add(child); }',
  '      } while (Process32NextW(snapshot, ref entry));',
  '    } finally { CloseHandle(snapshot); }',
  '    return map;',
  '  }',
  '  static string Reading(Process p, out DateTime start) {',
  '    p.Refresh();',
  '    start = p.StartTime.ToUniversalTime();',
  '    double cpu = p.TotalProcessorTime.TotalSeconds;',
  '    long mem = p.WorkingSet64;',
  '    double up = (DateTime.UtcNow - start).TotalSeconds;',
  '    if (up < 0) up = 0;',
  '    return p.Id.ToString(CultureInfo.InvariantCulture) + (char)9 + cpu.ToString("R", CultureInfo.InvariantCulture) + (char)9 + mem.ToString(CultureInfo.InvariantCulture) + (char)9 + start.Ticks.ToString(CultureInfo.InvariantCulture) + (char)9 + up.ToString("R", CultureInfo.InvariantCulture);',
  '  }',
  '  static string Tree(int root) {',
  '    var output = new StringBuilder("TREE");',
  '    DateTime rootStart;',
  '    using (var p = Process.GetProcessById(root)) output.Append((char)9).Append(Reading(p, out rootStart));',
  '    var map = ChildMap();',
  '    var queue = new Queue<KeyValuePair<int, DateTime>>(); queue.Enqueue(new KeyValuePair<int, DateTime>(root, rootStart));',
  '    var seen = new HashSet<int>(); seen.Add(root); int count = 1;',
  '    while (queue.Count > 0 && count < 64) {',
  '      var parent = queue.Dequeue(); List<int> children;',
  '      if (!map.TryGetValue(parent.Key, out children)) continue;',
  '      foreach (int child in children) {',
  '        if (count >= 64 || !seen.Add(child)) continue;',
  '        try {',
  '          using (var c = Process.GetProcessById(child)) {',
  '            if (string.Equals(c.ProcessName, "conhost", StringComparison.OrdinalIgnoreCase)) continue;',
  '            DateTime childStart; string line = Reading(c, out childStart);',
  '            if (childStart < parent.Value) continue;',
  '            output.Append((char)9).Append(line); count++;',
  '            queue.Enqueue(new KeyValuePair<int, DateTime>(child, childStart));',
  '          }',
  '        } catch (Exception) { }',
  '      }',
  '    }',
  '    return output.ToString();',
  '  }',
  '  static bool IsVanished(Exception ex) {',
  '    for (var c = ex; c != null; c = c.InnerException) {',
  '      if (c is FileNotFoundException || c is DirectoryNotFoundException) return true;',
  '    }',
  '    return false;',
  '  }',
  '  static bool IsDenied(Exception ex) {',
  '    for (var c = ex; c != null; c = c.InnerException) {',
  '      if (c is UnauthorizedAccessException) return true;',
  '    }',
  '    return false;',
  '  }',
  '  static void CheckPath(string p, bool recursive, bool enumeratedChild, int retry) {',
  '    FileAttributes attrs;',
  '    try { attrs = File.GetAttributes(p); }',
  '    catch (Exception ex) {',
  '      if (IsVanished(ex)) return;',
  '      if (enumeratedChild && retry < 3 && IsDenied(ex)) { Thread.Sleep(10); CheckPath(p, recursive, enumeratedChild, retry + 1); return; }',
  '      throw;',
  '    }',
  '    if ((attrs & FileAttributes.ReparsePoint) != 0) throw new IOException("Reparse point forbidden: " + p);',
  '    if (recursive && (attrs & FileAttributes.Directory) != 0) {',
  '      string[] entries;',
  '      try { entries = Directory.GetFileSystemEntries(p); }',
  '      catch (Exception ex) {',
  '        if (enumeratedChild && IsVanished(ex)) return;',
  '        if (enumeratedChild && retry < 3 && IsDenied(ex)) { Thread.Sleep(10); CheckPath(p, recursive, enumeratedChild, retry + 1); return; }',
  '        throw;',
  '      }',
  '      for (int i = 0; i < entries.Length; i++) CheckPath(entries[i], true, true, 0);',
  '    }',
  '  }',
  '  static void CheckRoots(string[] roots) {',
  '    for (int i = 0; i < roots.Length; i++) {',
  '      string current = roots[i];',
  '      while (!string.IsNullOrEmpty(current)) {',
  '        CheckPath(current, false, false, 0);',
  '        current = Path.GetDirectoryName(current);',
  '      }',
  '      CheckPath(roots[i], true, false, 0);',
  '    }',
  '  }',
  '  static string Clean(string s) {',
  '    if (s == null) return "";',
  '    return s.Replace((char)13, (char)32).Replace((char)10, (char)32).Replace((char)9, (char)32);',
  '  }',
  '  public static void Run() {',
  '    Console.InputEncoding = new UTF8Encoding(false);',
  '    Console.OutputEncoding = new UTF8Encoding(false);',
  '    Console.Out.WriteLine("READY");',
  '    Console.Out.Flush();',
  '    string line;',
  '    while ((line = Console.In.ReadLine()) != null) {',
  '      if (line.Length == 0) continue;',
  '      try {',
  '        string[] parts = line.Split((char)9);',
  '        if (parts[0] == "R") {',
  '          string[] roots = new string[parts.Length - 1];',
  '          for (int i = 1; i < parts.Length; i++) roots[i - 1] = Encoding.UTF8.GetString(Convert.FromBase64String(parts[i]));',
  '          CheckRoots(roots);',
  '          Console.Out.WriteLine("OK");',
  '        } else if (parts[0] == "P" && parts.Length == 2) {',
  '          int pid = int.Parse(parts[1], CultureInfo.InvariantCulture);',
  '          using (var p = Process.GetProcessById(pid)) {',
  '            p.Refresh();',
  '            var start = p.StartTime.ToUniversalTime();',
  '            double cpu = p.TotalProcessorTime.TotalSeconds;',
  '            long mem = p.WorkingSet64;',
  '            double up = (DateTime.UtcNow - start).TotalSeconds;',
  '            if (up < 0) up = 0;',
  '            Console.Out.WriteLine("PROC" + (char)9 + p.Id.ToString(CultureInfo.InvariantCulture) + (char)9 + cpu.ToString("R", CultureInfo.InvariantCulture) + (char)9 + mem.ToString(CultureInfo.InvariantCulture) + (char)9 + start.Ticks.ToString(CultureInfo.InvariantCulture) + (char)9 + up.ToString("R", CultureInfo.InvariantCulture));',
  '          }',
  '        } else if (parts[0] == "T" && parts.Length == 2) {',
  '          Console.Out.WriteLine(Tree(int.Parse(parts[1], CultureInfo.InvariantCulture)));',
  '        } else {',
  '          Console.Out.WriteLine("ERR" + (char)9 + "Unknown probe request");',
  '        }',
  '      } catch (Exception ex) {',
  '        var inner = ex.InnerException ?? ex;',
  '        Console.Out.WriteLine("ERR" + (char)9 + Clean(inner.Message));',
  '      }',
  '      Console.Out.Flush();',
  '    }',
  '  }',
  '}',
].join('\n');

const PROBE_SCRIPT = `$ErrorActionPreference = 'Stop'\n$code = @'\n${PROBE_CSHARP}\n'@\nAdd-Type -TypeDefinition $code -Language CSharp\n[SeedHostWinProbe]::Run()\n`;

const IDLE_SHUTDOWN_MS = 20_000;

interface WorkerState {
  child: ChildProcessWithoutNullStreams;
  rl: Interface;
  ready: Promise<void>;
  closed: boolean;
  systemRoot: string;
}

let worker: WorkerState | null = null;
let queue: Promise<void> = Promise.resolve();
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let activeRequests = 0;

function setStreamRef(stream: unknown, ref: boolean): void {
  const handle = (stream as { _handle?: { ref?: () => void; unref?: () => void } } | null)?._handle;
  if (ref) handle?.ref?.();
  else handle?.unref?.();
}

function setWorkerRef(target: WorkerState | null, ref: boolean): void {
  if (!target) return;
  try {
    if (ref) target.child.ref();
    else target.child.unref();
  } catch { /* ignore */ }
  setStreamRef(target.child.stdin, ref);
  setStreamRef(target.child.stdout, ref);
  setStreamRef(target.child.stderr, ref);
}

function clearIdle(): void {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
}

function scheduleIdle(): void {
  clearIdle();
  idleTimer = setTimeout(() => { closeWindowsProbe(); }, IDLE_SHUTDOWN_MS);
  idleTimer.unref();
}

function teardown(target: WorkerState | null): void {
  if (!target) return;
  target.closed = true;
  if (worker === target) worker = null;
  clearIdle();
  try { target.rl.close(); } catch { /* ignore */ }
  try { target.child.stdin.end(); } catch { /* ignore */ }
  try { if (target.child.exitCode === null && target.child.signalCode === null) target.child.kill(); } catch { /* ignore */ }
}

export function closeWindowsProbe(): void {
  teardown(worker);
}

function getWorker(systemRoot?: string): WorkerState {
  const root = systemRoot ?? process.env.SystemRoot;
  const exe = windowsPowerShellPath(root);
  if (worker && !worker.closed && worker.systemRoot === exe && worker.child.exitCode === null && worker.child.signalCode === null) {
    return worker;
  }
  teardown(worker);
  const encoded = Buffer.from(PROBE_SCRIPT, 'utf16le').toString('base64');
  const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderrTail = '';
  child.stderr.on('data', (chunk: Buffer) => { stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2048); });
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const state: WorkerState = { child, rl, ready: Promise.resolve(), closed: false, systemRoot: exe };
  setWorkerRef(state, activeRequests > 0);
  state.ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      teardown(state);
      reject(new Error('Windows probe worker startup timed out'));
    }, 15_000);
    timer.unref();
    const onLine = (line: string) => {
      if (line.trim() === 'READY') {
        cleanup();
        resolve();
      } else {
        cleanup();
        teardown(state);
        reject(new Error(`Unexpected Windows probe startup output: ${line.slice(0, 120)}`));
      }
    };
    const onFail = (err?: Error) => {
      cleanup();
      teardown(state);
      reject(new Error(`Windows probe worker failed to start${err ? ': ' + err.message : ''}${stderrTail ? ' (' + stderrTail.slice(0, 200) + ')' : ''}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      rl.off('line', onLine);
      child.off('error', onFail);
      child.off('exit', onFail);
    };
    rl.once('line', onLine);
    child.once('error', onFail);
    child.once('exit', () => onFail());
  });
  child.once('exit', () => { state.closed = true; if (worker === state) worker = null; });
  child.stdin.on('error', () => { teardown(state); });
  worker = state;
  return state;
}

function sendRequest(line: string, timeoutMs: number, systemRoot?: string): Promise<string> {
  const run = async (): Promise<string> => {
    clearIdle();
    activeRequests += 1;
    let current: WorkerState | null = null;
    try {
      current = getWorker(systemRoot);
      setWorkerRef(current, true);
      await current.ready;
      if (current.closed || current.child.exitCode !== null || !current.child.stdin.writable) {
        teardown(current);
        throw new Error('Windows probe worker unavailable');
      }
      return await new Promise<string>((resolve, reject) => {
        const target = current!;
        const timer = setTimeout(() => {
          cleanup();
          teardown(target);
          reject(new Error(`Windows probe timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        const onLine = (reply: string) => {
          cleanup();
          scheduleIdle();
          resolve(reply);
        };
        const onClose = () => {
          cleanup();
          teardown(target);
          reject(new Error('Windows probe worker closed unexpectedly'));
        };
        const cleanup = () => {
          clearTimeout(timer);
          target.rl.off('line', onLine);
          target.rl.off('close', onClose);
          target.child.off('exit', onClose);
          target.child.off('error', onClose);
        };
        target.rl.once('line', onLine);
        target.rl.once('close', onClose);
        target.child.once('exit', onClose);
        target.child.once('error', onClose);
        target.child.stdin.write(line + '\n');
      });
    } finally {
      activeRequests = Math.max(0, activeRequests - 1);
      if (activeRequests === 0) setWorkerRef(current ?? worker, false);
    }
  };
  const next = queue.then(run, run);
  queue = next.then(() => undefined, () => undefined);
  return next;
}

/** Pre-warm the Windows probe worker asynchronously so first Start/Stop pays zero startup cost. */
export function warmWindowsProbe(systemRoot?: string): void {
  if (process.platform !== 'win32') return;
  try {
    const w = getWorker(systemRoot);
    void w.ready.then(() => scheduleIdle(), () => undefined);
  } catch { /* Fail closed when a real check runs. */ }
}

export async function checkWindowsRoots(absoluteRoots: string[], timeoutMs = 120_000, systemRoot?: string): Promise<void> {
  if (process.platform !== 'win32') return;
  if (!absoluteRoots.length) return;
  const encoded = absoluteRoots.map((root) => Buffer.from(root, 'utf8').toString('base64'));
  const reply = await sendRequest(`R\t${encoded.join('\t')}`, timeoutMs, systemRoot);
  if (reply === 'OK') return;
  if (reply.startsWith('ERR\t')) throw new Error(reply.slice(4));
  throw new Error('Unexpected Windows reparse-point probe reply');
}

export async function readWindowsProcess(pid: number, systemRoot?: string, timeoutMs = 4_000): Promise<WindowsProcessReading> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
    throw new Error('Invalid server PID');
  }
  const reply = await sendRequest(`P\t${pid}`, timeoutMs, systemRoot);
  if (reply.startsWith('ERR\t')) throw new Error(reply.slice(4));
  const parts = reply.split('\t');
  if (parts[0] !== 'PROC' || parts.length !== 6) throw new Error('Invalid process metrics reading');
  const reading: WindowsProcessReading = {
    pid: Number(parts[1]),
    cpuSeconds: Number(parts[2]),
    memoryBytes: Number(parts[3]),
    identity: parts[4]!,
    uptimeSeconds: Number(parts[5]),
  };
  if (reading.pid !== pid || ![reading.cpuSeconds, reading.memoryBytes, reading.uptimeSeconds]
    .every(number => typeof number === 'number' && Number.isFinite(number) && number >= 0)
    || !Number.isSafeInteger(reading.memoryBytes) || !reading.identity) {
    throw new Error('Invalid process metrics reading');
  }
  return reading;
}

/** The server process and its child processes (root first, at most 64), measured in one probe round trip. */
export async function readWindowsProcessTree(pid: number, systemRoot?: string, timeoutMs = 4_000): Promise<WindowsProcessReading[]> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
    throw new Error('Invalid server PID');
  }
  const reply = await sendRequest(`T\t${pid}`, timeoutMs, systemRoot);
  if (reply.startsWith('ERR\t')) throw new Error(reply.slice(4));
  const parts = reply.split('\t');
  if (parts[0] !== 'TREE' || parts.length < 6 || (parts.length - 1) % 5 !== 0) throw new Error('Invalid process metrics reading');
  const readings: WindowsProcessReading[] = [];
  for (let index = 1; index < parts.length; index += 5) {
    const reading: WindowsProcessReading = {
      pid: Number(parts[index]), cpuSeconds: Number(parts[index + 1]), memoryBytes: Number(parts[index + 2]),
      identity: parts[index + 3]!, uptimeSeconds: Number(parts[index + 4]),
    };
    if (!Number.isSafeInteger(reading.pid) || ![reading.cpuSeconds, reading.memoryBytes, reading.uptimeSeconds]
      .every(number => typeof number === 'number' && Number.isFinite(number) && number >= 0)
      || !Number.isSafeInteger(reading.memoryBytes) || !reading.identity) {
      throw new Error('Invalid process metrics reading');
    }
    readings.push(reading);
  }
  if (readings[0]!.pid !== pid) throw new Error('Invalid process metrics reading');
  return readings;
}
