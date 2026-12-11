/* World-name ideas for the setup guide's "Surprise me" dice: clever, funny Minecraft & meme names
   that actually read like real server names instead of word soup. Edit the lists freely.
   Keep it friendly: nothing hateful, sexual, violent, about tragedies or crimes, and no real person put down.
   Heads of government are left out on purpose: these names ship to everyone who installs the app. */
'use strict';

(() => {
  // Adjectives, modifiers, and possessive subjects that pair naturally with any place/organization in `tails`.
  const heads = [
    // Meme & internet classics
    'Skibidi', 'Sigma', 'Gyatt', 'Rizz', 'Ohio', 'Fanum Tax', 'Mewing', 'Aura Farming', 'Delulu', 'Bussin',
    'Goofy Ahh', 'Sussy', 'Gigachad', 'NPC', 'Main Character', 'Brainrot', 'Crashout', 'Big Chungus',
    'Bing Chilling', 'Grimace Shake', 'Chronically Online', 'Touch Grass', 'Zero Ping', 'High Ping',
    'No Sleep', '3 AM', 'Certified', 'Unemployed', 'Tax-Exempt', 'Low-Budget', 'Slightly Used', 'Overclocked',
    'Turbo', 'Tactical', 'Emergency', 'Suspiciously Normal', 'Unlicensed', 'Unofficial', 'Bootleg', 'Premium',
    'Deluxe', 'Off-Brand', 'Discount', 'Questionable', 'Chaotic', 'Feral', 'Unhinged', 'Cursed', 'Blessed',
    'Secret', 'Underground', 'Suburban', 'Midnight', 'Weekend', 'Speedrun', 'Hardcore', 'AFK', 'Lag-Free',
    'Grief-Proof', 'Chunk-Loaded', 'Chunky', 'Crispy', 'Soggy', 'Spicy', 'Toasted', 'Caffeinated',
    'Sleep-Deprived', 'Overpriced', 'Free-Range', 'Organic', 'Artisanal', 'Microwave', 'Basement',
    // Minecraft-flavored modifiers
    'Redstone', 'Cobblestone', 'Dirt House', 'Netherite', 'Villager', 'Creeper-Free', 'Iron Golem',
    'Ender Dragon', 'Warden', 'Axolotl', 'Wandering Trader', 'Emerald', 'Bedrock', 'Obsidian', 'Mossblock',
    // Italian brainrot & silly characters (possessive so "<Subject>'s <Place>" makes sense)
    'Tralalero’s', 'Sahur’s', 'Ballerina Cappuccina’s', 'Patapim’s', 'Chimpanzini’s',
    'MrBeast’s', 'IShowSpeed’s', 'Kai Cenat’s', 'Gordon Ramsay’s', 'Danny DeVito’s', 'Keanu Reeves’s',
    'Shaq’s', 'Morgan Freeman’s', 'The Rock’s', 'Bob Ross’s', 'Snoop Dogg’s', 'Duke Dennis’s',
    'Jeff Bezos’s', 'Mark Zuckerberg’s', 'Gandalf’s', 'Shrek’s', 'John Pork’s', 'Baby Shark’s',
  ];

  // Places, organizations, hangouts, and funny nouns that complete "<head> <tail>" cleanly.
  const tails = [
    'Pirate Token', 'Mewing Academy', 'Aura Farm', 'Rizz Dimension', 'Toilet Empire', 'Grimace Shake Factory',
    'Sigma Kingdom', 'Fanum Tax Office', 'Ohio Embassy', 'Chungus Cove', 'Delulu Island', 'NPC Village',
    'Brainrot Bunker', 'Mog Mountain', 'Skibidi Sewers', 'Rizzler Ranch', 'Cap Factory', 'Bussin Bistro',
    'Bing Chilling Barn', 'Glaze Station', 'W Mansion', 'L Lagoon', 'Yapping Yard', 'Crashout Cafe',
    'Gyatt Gymnasium', 'Skill Issue Swamp', 'Touch Grass Meadows', 'Rent-Free Manor', 'Lore Archive',
    'Side Quest Guild', 'Rizz Rodeo', 'Cringe Castle', 'Vibe Check Valley', 'Cooked Kitchen',
    'Chopped Cheese Bodega', 'Sahur Snack Bar', 'Tralala Beach Club',
    // Everyday absurd places & institutions
    'Group Chat', 'Support Group', 'HOA Headquarters', 'Federal Reserve', 'DMV Waiting Room',
    'Costco Food Court', 'Waffle House', 'Gas Station', 'Laundromat', 'Bowling Alley', 'Pizzeria',
    'Night Shift', 'Detention Center', 'Break Room', 'Startup Office', 'Book Club', 'Treehouse',
    'Secret Stash', 'Emergency Shelter', 'Space Station', 'Submarine', 'Lighthouse', 'Arcade',
    'Bait Shop', 'Taco Stand', 'Donut Shop', 'Bakery', 'Library', 'Planetarium', 'Observatory',
    'Convention Center', 'Summer Camp', 'Motel', 'Diner', 'Food Truck', 'Flea Market', 'Thrift Store',
    'Town Hall', 'Post Office', 'Train Station', 'Airport Lounge', 'Parking Garage', 'Rooftop',
    // Minecraft-flavored places
    'SMP', 'Trading Hall', 'Mob Grinder', 'Lag Machine', 'Nether Highway', 'Cobblestone Citadel',
    'Dirt Hut', 'Base Camp', 'Strip Mine', 'XP Farm', 'Iron Farm', 'Tree Farm', 'Storage Room',
    'Spawn Island', 'Stronghold', 'Outpost', 'Fortress', 'Sanctuary', 'Kingdom', 'Republic',
  ];

  // Hand-crafted clever & funny standalone server names mixed into the rolls.
  const curated = [
    'Zero Ping No Problems',
    'Three AM Redstone Incident',
    'Not A Lag Machine',
    'Definitely Not Griefed',
    'Suspiciously Normal SMP',
    'Professional Dirt House',
    'Villager Union Hall',
    'Department of Aura Farming',
    'The Fanum Tax Shelter',
    'Emergency Touch Grass Center',
    'No Sleep Till Netherite',
    'Slightly Used Diamond Pickaxe',
    'Certified Creeper Safety Zone',
    'Chronically Online Citizens',
    'Two Week Minecraft Phase',
    'Just One More Chunk',
    'Who Forgot To Sleep',
    'Beds Explode In The Nether',
    'Do Not Dig Straight Down',
    'Left The Furnace Running',
    'Forgot Where Spawn Is',
    'Lost In The Deep Dark',
    'Wandering Trader Parking Lot',
    'Free Llamas Included',
    'Iron Golem Retirement Home',
    'Axolotl Daycare Center',
    'Villager OSHA Violations',
    'Mending Book Black Market',
    'Emeralds Only No Refunds',
    'Shrek’s Unlicensed Swamp',
    'Gordon Ramsay’s Raw Mutton',
    'Bob Ross’s Happy Little Crater',
    'John Pork’s Missed Call',
    'Ohio Department of Redstone',
    'Skibidi Pirate Token Exchange',
    'Sigma Grindset Survival',
    'Mewing Streak Headquarters',
    'Rizzler Diplomatic Mission',
    'Delulu Architectural Society',
    'NPC Pathfinding Institute',
    'Side Quest Completionists',
    'Main Character Syndrome SMP',
    'Skill Issue Recovery Ward',
    'Rent-Free Real Estate',
    'Lore Accurate Cobblestone',
    'Half-Finished Mega Base',
    'Chest Monster Support Group',
    'Unlabeled Storage System',
    'Temporary Permanent Base',
    'Starter House Three Years Later',
    'Totally Legal XP Farm',
    'Tax-Exempt Trading Hall',
    'Waffle House At Spawn',
    'Costco Sample Station SMP',
    'Tactical Cobblestone Tower',
    'Emergency Boat Clutch Club',
    'Water Bucket MLG Academy',
    'Phantom Insomnia Clinic',
    'Gravel Gravity Victims',
    'Lava Bucket Mishap Memorial',
    'Nether Roof Express Lane',
    'Elytra Crash Investigation Unit',
    'Shulker Box Misplacement Bureau',
    'Enchanting Table Book Club',
    'Beacon Pyramid Builders Guild',
    'Tralalero Beach Resort',
    'Ballerina Cappuccina Espresso Bar',
    'Big Sahur Night Shift',
    'Big Chungus Conservation Park',
    'Bing Chilling Ice Highway',
    'Grimace Shake Potion Brewery',
    'Danny DeVito’s Trash Island',
    'Gandalf’s You Shall Not Grief',
    'Keanu’s Breathtaking Biome',
    'Snoop’s High Altitude Base',
    'MrBeast’s Last To Leave Spawn',
  ];

  const MAX_LENGTH = 80;
  const RECENT_LIMIT = 120;
  const recent = [];
  const recentSet = new Set();
  let lastHead = '';
  let lastTail = '';

  const clean = name => String(name ?? '').trim().toLowerCase();
  const words = text => text.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);
  const pick = list => list[Math.floor(Math.random() * list.length) % list.length];

  function remember(name, head = '', tail = '') {
    const key = clean(name);
    if (!recentSet.has(key)) {
      recent.push(key);
      recentSet.add(key);
      while (recent.length > RECENT_LIMIT) recentSet.delete(recent.shift());
    }
    lastHead = head;
    lastTail = tail;
    return name;
  }

  function combine(head, tail) {
    const name = `${head} ${tail}`;
    if (name.length > MAX_LENGTH) return null;
    // "Sigma Sigma Kingdom" and "Swamp Skill Issue Swamp" read like typos, not jokes.
    const parts = words(name);
    return new Set(parts).size === parts.length ? name : null;
  }

  /** A fresh name: never `current`, never one of `taken` (any case), avoids recent repeats, always 1–80 characters. */
  function suggest(taken = [], current = '') {
    const used = new Set([...(Array.isArray(taken) ? taken : []), current].map(clean));
    const freshEnough = key => !used.has(key) && !recentSet.has(key);

    for (let attempt = 0; attempt < 90; attempt++) {
      if (Math.random() < 0.35) {
        const name = pick(curated);
        if (name && name.length <= MAX_LENGTH && freshEnough(clean(name))) return remember(name);
      } else {
        const head = pick(heads);
        const tail = pick(tails);
        if (attempt < 50 && (head === lastHead || tail === lastTail)) continue;
        const name = combine(head, tail);
        if (name && freshEnough(clean(name))) return remember(name, head, tail);
      }
    }

    // Fallback: try any non-taken curated name, then walk combinations from a random start.
    const cStart = Math.floor(Math.random() * curated.length) % curated.length;
    for (let i = 0; i < curated.length; i++) {
      const name = curated[(cStart + i) % curated.length];
      if (name && name.length <= MAX_LENGTH && !used.has(clean(name))) return remember(name);
    }
    const start = Math.floor(Math.random() * heads.length) % heads.length;
    for (let i = 0; i < heads.length; i++) {
      const head = heads[(start + i) % heads.length];
      for (const tail of tails) {
        const name = combine(head, tail);
        if (name && !used.has(clean(name))) return remember(name, head, tail);
      }
    }
    const base = combine(heads[start], tails[0]) || tails[0];
    for (let n = 2; ; n++) {
      const name = `${base} ${n}`.slice(0, MAX_LENGTH);
      if (!used.has(clean(name))) return remember(name);
    }
  }

  window.seedServerNames = Object.freeze({
    heads: Object.freeze(heads.slice()),
    tails: Object.freeze(tails.slice()),
    curated: Object.freeze(curated.slice()),
    suggest,
  });
})();
