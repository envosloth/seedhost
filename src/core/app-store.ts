import { saveAdmission, type AdmissionJournal } from './recovery-journal.js';

export type AdmissionWriter = (root: string, journal: AdmissionJournal) => Promise<void>;

/**
 * Serializes asynchronous admission-journal writes per `serverId` in strict FIFO order so
 * a slow earlier phase write can never overwrite a newer phase on disk.
 */
export class AdmissionWriteQueue {
  private readonly tails = new Map<string, Promise<void>>();

  constructor(private readonly writer: AdmissionWriter = saveAdmission) {}

  enqueue(root: string, journal: AdmissionJournal): Promise<void> {
    const serverId = journal.serverId;
    const snapshot: AdmissionJournal = {
      ...journal,
      revision: { ...journal.revision },
    };
    const previous = this.tails.get(serverId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.writer(root, snapshot));
    const settled = next.then(() => undefined, () => undefined);
    this.tails.set(serverId, settled);
    void settled.finally(() => {
      if (this.tails.get(serverId) === settled) this.tails.delete(serverId);
    });
    return next;
  }

  async flush(serverId?: string): Promise<void> {
    if (serverId !== undefined) {
      await (this.tails.get(serverId) ?? Promise.resolve());
      return;
    }
    while (this.tails.size > 0) {
      await Promise.all([...this.tails.values()]);
    }
  }
}
