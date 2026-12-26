/**
 * Catalog expansion: additional real, fully synthesized instruments for every
 * family (used by instrumentsCatalog.js through register()). Each entry builds
 * a deterministic Web Audio patch — no samples, no placeholders. Together with
 * the hand-authored instruments this brings the built-in library to 400+.
 */

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const bodyFor = (i, centers = [240, 900, 2600]) => {
  const c = centers[i % centers.length];
  return [
    { type: 'peaking', freq: c * (0.9 + (i % 3) * 0.15), gain: 1.4 + (i % 4) * 0.7, q: 1.0 + (i % 3) * 0.4 },
    { type: i % 2 ? 'highshelf' : 'lowshelf', freq: i % 2 ? 5200 : 160, gain: i % 2 ? -1.5 + (i % 3) : 1 + (i % 3) * 0.8 },
  ];
};

export function registerExpansion(register) {
  const add = (family, make, names, optsFn, descPrefix, extra = {}) => {
    register(family, names.map((name, i) => {
      const opts = optsFn(name, i);
      const [id, registeredName, kind, extraOpts] = [extra.idPrefix ? `${extra.idPrefix}-${slug(name)}` : `${family}-${slug(name)}`, name, make, opts];
      return [id, registeredName, kind, extraOpts, `${descPrefix} ${name} — ${extra.blurb || 'real synthesized instrument'}`, extra.tags || []];
    }));
  };

  /* ----------------------------- Keys & pianos ----------------------------- */
  add('pianos', 'piano', [
    'Velvet Upright', 'Felt Upright', 'Honky Tonk Upright', 'Baby Grand Hall', 'Concert Hall D',
    'Parlor Upright', 'Tack Piano', 'Prepared Piano',
  ], (name, i) => ({
    bright: 0.3 + (i % 5) * 0.14, decay: 1.25 + (i % 4) * 0.4, attack: 0.002 + (i % 3) * 0.003,
    release: 0.22 + (i % 4) * 0.14, drive: (i % 3) * 0.07, level: 0.58,
    body: bodyFor(i, [260, 420, 760]), vib: i >= 6 ? { rate: 4.8, depth: 4 + i, delay: 0.2, fade: 0.3 } : null,
    ...(name === 'Prepared Piano' ? {
      tine: { gain: 0.12, index: 1.1, mod: 5.5, decay: 0.2 },
      filter: { cutoff: 2100, q: 1.2, env: 14, d: 0.24, keytrack: 0.5 },
    } : {}),
    ...(name === 'Tack Piano' ? { tine: { gain: 0.2, index: 2.1, mod: 8, decay: 0.08 } } : {}),
    ...(name === 'Honky Tonk Upright' ? { detune: 7 } : {}),
  }), 'Piano & keys:', { blurb: 'additive piano model' });
  add('pianos', 'ep', [
    'Mellow Tines', 'Sparkle Tines', 'Dyno Rhodes', 'FM Tines',
    'Bark Electric', 'Tremolo Electric', 'Wurly Vintage', 'Soft Suitcase',
  ], (name, i) => {
    const kind = /FM Tines/.test(name) ? 'fm' : /Wurly|Bark/.test(name) ? 'reed' : /Sparkle|Dyno/.test(name) ? 'bell' : 'tine';
    return {
      kind, tine: 0.28 + (i % 5) * 0.13, bell: kind === 'bell' ? 0.72 : kind === 'fm' ? 0.56 : 0.24 + (i % 4) * 0.1,
      decay: 1.05 + (i % 4) * 0.24, bark: kind === 'reed' ? 0.5 + (i % 3) * 0.12 : 0.12 + (i % 3) * 0.1,
      attack: 0.003, release: 0.26 + (i % 3) * 0.13, drive: 0.04 + (i % 4) * 0.07, level: 0.55,
      sustain: kind === 'reed' ? 0.2 : 0.28, tineMod: 9 + (i % 4) * 2, mod: kind === 'fm' ? 2 : 1,
      body: bodyFor(i, [320, 980, 2400]),
      vib: /Tremolo/.test(name) || i % 3 === 0 ? { rate: 4.2 + (i % 3) * 0.7, depth: 5 + (i % 4) * 2, delay: 0.22, fade: 0.35 } : null,
    };
  }, 'Electric piano:', { blurb: 'tine, bell and reed FM electric piano' });
  add('pianos', 'ep', [
    'Suitcase Classic', 'Stage Tine', 'Silver Tine', 'Bell Tine', 'Reed Electric', 'Bark Electric II',
    'Chorus Electric', 'Vibrato Electric', 'Tine Piano Bright', 'Soft Tine Ballad', 'FM Electric Grand', 'Glass Tine',
  ], (name, i) => ({
    kind: ['tine', 'fm', 'bell', 'reed'][i % 4], tine: 0.35 + (i % 5) * 0.12, bell: 0.2 + (i % 4) * 0.12,
    attack: 0.003, release: 0.28 + (i % 3) * 0.14, drive: 0.05 + (i % 4) * 0.06, level: 0.52, body: bodyFor(i, [320, 980, 2400]),
    vib: i % 3 === 0 ? { rate: 4.2 + (i % 3) * 0.6, depth: 5 + (i % 4) * 2, delay: 0.22, fade: 0.35 } : null,
  }), 'Electric piano:', { blurb: 'tine/bell FM electric piano' });
  add('pianos', 'clav', [
    'Funk Clav', 'Wah Clav', 'Muted Clav', 'Phunky Clav', 'Bright Clav', 'Vintage Clav',
  ], (name, i) => ({
    pick: 0.35 + (i % 4) * 0.15, bright: 0.45 + (i % 4) * 0.11, release: 0.1 + (i % 3) * 0.06,
    drive: 0.08 + (i % 3) * 0.12, body: bodyFor(i, [600, 1500, 3000]),
  }), 'Clavinet:', { blurb: 'plucked pickup model' });
  add('pianos', 'organ', [
    'Jazz Organ', 'Gospel Organ', 'Rock Organ', 'Ballad Organ', 'Full Drawbar Organ', 'Percussive Organ', 'Cathedral Organ', 'Rotary Organ',
  ], (name, i) => ({
    drawbars: [1, 0.62 + (i % 3) * 0.12, 0.46 + (i % 4) * 0.08, 0.24 + (i % 3) * 0.12, 0.2 + (i % 2) * 0.14, 0.12 + (i % 4) * 0.04, 0.08, 0.05 + (i % 3) * 0.03],
    leslie: i % 2 === 0 ? 1 : 0, drive: 0.05 + (i % 4) * 0.1, release: 0.1 + (i % 3) * 0.05, level: 0.44,
    body: bodyFor(i, [400, 1100, 3200]),
  }), 'Tonewheel organ:', { blurb: 'additive drawbar organ' });
  add('pianos', 'reed', [
    'French Accordion', 'Musette Accordion', 'Piano Accordion', 'Bandoneon', 'Blues Harmonica', 'Chromatic Harmonica', 'Concertina',
  ], (name, i) => {
    const n = name.toLowerCase();
    const kind = n.includes('harmonica') ? 'harmonica'
      : n.includes('bandoneon') ? 'bandoneon'
        : n.includes('concertina') ? 'concertina'
          : n.includes('musette') ? 'musette'
            : n.includes('accordion') ? 'accordion' : 'reed';
    return {
      kind, bright: 0.42 + (i % 4) * 0.11, attack: kind === 'harmonica' ? 0.014 : 0.028 + (i % 3) * 0.01,
      release: 0.11 + (i % 3) * 0.08, drive: 0.04 + (i % 3) * 0.06,
      breath: kind === 'harmonica' ? 0.02 : 0.04 + (i % 3) * 0.015,
      depth: kind === 'harmonica' ? 4 + (i % 3) * 2 : 7 + (i % 4) * 2,
      vib: i % 2 ? { rate: 5.2 + (i % 3) * 0.3, depth: 6 + (i % 3) * 2, delay: 0.18, fade: 0.3 } : null,
    };
  }, 'Reed instrument:', { blurb: 'bellows-driven free reed' });

  /* --------------------------------- Synths -------------------------------- */
  const synthRoles = [
    ['Neon Lead', 'lead'], ['Supreme Lead', 'lead'], ['Square Lead', 'lead'], ['Sync Lead', 'lead'], ['Solo Saw Lead', 'lead'],
    ['Portamento Lead', 'lead'], ['Vintage Lead', 'lead'], ['Ribbon Lead', 'lead'], ['Hollow Lead', 'lead'], ['Glass Lead', 'lead'],
    ['Aurora Pad', 'pad'], ['Nebula Pad', 'pad'], ['Warm Analog Pad', 'pad'], ['Polar Pad', 'pad'], ['Halo Pad', 'pad'],
    ['Slow Motion Pad', 'pad'], ['Strings Pad', 'pad'], ['Sweep Pad', 'pad'], ['Dream Pad', 'pad'], ['Moon Pad', 'pad'],
    ['Silk Pad', 'pad'], ['Poly Brass Pad', 'pad'], ['Wide Horizon Pad', 'pad'], ['Nocturne Pad', 'pad'],
    ['Analog Pluck', 'pluck'], ['Crystal Pluck', 'pluck'], ['Sequence Pluck', 'pluck'], ['Harp Synth Pluck', 'pluck'],
    ['Wood Pluck', 'pluck'], ['Tape Arp Pluck', 'pluck'], ['Pulse Pluck', 'pluck'], ['Muted Pluck', 'pluck'],
    ['FM Bell Keys', 'keys'], ['DX Roads', 'keys'], ['Marimba Synth', 'keys'], ['Glass Keys', 'keys'], ['Vibra Keys', 'keys'], ['Toy Box Keys', 'keys'],
  ];
  add('synths', 'synth', synthRoles.map(([n]) => n), (name, i) => {
    const role = synthRoles[i][1];
    const wave = ['sawtooth', 'square', 'triangle', 'sawtooth'][i % 4];
    const base = {
      wave, waveGain: 0.48, unison: 1 + (i % 4), spread: 8 + (i % 5) * 4, width: 0.5 + (i % 3) * 0.18,
      wave2: i % 3 === 0 ? 'square' : 'sine', ratio2: i % 3 === 0 ? 0.5 : (i % 2 ? 2 : 1.005), wave2Gain: 0.14 + (i % 3) * 0.06,
      drive: 0.08 + (i % 5) * 0.09, level: 0.46, body: bodyFor(i, [420, 1000, 2200]),
    };
    if (role === 'lead') return { ...base, amp: { a: 0.008, d: 0.3, s: 0.78, r: 0.2 + (i % 3) * 0.1 }, filter: { cutoff: 1600 + (i % 6) * 420, q: 1.2 + (i % 4) * 0.5, env: 18 + (i % 5) * 4, d: 0.35, keytrack: 0.5 }, vib: { rate: 5.2 + (i % 3) * 0.4, depth: 5 + (i % 4) * 2, delay: 0.3, fade: 0.35 }, sub: 0.1 };
    if (role === 'pad') return { ...base, wave: i % 2 ? 'sawtooth' : 'triangle', unison: 3 + (i % 3), spread: 20 + (i % 4) * 3, amp: { a: 0.16 + (i % 5) * 0.07, d: 0.8, s: 0.86, r: 0.7 + (i % 4) * 0.25 }, filter: { cutoff: 1200 + (i % 6) * 380, q: 1.0 + (i % 3) * 0.4, env: 12 + (i % 4) * 3, d: 1.2, keytrack: 0.3 }, noise: { gain: 0.03 + (i % 3) * 0.015, hp: 400, lp: 4800 }, sub: 0.16, vib: { rate: 4.2, depth: 4 + (i % 3) * 2, delay: 0.5, fade: 0.5 } };
    if (role === 'pluck') return { ...base, amp: { a: 0.003, d: 0.16 + (i % 4) * 0.07, s: 0.06, r: 0.14 + (i % 3) * 0.06 }, filter: { cutoff: 1700 + (i % 6) * 420, q: 1.8 + (i % 4) * 0.4, env: 30 + (i % 5) * 4, d: 0.16, keytrack: 0.55 }, vib: { rate: 5, depth: 0, delay: 0.2, fade: 0.2 } };
    // FM / bell style synth keys
    return {
      ...base, wave: 'sine', waveGain: 0.28, unison: 1, wave2Gain: 0.1, fm: { index: 1.4 + (i % 5) * 0.6, ratio: 1, modRatio: [2, 3.5, 4, 1.5, 5][i % 5], gain: 0.46, decay: 0.24 + (i % 4) * 0.08 },
      amp: { a: 0.002, d: 0.5 + (i % 4) * 0.2, s: 0.2, r: 0.3 + (i % 3) * 0.12 },
      filter: { cutoff: 3600 + (i % 5) * 600, q: 0.8, env: 14, d: 0.3, keytrack: 0.4 }, drive: 0.05,
    };
  }, 'Synth:', { blurb: 'subtractive / FM polysynth' });

  /* ---------------------------------- Bass --------------------------------- */
  const bassNames = [
    'Deep Sub Bass', 'Analog Saw Bass', 'Acid Bass', 'Rubber Bass', 'Reese Bass', 'FM Bass',
    'Pick Synth Bass', 'Wobble Bass', 'Square Bass', 'Mini Bass', 'Pulse Bass', 'Growl Bass',
    'Digital Bass', 'Sub Pulse Bass', 'Detuned Bass', 'Moog Style Bass', 'Future Bass', 'Club Bass',
    'Upright Synth Bass', 'Dub Bass', 'Neuro Bass', 'Funk Synth Bass', 'House Bass', 'Drill 808 Bass',
  ];
  add('bass', 'synth', bassNames, (name, i) => ({
    wave: i % 4 === 3 ? 'square' : 'sawtooth', unison: 1 + (i % 3), spread: 4 + (i % 4) * 3, width: 0.3,
    waveGain: 0.48, wave2: 'square', ratio2: 0.5, wave2Gain: 0.18, sub: 0.28 + (i % 5) * 0.05,
    amp: { a: 0.004, d: 0.2 + (i % 4) * 0.14, s: 0.42 + (i % 3) * 0.16, r: 0.1 + (i % 3) * 0.05 },
    filter: { cutoff: 520 + (i % 7) * 120, q: 1.4 + (i % 5) * 0.35, env: 22 + (i % 5) * 4, d: 0.22 + (i % 3) * 0.08, keytrack: 0.45 },
    drive: 0.3 + (i % 6) * 0.1, body: bodyFor(i, [140, 320, 680]), level: 0.52,
    fm: i % 6 === 5 ? { index: 1.8, ratio: 1, modRatio: 2, gain: 0.3, decay: 0.3 } : undefined,
    baseOctave: 36, controls: { attack: 20 + (i % 4) * 4, release: 26 + (i % 4) * 4, tone: 38 + (i % 6) * 5 },
  }), 'Bass synth:', { blurb: 'mono/poly sub bass' });

  /* --------------------------------- Guitars ------------------------------- */
  const guitarNames = [
    'Steel String Dreadnought', 'Small Body Acoustic', 'Jumbo Acoustic', 'Nylon Classical', 'Flamenco Nylon',
    '12-String Acoustic', 'Resonator Guitar', 'Muted Acoustic', 'Clean Strat', 'Clean Tele', 'Warm Jazz Hollowbody',
    'Chorus Clean', 'Tremolo Clean', 'Crunch Rhythm', 'Lead Overdrive', 'High Gain Lead', 'Blues Overdrive', 'Funk Wah Guitar',
    'Surf Guitar', 'Palm Mute Chug', 'Octave Guitar', 'Banjo Style Pick', 'Mandolin Style Pick', 'Pedal Steel',
  ];
  add('guitars', 'pluck', guitarNames, (name, i) => ({
    bright: 0.4 + (i % 6) * 0.1, decay: 0.5 + (i % 5) * 0.2, sustain: 0.08 + (i % 4) * 0.1,
    cutoff: 1900 + (i % 7) * 430, env: 16 + (i % 5) * 5, fenvD: 0.14 + (i % 4) * 0.06,
    drive: 0.05 + (i % 7) * 0.12, wave: ['sawtooth', 'triangle', 'square', 'sawtooth'][i % 4],
    pick: 0.3 + (i % 5) * 0.1, pickHp: 900 + (i % 4) * 300, pickDecay: 0.012 + (i % 4) * 0.006,
    release: 0.2 + (i % 4) * 0.1, level: 0.5, body: bodyFor(i, [220, 520, 1400, 2800]),
  }), 'Guitar:', { blurb: 'plucked string model' });

  /* --------------------------------- Strings ------------------------------- */
  const stringNames = [
    'Solo Violin', 'Solo Viola', 'Solo Cello', 'Solo Double Bass', 'Violin Ensemble', 'Viola Section', 'Cello Ensemble',
    'Contrabass Section', 'Chamber Strings', 'Cinematic Strings', 'Spiccato Strings', 'Pizzicato Strings', 'Tremolo Strings',
    'Legato Strings', 'Marcato Strings', 'Octave Strings', 'Small String Group', 'Warm String Pad', 'Bright String Orchestra',
    'Baroque Strings', 'Fiddle', 'Gypsy Violin', 'Viola da Gamba', 'Cello Dolce',
  ];
  add('strings', 'string', stringNames, (name, i) => ({
    bright: 0.3 + (i % 6) * 0.11, attack: 0.03 + (i % 5) * 0.035, release: 0.25 + (i % 5) * 0.12,
    cutoff: 2200 + (i % 6) * 480, vib: { rate: 4.8 + (i % 3) * 0.4, depth: 5 + (i % 5) * 3, delay: 0.25, fade: 0.35 },
    body: bodyFor(i, [280, 620, 1700]), level: 0.48, drive: 0.04 + (i % 4) * 0.04,
  }), 'String instrument:', { blurb: 'bowed string model' });

  /* ---------------------------------- Brass -------------------------------- */
  const brassNames = [
    'Solo Trumpet', 'Muted Trumpet', 'Solo Trombone', 'Bass Trombone', 'French Horn', 'Solo Tuba', 'Flugelhorn',
    'Cornet', 'Brass Section', 'Big Band Brass', 'Fanfare Trumpets', 'Horn Ensemble', 'Tuba Ensemble', 'Brass Stabs',
    'Soft Brass Pad', 'Synth Brass', 'Trumpet Ensemble', 'Mellow Trombone', 'Piccolo Trumpet', 'Orchestral Horns',
    'Latin Brass', 'Funk Horns', 'Low Brass Choir', 'Jazz Trumpet',
  ];
  add('brass', 'brass', brassNames, (name, i) => ({
    bright: 0.42 + (i % 6) * 0.1, attack: 0.018 + (i % 5) * 0.018, release: 0.18 + (i % 4) * 0.1,
    drive: 0.08 + (i % 5) * 0.08, frenchHorn: i % 7 === 4 || i === 11 || i === 19,
    vib: { rate: 5.2 + (i % 3) * 0.3, depth: 3 + (i % 4) * 2, delay: 0.3, fade: 0.4 },
    body: bodyFor(i, [340, 1100, 2600]), level: 0.5,
  }), 'Brass instrument:', { blurb: 'lip-reed brass model' });

  /* ---------------------------------- Winds -------------------------------- */
  const windNames = [
    'Concert Flute', 'Piccolo', 'Alto Flute', 'Bamboo Flute', 'Recorder', 'Pan Flute', 'Ocarina', 'Clarinet',
    'Bass Clarinet', 'Oboe', 'English Horn', 'Bassoon', 'Contrabassoon', 'Soprano Sax', 'Alto Sax', 'Tenor Sax',
    'Baritone Sax', 'Sopranino Sax', 'Bansuri', 'Shakuhachi', 'Tin Whistle', 'Low Whistle', 'Duduk', 'Zurna',
    'Native Flute', 'Wooden Flute', 'Jazz Clarinet', 'Bassoon Ensemble', 'Sax Section', 'Flute Section',
  ];
  add('winds', 'wind', windNames, (name, i) => ({
    wave: ['triangle', 'sine', 'square', 'sawtooth'][i % 4], breath: 0.05 + (i % 6) * 0.025, chiff: 0.08 + (i % 5) * 0.04,
    bright: 0.35 + (i % 6) * 0.1, attack: 0.025 + (i % 5) * 0.02, release: 0.18 + (i % 4) * 0.08,
    cutoff: 2000 + (i % 6) * 440, vib: { rate: 5.0 + (i % 3) * 0.3, depth: 5 + (i % 4) * 3, delay: 0.25, fade: 0.35 },
    body: bodyFor(i, [700, 1500, 3200]), drive: 0.03 + (i % 4) * 0.04, level: 0.46,
  }), 'Wind instrument:', { blurb: 'air-column wind model' });

  /* --------------------------------- Mallets ------------------------------- */
  const malletNames = [
    'Concert Marimba', 'Rosewood Marimba', 'Concert Vibraphone', 'Jazz Vibraphone', 'Orchestral Xylophone', 'Glockenspiel',
    'Celesta', 'Tubular Bells', 'Temple Bells', 'Gamelan Metallophone', 'Kalimba', 'Mbira', 'Music Box', 'Crystal Bells',
    'Glass Marimba', 'Log Drum', 'Balafon', 'Steel Drum', 'Handpan', 'Hang Drum', 'Wooden Fish', 'Cowbells Tuned',
    'Toy Bells', 'Wind Chimes', 'Gong', 'Crotales', 'Vibra Slap', 'Bowed Vibraphone',
  ];
  add('mallets', 'mallet', malletNames, (name, i) => ({
    modRatio: [3, 4, 5, 7, 2, 6][i % 6], index: 0.7 + (i % 6) * 0.28, decay: 0.35 + (i % 6) * 0.24,
    partial: 0.25 + (i % 4) * 0.15, cutoff: 2800 + (i % 6) * 620, env: 8 + (i % 5) * 4, release: 0.2 + (i % 4) * 0.14,
    level: 0.56, drive: 0.04 + (i % 3) * 0.05,
    vib: i % 4 === 2 ? { rate: 5.4, depth: 10 + (i % 3) * 4, delay: 0.2, fade: 0.3 } : null,
    body: bodyFor(i, [420, 1500, 3600]),
  }), 'Mallet & bell:', { blurb: 'struck mallet / bell model' });

  /* ---------------------------------- World -------------------------------- */
  const worldNames = [
    'Concert Sitar', 'Electric Sitar', 'Tambura Drone', 'Koto', 'Shamisen', 'Erhu', 'Pipa', 'Guzheng', 'Oud', 'Bouzouki',
    'Balalaika', 'Charango', 'Cuatro', 'Requinto', 'Mandolin', 'Greek Bouzouki', 'Turkish Saz', 'Bağlama', 'Dombra',
    'Morin Khuur', 'Sarangi', 'Veena', 'Rudra Veena', 'Santoor', 'Hammered Dulcimer', 'Cimbalom', 'Tsugaru Shamisen',
    'Sitar Drone', 'Acoustic Sitar', 'Hand Drum', 'Frame Drum', 'Djembe', 'Doumbek', 'Tabla', 'Cajon', 'Bongo',
    'Conga', 'Udu', 'Taiko', 'Bodhran', 'Darbuka', 'Frame Drum Large', 'Wooden Tongue Drum', 'Steel Tongue Drum',
  ];
  add('world', 'world', worldNames, (name, i) => {
    const hand = /Hand Drum|Frame Drum|Djembe|Doumbek|Tabla|Cajon|Bongo|Conga|Udu|Taiko|Bodhran|Darbuka|Tongue/.test(name);
    if (hand) {
      const woodTongue = /Tongue/.test(name);
      const frameDrum = /Frame|Bodhran|Taiko/.test(name);
      return {
        kind: 'handdrum', decay: 0.2 + (i % 6) * 0.08, pitchAmt: frameDrum ? 3 + (i % 3) : 4 + (i % 4),
        pitchTime: 0.035 + (i % 4) * 0.01, cutoff: woodTongue ? 2600 + (i % 4) * 340 : 1600 + (i % 6) * 360,
        env: 10 + (i % 5) * 3, slap: woodTongue ? 0.12 + (i % 3) * 0.05 : 0.18 + (i % 4) * 0.08,
        drive: 0.1 + (i % 4) * 0.08, level: 0.6, wave: woodTongue ? 'triangle' : 'sine',
        wave2: woodTongue ? 'sine' : 'triangle', ratio2: woodTongue ? 2.4 : 2.01,
      };
    }
    if (/Sitar/.test(name)) {
      const electric = /Electric/.test(name);
      const drone = /Drone/.test(name);
      const acoustic = /Acoustic/.test(name);
      return {
        kind: 'sitar',
        bright: electric ? 0.92 : acoustic ? 0.64 : drone ? 0.76 : 0.84,
        decay: drone ? 1.45 : acoustic ? 1.05 : 0.82 + (i % 4) * 0.08,
        sustain: drone ? 0.36 : 0.16,
        drive: electric ? 0.95 : acoustic ? 0.38 : 0.58,
        pick: electric ? 0.17 : acoustic ? 0.3 : 0.24,
        level: 0.5,
      };
    }
    return { kind: 'reed', bright: 0.42 + (i % 6) * 0.09, decay: 0.6 + (i % 5) * 0.2, sustain: 0.12 + (i % 4) * 0.08, cutoff: 1800 + (i % 7) * 380, env: 16 + (i % 5) * 5, fenvD: 0.15 + (i % 4) * 0.06, drive: 0.12 + (i % 5) * 0.1, wave: ['sawtooth', 'triangle', 'square'][i % 3], pick: 0.3 + (i % 4) * 0.1, release: 0.2 + (i % 4) * 0.1, level: 0.5, body: bodyFor(i, [260, 780, 2200]) };
  }, 'World instrument:', { blurb: 'plucked / struck / hand percussion model' });

  /* --------------------------------- Vocals -------------------------------- */
  const vocalNames = [
    'Concert Choir Ah', 'Concert Choir Oh', 'Chamber Choir', 'Gospel Choir', 'Boys Choir', 'Cathedral Choir', 'Angelic Choir',
    'Whisper Choir', 'Humming Choir', 'Vocal Pad Ah', 'Vocal Pad Oh', 'Vocal Pad Oo', 'Synthetic Vox', 'Vocoder Vox',
    'Soprano Solo', 'Alto Solo', 'Tenor Solo', 'Bass Solo', 'Choir Stacks', 'Dream Voices', 'Airy Voices', 'Deep Male Choir',
  ];
  add('vocals', 'vocal', vocalNames, (name, i) => ({
    attack: 0.09 + (i % 5) * 0.06, release: 0.28 + (i % 5) * 0.12, breath: 0.035 + (i % 5) * 0.02,
    depth: 8 + (i % 5) * 3, drive: 0.02 + (i % 3) * 0.03, level: 0.42, cutoff: 2400 + (i % 5) * 320,
    waveGain: 0.32 + (i % 4) * 0.04, unison: 3 + (i % 3), spread: 14 + (i % 4) * 4,
    body: [
      ...bodyFor(i, [700, 1200, 2700]),
      { type: 'highshelf', freq: 5600, gain: -4 },
    ],
  }), 'Vocal ensemble:', { blurb: 'formant-filtered choir' });

  /* ---------------------------------- Drums -------------------------------- */
  const kitNames = [
    'Acoustic Room Kit', 'Vintage 60s Kit', 'Vintage 70s Kit', 'Big Rock Kit', 'Punk Kit', 'Metal Kit', 'Fusion Kit',
    'Latin Kit', 'Reggae Kit', 'Dub Kit', 'Afrobeat Kit', 'Disco Kit', 'House Kit', 'Techno Kit', 'Garage Kit',
    'Reggaeton Kit', 'Dubstep Kit', 'Drum & Bass Kit', 'Breakbeat Kit', 'Neo Soul Kit', 'City Pop Kit', 'Brush Kit',
  ];
  add('drums', 'drum', kitNames, (name, i) => {
    const t = i / kitNames.length;
    const heavy = /Metal|Big Rock|Punk|Drum & Bass|Dubstep/.test(name);
    const soft = /Brush|Jazz|Neo Soul|City Pop|Vintage/.test(name);
    return {
      kickF0: 46 + (i % 7) * 2.2, kickPitch: 0.045 + (i % 5) * 0.012, kickDecay: heavy ? 0.26 : soft ? 0.36 : 0.4 + (i % 4) * 0.04,
      kickDrive: heavy ? 0.72 : soft ? 0.16 : 0.36 + (i % 4) * 0.08, kickClick: heavy ? 0.4 : 0.12 + (i % 4) * 0.06,
      snareTone: 176 + (i % 8) * 9, snareDecay: heavy ? 0.11 : 0.15 + (i % 4) * 0.025, snareNoise: 1250 + (i % 7) * 140,
      snareBody: soft ? 0.42 : 0.58 + (i % 3) * 0.07, snareDrive: heavy ? 0.55 : 0.22,
      clapFreq: 1150 + (i % 6) * 105, clapDecay: 0.13 + (i % 4) * 0.025,
      hatHp: 6400 + (i % 6) * 520, hatClosed: soft ? 0.055 : 0.03 + (i % 4) * 0.005, hatOpen: 0.22 + (i % 5) * 0.04,
      hatBase: 185 + (i % 5) * 22, hatMetal: 0.18 + (i % 4) * 0.07, hatBand: 9000 + (i % 5) * 380,
      tomLow: 72 + (i % 5) * 5, tomMid: 106 + (i % 5) * 5, tomHigh: 152 + (i % 5) * 6, tomDecay: soft ? 0.42 : 0.32,
      tomDrive: heavy ? 0.4 : 0.16, rimFreq: 1560 + (i % 6) * 90, rimDecay: 0.02 + (i % 3) * 0.004,
      crashDecay: 1.2 + (i % 4) * 0.16, crashHp: 3500 + (i % 5) * 240, rideDecay: 0.8 + (i % 4) * 0.16,
      rideFreq: 4700 + (i % 6) * 200, rideNoise: 0.16 + (i % 4) * 0.04, shakerFreq: 6800 + (i % 5) * 300,
      shakerDecay: 0.06 + (i % 4) * 0.015, congaFreq: 220 + (i % 6) * 16, congaDecay: 0.22 + (i % 4) * 0.03,
      cowbellFreq: 520 + (i % 5) * 34, cowbellDecay: 0.2 + (i % 4) * 0.04, level: 0.94 + t * 0.16,
    };
  }, 'Drum kit:', { blurb: '16-pad synthesized kit' });
}
