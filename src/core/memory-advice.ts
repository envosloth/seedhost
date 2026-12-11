/**
 * How much memory (Java heap) to give a Minecraft server on this PC: a narrow recommended range from the PC's total
 * and free memory, the server type, how many mods/plugins it loads (and how big they are), max players and view
 * distance. Pure: the caller reads the inputs.
 */
export interface MemoryAdviceInput {
  totalMiB: number | null;
  freeMiB: number | null;
  loader: string | null;
  modCount: number;
  modBytes: number;
  maxPlayers: number | null;
  viewDistance: number | null;
}

export interface MemoryAdvice {
  low: number;
  high: number;
  ideal: number;
  /** Why, in a few plain words: "Fabric with 24 mods, 10 players, view distance 12". */
  reason: string;
  /** A short warning when this PC can't give the ideal amount, or too little is free right now; otherwise null. */
  note: string | null;
}

const STEP = 512;
const LOADER_NAMES: Record<string, string> = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt', paper: 'Paper', purpur: 'Purpur', forge: 'Forge', neoforge: 'NeoForge' };
const gb = (mib: number) => mib % 1024 === 0 ? String(mib / 1024) : (mib / 1024).toFixed(1);
const whole = (value: number | null, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export function adviseMemory(input: MemoryAdviceInput): MemoryAdvice | null {
  const total = input.totalMiB;
  if (typeof total !== 'number' || !Number.isFinite(total) || total < 1024 + STEP) return null;
  const loader = typeof input.loader === 'string' && LOADER_NAMES[input.loader] ? input.loader : 'vanilla';
  const heavy = loader === 'forge' || loader === 'neoforge';
  const plugins = loader === 'paper' || loader === 'purpur';
  const mods = whole(input.modCount, 0, 0, 5000);
  const modMiB = Math.max(0, Number.isFinite(input.modBytes) ? input.modBytes : 0) / 1048576;
  const players = whole(input.maxPlayers, 20, 1, 200);
  const view = whole(input.viewDistance, 10, 2, 32);
  // The server itself, then each mod (Forge-style mods weigh more), the mods' code, and the chunks each player keeps
  // loaded (grows with the square of the view distance). Calibrated so 200 Forge mods ask about 9 GB and a vanilla
  // world for 20 players about 3 GB, in line with common modpack and hosting guidance.
  const raw = (heavy ? 3072 : 2048) + mods * (heavy ? 24 : 16) + modMiB * 1.5 + players * 48 * (view / 10) ** 2;
  const ideal = Math.max(1024, Math.round(raw / STEP) * STEP);
  // Leave this PC enough for Windows and a game of its own: at most 60 % of it, and never less than 2 GB left over.
  const cap = Math.max(1024, Math.min(Math.floor(total * 0.6 / STEP) * STEP, Math.floor((total - 2048) / STEP) * STEP));
  let low: number, high: number;
  const notes: string[] = [];
  if (ideal > cap) {
    high = cap; low = Math.max(1024, cap - 1024);
    notes.push(`Ideal is about ${gb(ideal)} GB, more than this PC can spare.`);
  } else {
    high = Math.min(ideal + 1024, cap);
    low = Math.max(1024, ideal - STEP);
    if (high - low < STEP) low = Math.max(1024, high - STEP);
  }
  if (low > high) low = high;
  const free = input.freeMiB;
  if (typeof free === 'number' && Number.isFinite(free) && free >= 0 && free < high) {
    notes.push(`Only ${gb(Math.floor(free / STEP) * STEP)} GB is free right now; close other programs first.`);
  }
  const name = LOADER_NAMES[loader]!;
  const what = mods ? `${name} with ${mods} ${plugins ? 'plugin' : 'mod'}${mods === 1 ? '' : 's'}` : name;
  return { low, high, ideal: Math.min(ideal, high), reason: `${what}, ${players} player${players === 1 ? '' : 's'}, view distance ${view}`, note: notes.length ? notes.join(' ') : null };
}
