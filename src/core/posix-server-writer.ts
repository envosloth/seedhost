import { constants } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const MAX_BYTES = 262_144;
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

function isLinkError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ELOOP' || code === 'ENOTDIR';
}

/**
 * Walk every path component from `/` down to `directory` with O_DIRECTORY | O_NOFOLLOW.
 * On Linux, each step opens through `/proc/self/fd/<parentFd>/<part>`, returning a handle
 * pinned to the verified directory inode so concurrent directory symlink swaps can never
 * redirect reads, backups, staging writes, or atomic renames outside the directory.
 */
async function openPinnedDirectory(directory: string): Promise<{ handle: FileHandle | null; base: string }> {
  const resolved = path.resolve(directory);
  const root = path.parse(resolved).root;
  const parts = resolved.slice(root.length).split(path.sep).filter(Boolean);
  const dirFlags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);

  if (process.platform === 'linux') {
    let current = await open(root, dirFlags);
    try {
      for (const part of parts) {
        let next: FileHandle;
        try {
          next = await open(`/proc/self/fd/${current.fd}/${part}`, dirFlags);
        } catch (error) {
          if (isLinkError(error)) throw new Error('Links/junctions or nonordinary paths refused');
          throw error;
        }
        await current.close();
        current = next;
      }
      const fdPath = `/proc/self/fd/${current.fd}`;
      const actual = await realpath(fdPath);
      if (actual !== resolved) throw new Error('Directory/file identity changed; refresh');
      return { handle: current, base: fdPath };
    } catch (error) {
      await current.close().catch(() => undefined);
      throw error;
    }
  }

  // Non-Linux POSIX fallback (e.g. macOS): walk components without following symlinks.
  let walked = root;
  for (const part of parts) {
    walked = path.join(walked, part);
    const st = await lstat(walked);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Links/junctions or nonordinary paths refused');
  }
  if ((await realpath(resolved)) !== resolved) throw new Error('Directory/file identity changed; refresh');
  const handle = await open(resolved, dirFlags).catch(() => null);
  return { handle, base: resolved };
}

/**
 * Atomic, hash-checked, backup-preserving, symlink-refusing server text write for POSIX platforms.
 */
export async function posixServerWrite(
  file: string,
  text: string,
  expectedHash: string,
  backup: string,
  stage: string,
): Promise<void> {
  const parent = path.dirname(file);
  const fileName = path.basename(file);
  const backupName = path.basename(backup);
  const stageName = path.basename(stage);

  if (
    path.dirname(backup) !== parent ||
    path.dirname(stage) !== parent ||
    !backupName.startsWith('.seedhost-backup-') ||
    !stageName.startsWith('.seedhost-edit-') ||
    fileName.toLowerCase().startsWith('.seedhost') ||
    backup === stage
  ) {
    throw new Error('Backup/stage destination must stay in the leased directory');
  }

  const nextBytes = Buffer.from(text, 'utf8');
  if (nextBytes.length > MAX_BYTES) throw new Error('Server text too large');

  const { handle: dirHandle, base } = await openPinnedDirectory(parent);
  const targetPath = path.join(base, fileName);
  const backupPath = path.join(base, backupName);
  const stagePath = path.join(base, stageName);
  let stageCreated = false;

  try {
    let targetHandle: FileHandle;
    try {
      targetHandle = await open(targetPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      if (isLinkError(error)) throw new Error('Links/junctions or nonordinary paths refused');
      throw error;
    }

    let original: Buffer;
    let targetDev: number;
    let targetIno: number;
    let targetSize: number;
    let targetMtimeMs: number;
    let targetMode: number;
    try {
      const st = await targetHandle.stat();
      if (!st.isFile()) throw new Error('Links/junctions or nonordinary paths refused');
      if (st.nlink !== 1) throw new Error('Hard-linked server files refused');
      if (st.size > MAX_BYTES) throw new Error('File too large');
      const buf = Buffer.alloc(MAX_BYTES + 1);
      const { bytesRead } = await targetHandle.read(buf, 0, buf.length, 0);
      if (bytesRead > MAX_BYTES || bytesRead !== st.size) throw new Error('Server file changed. Refresh before saving.');
      original = buf.subarray(0, bytesRead);
      targetDev = st.dev;
      targetIno = st.ino;
      targetSize = st.size;
      targetMtimeMs = st.mtimeMs;
      targetMode = st.mode & 0o666 || 0o644;
    } finally {
      await targetHandle.close();
    }

    if (sha256(original) !== expectedHash) {
      throw new Error('Server file changed. Refresh before saving.');
    }

    const createFlags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0);

    // 1. Write durable byte-exact backup copy inside the pinned directory.
    const backupHandle = await open(backupPath, createFlags, 0o600);
    try {
      await backupHandle.writeFile(original);
      await backupHandle.sync();
    } finally {
      await backupHandle.close();
    }

    // 2. Write durable staged replacement inside the pinned directory.
    const stageHandle = await open(stagePath, createFlags, targetMode);
    stageCreated = true;
    try {
      await stageHandle.writeFile(nextBytes);
      await stageHandle.sync();
    } finally {
      await stageHandle.close();
    }

    // 3. Re-verify directory path and target identity right before atomic publication.
    if (process.platform === 'linux') {
      if ((await realpath(base)) !== parent || (await realpath(parent)) !== parent) {
        throw new Error('Directory/file identity changed; refresh');
      }
    } else if ((await realpath(parent)) !== parent) {
      throw new Error('Directory/file identity changed; refresh');
    }

    const beforeRename = await lstat(targetPath);
    if (
      beforeRename.isSymbolicLink() ||
      !beforeRename.isFile() ||
      beforeRename.nlink !== 1 ||
      beforeRename.dev !== targetDev ||
      beforeRename.ino !== targetIno ||
      beforeRename.size !== targetSize ||
      beforeRename.mtimeMs !== targetMtimeMs
    ) {
      throw new Error('Server file changed. Refresh before saving.');
    }

    // 4. Atomically publish staged file onto target inside the pinned directory inode.
    await rename(stagePath, targetPath);
    stageCreated = false;

    if (dirHandle) await dirHandle.sync().catch(() => undefined);
  } catch (error) {
    if (stageCreated) await unlink(stagePath).catch(() => undefined);
    throw error;
  } finally {
    if (dirHandle) await dirHandle.close().catch(() => undefined);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[0-9]{1,20}:[0-9]{1,20}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

async function readVerifiedEvidence(filePath: string, expectedId: string, expectedHash: string, allowMissing = false): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
    throw new Error('Recovery evidence open failed; evidence retained');
  }
  try {
    const st = await handle.stat({ bigint: true });
    if (!st.isFile() || st.nlink !== 1n || Number(st.size) > MAX_BYTES) {
      throw new Error('Recovery file is not ordinary; evidence retained');
    }
    const id = `${st.dev}:${st.ino}`;
    if (id !== expectedId) throw new Error('Recovery file identity changed; evidence retained');
    const size = Number(st.size);
    const buf = Buffer.alloc(size);
    let readTotal = 0;
    while (readTotal < size) {
      const { bytesRead } = await handle.read(buf, readTotal, size - readTotal, readTotal);
      if (!bytesRead) break;
      readTotal += bytesRead;
    }
    if (readTotal !== size || sha256(buf) !== expectedHash) {
      throw new Error('Recovery file hash changed; evidence retained');
    }
    return true;
  } finally {
    await handle.close();
  }
}

/**
 * Recover an interrupted `seedhost-save-v1` journal on POSIX platforms (also testable cross-platform).
 * Never overwrites an ambiguous or rival target; verifies device:inode and SHA-256 of every evidence file.
 */
export async function posixServerRecover(journal: string): Promise<void> {
  const parent = path.dirname(journal);
  const journalName = path.basename(journal);
  if (!journalName.startsWith('.seedhost-transaction-') || !journalName.endsWith('.journal')) {
    throw new Error('Recovery journal name invalid');
  }
  const nonce = journalName.slice('.seedhost-transaction-'.length, -'.journal'.length);
  if (!UUID_RE.test(nonce)) throw new Error('Recovery journal nonce invalid');

  const jHandle = await open(journal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let rawJournal: string;
  try {
    const jStat = await jHandle.stat();
    if (!jStat.isFile() || jStat.nlink !== 1 || jStat.size > MAX_BYTES) {
      throw new Error('Recovery journal is not ordinary; evidence retained');
    }
    rawJournal = (await jHandle.readFile()).toString('utf8');
  } finally {
    await jHandle.close();
  }

  const lines = rawJournal.split(/\r?\n/);
  if (lines.length !== 9 || lines[0] !== 'seedhost-save-v1') {
    throw new Error('Recovery journal malformed; evidence retained');
  }
  for (let i = 4; i < 8; i++) {
    const ok = i % 2 === 0 ? ID_RE.test(lines[i]!) : HASH_RE.test(lines[i]!);
    if (!ok) throw new Error('Recovery metadata malformed; evidence retained');
  }

  const decode = (s: string) => Buffer.from(s, 'base64').toString('utf8');
  const target = decode(lines[1]!);
  const backup = decode(lines[2]!);
  const stage = decode(lines[3]!);
  const [origId, origHash, stageId, stageHash] = [lines[4]!, lines[5]!, lines[6]!, lines[7]!];

  if (
    path.basename(backup) !== `.seedhost-backup-${nonce}.bak` ||
    path.basename(stage) !== `.seedhost-edit-${nonce}.tmp` ||
    path.basename(target).toLowerCase().startsWith('.seedhost')
  ) {
    throw new Error('Recovery names invalid; evidence retained');
  }
  for (const candidate of [target, backup, stage]) {
    if (path.dirname(candidate) !== parent || path.resolve(candidate) !== candidate) {
      throw new Error('Recovery paths invalid; evidence retained');
    }
  }

  let targetExists = true;
  let targetId = '';
  let targetHash = '';
  try {
    const tHandle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const st = await tHandle.stat({ bigint: true });
      if (!st.isFile() || st.nlink !== 1n || Number(st.size) > MAX_BYTES) {
        throw new Error('Recovery target is not ordinary; evidence retained');
      }
      targetId = `${st.dev}:${st.ino}`;
      targetHash = sha256(await tHandle.readFile());
    } finally {
      await tHandle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') targetExists = false;
    else throw error;
  }

  if (!targetExists) {
    // Interrupted after original moved to backup and before stage published: restore verified original.
    await readVerifiedEvidence(backup, origId, origHash, false);
    await readVerifiedEvidence(stage, stageId, stageHash, false);
    await rename(backup, target);
    await unlink(stage);
    await unlink(journal);
    return;
  }

  if (targetId === origId && targetHash === origHash) {
    // Original is still in place: clean up verified stage (if present) and journal.
    const hasStage = await readVerifiedEvidence(stage, stageId, stageHash, true);
    if (hasStage) await unlink(stage);
    await unlink(journal);
    return;
  }

  if (targetId === stageId && targetHash === stageHash) {
    // New staged file was already published: verify backup and clean up journal.
    await readVerifiedEvidence(backup, origId, origHash, false);
    await unlink(journal);
    return;
  }

  throw new Error('Recovery target identity/hash ambiguous; evidence retained');
}
