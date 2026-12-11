/** Times the steps of a long action (Start, Stop) and describes them in one plain line for the app log. */
export class PhaseTimer {
  private readonly started: number;
  private readonly phases = new Map<string, number>();

  constructor(private readonly now: () => number = () => performance.now()) {
    this.started = now();
  }

  /** Run one step and add its time under `label` (failures are timed too and pass through unchanged). */
  async phase<T>(label: string, work: () => Promise<T>): Promise<T> {
    const began = this.now();
    try { return await work(); }
    finally { this.phases.set(label, (this.phases.get(label) ?? 0) + this.now() - began); }
  }

  /** Start timing a step that is not a single call; the returned function ends it (calling it again does nothing). */
  begin(label: string): () => void {
    const began = this.now();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.phases.set(label, (this.phases.get(label) ?? 0) + this.now() - began);
    };
  }

  /** Milliseconds per step so far, in the order the steps first ran. */
  get timings(): Array<{ label: string; ms: number }> {
    return [...this.phases].map(([label, ms]) => ({ label, ms }));
  }

  get elapsedMs(): number { return this.now() - this.started; }

  /** "Stopped in 9.4 s: Minecraft saved in 2.1 s, safety copy 6.8 s, other steps 0.5 s." */
  summary(verb: string): string {
    const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
    const total = this.elapsedMs;
    const parts = this.timings.map(({ label, ms }) => `${label} ${seconds(ms)}`);
    const other = total - this.timings.reduce((sum, { ms }) => sum + ms, 0);
    if (other >= 50) parts.push(`other steps ${seconds(other)}`);
    return `${verb} in ${seconds(total)}${parts.length ? `: ${parts.join(', ')}` : ''}.`;
  }
}
