import { EventEmitter } from 'node:events';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { isJvmHousekeepingLine } from './crash-reports.js';

const MAX_LINE_BYTES = 32 * 1024;

/**
 * Streaming line splitter that splits on `\r\n`, `\n`, and standalone `\r` while strictly capping
 * buffered/emitted line length at 32 KiB UTF-8 bytes so runaway output can never OOM the app.
 */
function attachBoundedLineReader(stream: Readable, onLine: (line: string) => void): void {
  const chunks: Buffer[] = [];
  let bufferedBytes = 0;
  let lastWasCr = false;

  const flushLine = () => {
    if (bufferedBytes === 0) {
      chunks.length = 0;
      return;
    }
    const line = (chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, bufferedBytes)).toString('utf8');
    chunks.length = 0;
    bufferedBytes = 0;
    onLine(line);
  };

  const pushSlice = (buf: Buffer, start: number, end: number) => {
    if (end <= start || bufferedBytes >= MAX_LINE_BYTES) return;
    const take = Math.min(end - start, MAX_LINE_BYTES - bufferedBytes);
    chunks.push(Buffer.from(buf.subarray(start, start + take)));
    bufferedBytes += take;
  };

  stream.on('data', (raw: Buffer | string) => {
    const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      const byte = buf[i]!;
      if (lastWasCr) {
        lastWasCr = false;
        if (byte === 0x0a) { // second byte of \r\n
          start = i + 1;
          continue;
        }
      }
      if (byte === 0x0a || byte === 0x0d) {
        pushSlice(buf, start, i);
        flushLine();
        start = i + 1;
        lastWasCr = byte === 0x0d;
      }
    }
    if (start < buf.length) pushSlice(buf, start, buf.length);
  });

  stream.on('end', () => {
    lastWasCr = false;
    flushLine();
  });
}

/** Terminate a process and any child/detached grandchild processes it spawned. */
async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, timeout: 5_000 }, () => resolve());
    });
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    return;
  }
  // On POSIX, collect descendants via /proc (Linux) or pgrep (macOS/BSD) so detached grandchildren are killed too.
  const targets = new Set<number>([pid]);
  if (process.platform === 'linux') {
    const entries = await readdir('/proc').catch(() => [] as string[]);
    const children = new Map<number, number[]>();
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue;
      const p = Number(name);
      try {
        const { readFile } = await import('node:fs/promises');
        const stat = await readFile(`/proc/${p}/stat`, 'utf8');
        const end = stat.lastIndexOf(')');
        const ppid = Number(stat.slice(end + 1).trim().split(/\s+/)[1]);
        if (Number.isInteger(ppid) && ppid > 0) {
          const list = children.get(ppid) ?? [];
          list.push(p);
          children.set(ppid, list);
        }
      } catch { /* process exited */ }
    }
    const queue = [pid];
    while (queue.length) {
      const cur = queue.pop()!;
      for (const childPid of children.get(cur) ?? []) {
        if (!targets.has(childPid)) { targets.add(childPid); queue.push(childPid); }
      }
    }
  } else {
    const findChildren = (parentPid: number) => new Promise<number[]>((resolve) => {
      execFile('pgrep', ['-P', String(parentPid)], { shell: false, timeout: 2_000 }, (_err, stdout) => {
        resolve((stdout ?? '').split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0));
      });
    });
    const queue = [pid];
    while (queue.length) {
      const cur = queue.pop()!;
      for (const childPid of await findChildren(cur)) {
        if (!targets.has(childPid)) { targets.add(childPid); queue.push(childPid); }
      }
    }
  }
  for (const target of [...targets].reverse()) {
    try { process.kill(target, 'SIGKILL'); } catch { /* already gone */ }
  }
}

export type ServerProcessState = 'offline' | 'starting' | 'running' | 'stopping' | 'failed';

export interface ServerProcessProfile {
  executable: string;
  args: string[];
  cwd: string;
  readyPattern?: string;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
}

interface LaunchContext {
  child?: ChildProcessWithoutNullStreams;
  closed: Promise<void>;
  stopSent?: boolean;
  shutdownError?: string;
  forceRequested: boolean;
  consoleError?: Error;
}

async function waitForClose(closed: Promise<void>, timeoutMs: number, timeoutMessage: () => string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([closed, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(timeoutMessage())), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

export class ServerProcess extends EventEmitter {
  private currentState: ServerProcessState = 'offline';
  private launch?: LaunchContext;
  private readonly profile: ServerProcessProfile;

  private get child(): ChildProcessWithoutNullStreams | undefined {
    return this.launch?.child;
  }

  constructor(profile: ServerProcessProfile) {
    super();
    for (const key of ['startTimeoutMs', 'stopTimeoutMs'] as const) {
      const value = profile[key];
      if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 2_147_483_647)) {
        throw new Error(`${key} must be an integer between 1 and 2147483647 ms`);
      }
    }
    if (profile.readyPattern !== undefined && (typeof profile.readyPattern !== 'string' || profile.readyPattern.length === 0)) {
      throw new Error('readyPattern must be a nonempty literal string');
    }
    this.profile = { ...profile, args: [...profile.args] };
  }

  get state(): ServerProcessState {
    return this.currentState;
  }

  get pid(): number | undefined {
    const child = this.child;
    return child && child.exitCode === null && child.signalCode === null ? child.pid : undefined;
  }

  /** Resolves once the current launch's process has exited and its output has closed (at once when nothing ran). */
  whenClosed(): Promise<void> {
    return this.launch?.closed ?? Promise.resolve();
  }

  private setState(state: ServerProcessState, launch: LaunchContext): void {
    if (this.launch !== launch || this.currentState === state) return;
    this.currentState = state;
    this.emit('state', state);
  }

  sendCommand(command: string): void {
    if (typeof command !== 'string' || /[\r\n]/.test(command)) {
      throw new Error('Console command must be a single line without newline characters');
    }
    if (Buffer.byteLength(command, 'utf8') > 1024) {
      throw new Error('Console command is too long (maximum 1024 UTF-8 bytes)');
    }
    const child = this.child;
    if (this.currentState !== 'running' || !child || !child.stdin.writable) {
      throw new Error('Server is not running with a writable console');
    }
    child.stdin.write(`${command}\n`);
  }

  async stop(): Promise<void> {
    const launch = this.launch;
    const child = launch?.child;
    if (!launch || !child) return;
    this.setState('stopping', launch);
    if (!launch.stopSent && !launch.forceRequested) {
      launch.stopSent = true;
      child.stdin.write('stop\n');
    }
    await waitForClose(launch.closed, this.profile.stopTimeoutMs ?? 30_000, () =>
      `${launch.shutdownError ? 'Minecraft reported an error during shutdown. ' : ''}Graceful stop timed out; child is still owned. Explicit force-stop risks data loss.`);
    if (launch.consoleError) {
      this.setState('failed', launch);
      throw new Error(`Server console write failed during graceful stop: ${launch.consoleError.message}; save completion is unconfirmed.`, {
        cause: launch.consoleError,
      });
    }
    if (child.exitCode !== 0 || child.signalCode !== null) {
      this.setState('failed', launch);
      throw new Error(`Server exited abnormally during graceful stop (code ${child.exitCode}, signal ${child.signalCode}); save completion is unconfirmed.`);
    }
    if (launch.forceRequested || launch.shutdownError) {
      this.setState('failed', launch);
      throw new Error(`${launch.shutdownError ?? 'Server was force-stopped'}; save completion is unconfirmed.`);
    }
  }

  async forceStop(): Promise<void> {
    const launch = this.launch;
    const child = launch?.child;
    if (!launch || !child) return;
    if (!launch.forceRequested) {
      launch.forceRequested = true;
      this.setState('stopping', launch);
      if (child.exitCode === null && child.signalCode === null && !child.kill('SIGKILL')) {
        // On Windows, a child that just exited in the kernel closes its pipes (triggering stdin EOF)
        // before libuv posts the 'exit' event, making TerminateProcess return false for an already-exiting
        // process. Treat ESRCH or an immediately arriving close as already exited; fail if still alive.
        let stillAlive = true;
        if (child.pid !== undefined) {
          try { process.kill(child.pid, 0); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') stillAlive = false; }
        }
        if (stillAlive) {
          const closed = await Promise.race([
            launch.closed.then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
          ]);
          if (!closed) {
            launch.forceRequested = false;
            throw new Error('Could not terminate the owned Java process; save completion is unconfirmed.');
          }
        }
      }
    }
    await waitForClose(launch.closed, 10_000, () => 'Force-stop did not confirm the process and its output closed; save completion is unconfirmed.');
  }

  async start(): Promise<void> {
    if (this.child || this.currentState === 'starting' || this.currentState === 'running' || this.currentState === 'stopping') {
      throw new Error(`Server already has an active launch (${this.currentState})`);
    }
    let resolveClosed!: () => void;
    const launch: LaunchContext = {
      closed: new Promise<void>((resolve) => { resolveClosed = resolve; }),
      forceRequested: false,
    };
    this.launch = launch;
    return new Promise<void>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(this.profile.executable, this.profile.args, {
          cwd: this.profile.cwd,
          shell: false,
          windowsHide: true,
          stdio: 'pipe',
        });
      } catch (error) {
        this.setState('failed', launch);
        reject(error);
        resolveClosed();
        return;
      }
      launch.child = child;
      let ready = false;
      let startupError: Error | undefined;
      let bindReason: string | undefined;
      const startupLines: string[] = [];
      const captureStartupLine = (line: string): void => {
        if (ready) return;
        // The JVM's own AOT/CDS housekeeping (hundreds of lines at exit after a failed start) must not push the
        // server's real error out of the few lines kept for the failure message.
        if (isJvmHousekeepingLine(line)) return;
        const bounded = line.slice(0, 512);
        startupLines.push(bounded);
        if (startupLines.length > 16) startupLines.shift();
        if (/FAILED TO BIND TO PORT|Address already in use|EADDRINUSE/i.test(line)) bindReason = bounded;
      };
      const captureLine = (line: string): void => {
        captureStartupLine(line);
        // Minecraft may log a failed shutdown but still exit with status zero.
        if (launch.stopSent && /(?:^|:\s*)Exception stopping the server[.!]?\s*$/.test(line)) {
          launch.shutdownError = 'Minecraft reported “Exception stopping the server”';
        }
        this.emit('line', line);
      };
      let readinessTimer: ReturnType<typeof setTimeout> | undefined;
      let closeGuardTimer: ReturnType<typeof setTimeout> | undefined;
      let startupRejected = false;
      const settleFailedStartup = () => {
        if (startupRejected || !startupError) return;
        startupRejected = true;
        clearTimeout(readinessTimer);
        clearTimeout(closeGuardTimer);
        if (this.launch === launch) {
          launch.child = undefined;
          this.setState('failed', launch);
        }
        const detail = bindReason
          ? `Configured Minecraft port is unavailable: ${bindReason}. Stop the conflicting process or change the server/gateway port, then retry.`
          : startupLines.length ? `Startup log:\n${startupLines.join('\n')}` : '';
        reject(detail ? new Error(`${startupError.message}. ${detail}`, { cause: startupError }) : startupError);
        resolveClosed();
      };
      const failStartup = (error: Error, terminate: boolean): void => {
        if (ready || startupError) return;
        startupError = error;
        clearTimeout(readinessTimer);
        this.setState('failed', launch);
        if (terminate && this.launch === launch && child.pid !== undefined) {
          const targetPid = child.pid;
          void killProcessTree(targetPid).finally(() => {
            child.stdout.destroy();
            child.stderr.destroy();
            child.stdin.destroy();
          });
          // Bounded fallback in case an inherited pipe keeps 'close' from firing promptly.
          closeGuardTimer = setTimeout(() => {
            child.stdout.destroy();
            child.stderr.destroy();
            child.stdin.destroy();
            settleFailedStartup();
          }, 3_000);
          closeGuardTimer.unref?.();
        }
      };
      child.once('close', () => {
        clearTimeout(readinessTimer);
        clearTimeout(closeGuardTimer);
        if (!ready) failStartup(new Error('Server exited before stdout readiness'), false);
        if (this.launch === launch) {
          launch.child = undefined;
          if (startupError || launch.shutdownError || launch.consoleError) {
            this.setState('failed', launch);
          } else if (this.currentState !== 'failed') {
            this.setState('offline', launch);
          }
        }
        // close, unlike exit, guarantees both output streams have drained their diagnostics.
        if (startupError) {
          settleFailedStartup();
          return;
        }
        resolveClosed();
      });
      const onProcessError = (error: Error): void => {
        if (this.launch !== launch) return;
        if (!ready) failStartup(new Error(`Server process error: ${error.message}`, { cause: error }), true);
        else this.setState('failed', launch);
      };
      child.on('error', onProcessError);
      child.stdin.on('error', (error: Error) => {
        launch.consoleError ??= error;
        onProcessError(error);
      });
      child.once('exit', (code, signal) => {
        if (this.launch !== launch) return;
        if (!ready) failStartup(new Error(`Server exited before stdout readiness (code ${code}, signal ${signal})`), false);
        else if (!launch.forceRequested && (code !== 0 || signal !== null)) this.setState('failed', launch);
      });
      // Publish 'starting' only after the child and its lifecycle handlers exist, so a synchronous
      // listener can deliver stop/force-stop to the real child instead of racing an empty context.
      this.setState('starting', launch);
      readinessTimer = setTimeout(() => {
        failStartup(new Error(`Server stdout readiness timed out after ${this.profile.startTimeoutMs ?? 60_000} ms`), true);
      }, this.profile.startTimeoutMs ?? 60_000);
      attachBoundedLineReader(child.stdout, (line: string) => {
        if (this.launch !== launch) return;
        captureLine(line);
        if (this.launch === launch && !ready && !startupError && this.currentState === 'starting' && line.includes(this.profile.readyPattern ?? 'Done (')) {
          ready = true;
          clearTimeout(readinessTimer);
          this.setState('running', launch);
          resolve();
        }
      });
      attachBoundedLineReader(child.stderr, (line: string) => {
        if (this.launch === launch) captureLine(line);
      });
    });
  }
}
