/* World-name ideas for the setup guide's "Surprise me" dice: brain-rot meme words, silly things and a few public
   figures in harmless, absurd combinations. Edit the lists freely; every suggestion is "<head> <tail>".
   Keep it friendly: nothing hateful, sexual, violent, about tragedies or crimes, and no real person put down.
   Heads of government are left out on purpose: these names ship to everyone who installs the app. */
'use strict';

(() => {
  const heads = [
    // Meme words
    'Skibidi', 'Sigma', 'Gyatt', 'Rizzler', 'Ohio', 'Fanum Tax', 'Mewing', 'Aura Farming', 'Delulu', 'Bussin',
    'Goofy Ahh', 'Sussy', 'Mogging', 'Looksmaxxing', 'No Cap', 'Lowkey', 'Bombastic', 'Unc', 'Big Chungus',
    'Bing Chilling', 'Grimace Shake', 'Italian Brainrot', 'NPC', 'Main Character', 'Yapping', 'Glazing', 'Crashout',
    'Chopped', 'Six Seven', 'Fr Fr', 'Ratio', 'Sheesh', 'Blud', 'Gigachad', 'Rizz God', 'Mid',
    // Italian brainrot characters
    'Tralalero Tralala', 'Tung Tung Tung Sahur', 'Ballerina Cappuccina', 'Brr Brr Patapim', 'Chimpanzini Bananini',
    'Lirili Larila',
    // Public figures, only in silly combos
    'MrBeast', 'IShowSpeed', 'Kai Cenat', 'Gordon Ramsay', 'Danny DeVito', 'Keanu Reeves', 'Shaq', 'Morgan Freeman',
    'The Rock', 'Bob Ross', 'Snoop Dogg', 'Duke Dennis', 'Jeff Bezos', 'Mark Zuckerberg', 'Gandalf', 'Shrek',
    'John Pork', 'Baby Shark',
  ];
  const tails = [
    'Pirate Token', 'Mewing Academy', 'Aura Farm', 'Rizz Dimension', 'Toilet Empire', 'Grimace Shake Factory',
    'Sigma Kingdom', 'Fanum Tax Office', 'Ohio Speedrun', 'Chungus Cove', 'Delulu Island', 'NPC Village', 'Brainrot Bunker',
    'Mog Zone', 'Goofy Getaway', 'Skibidi Sewers', 'Rizzler Ranch', 'Cap Factory', 'Bussin Bistro', 'Bing Chilling Barn',
    'Main Character Arc', 'Glaze Station', 'W Mansion', 'L Lagoon', 'Sus Lagoon', 'Yapping Yard', 'Crashout Cove',
    'Aura Points', 'Gyatt Gymnasium', 'Sigma Grindset', 'Skill Issue Swamp', 'Touch Grass Meadows', 'Grass Toucher Club',
    'Rent-Free Residence', 'Lore Drop', 'Side Quest', 'Rizz Rodeo', 'Cringe Castle', 'Vibe Check Valley',
    'Sheesh Shores', 'Bruh Moment Bay', 'Unc Status', 'Ate No Crumbs', 'Mewing Streak', 'Cooked Kitchen', 'Mog Mountain',
    'Bombastic Burrito', 'Chopped Cheese Bodega', 'Ohio Final Boss', 'Sahur Snack Bar', 'Tralala Beach Club',
  ];
  const MAX_LENGTH = 80;
  const clean = name => String(name ?? '').trim().toLowerCase();
  const words = text => text.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);
  const pick = list => list[Math.floor(Math.random() * list.length) % list.length];
  function combine(head, tail) {
    const name = `${head} ${tail}`;
    if (name.length > MAX_LENGTH) return null;
    // "Sigma Sigma Kingdom" and friends read as a typo, not a joke.
    const parts = words(name);
    return new Set(parts).size === parts.length ? name : null;
  }
  /** A fresh name: never `current`, never one of `taken` (any case), always 1–80 characters. */
  function suggest(taken = [], current = '') {
    const used = new Set([...(Array.isArray(taken) ? taken : []), current].map(clean));
    for (let attempt = 0; attempt < 60; attempt++) {
      const name = combine(pick(heads), pick(tails));
      if (name && !used.has(name.toLowerCase())) return name;
    }
    // Rare: walk every combination from a random start, then number one if all are taken.
    const start = Math.floor(Math.random() * heads.length) % heads.length;
    for (let i = 0; i < heads.length; i++) {
      for (const tail of tails) {
        const name = combine(heads[(start + i) % heads.length], tail);
        if (name && !used.has(name.toLowerCase())) return name;
      }
    }
    const base = combine(heads[start], tails[0]) || tails[0];
    for (let n = 2; ; n++) { const name = `${base} ${n}`.slice(0, MAX_LENGTH); if (!used.has(name.toLowerCase())) return name; }
  }
  window.seedServerNames = Object.freeze({ heads: Object.freeze(heads.slice()), tails: Object.freeze(tails.slice()), suggest });
})();
