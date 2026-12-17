// The same Lark key may be emitted with different casing by different clients.
// Keep a readable label when there is no equivalent system emoji.
const symbols = new Map(Object.entries({
  THUMBSUP: "👍", THUMBSDOWN: "👎", OK: "👌", DONE: "✅", HEART: "❤️", SMILE: "😊", LAUGH: "😄",
  SURPRISED: "😮", CLAP: "👏", FIRE: "🔥", PARTY: "🎉", THINKING: "🤔", MUSCLE: "💪", SOB: "😭", WAVE: "👋",
  SALUTE: "🫡", FACEPALM: "🤦", ROFL: "🤣", LOL: "😂", JOYFUL: "😁", TEARS: "😂", CRY: "😢",
  THANKS: "🙏", THANKYOU: "🙏", PRAY: "🙏", FISTBUMP: "🤜🤛", HIGHFIVE: "🙌", FIST: "✊", HUG: "🤗",
  LOVE: "🥰", HEARTS: "💕", HEARTBROKEN: "💔", LOVELY: "🥰", KISS: "😘", COOL: "😎", WINK: "😉",
  GRIN: "😁", SMIRK: "😏", SHY: "☺️", BLUSH: "😳", SAD: "😞", ANGRY: "😠", FROWN: "🙁", SWEAT: "😅",
  SHOCKED: "😱", SLEEP: "😴", SLEEPY: "🥱", DROOL: "🤤", DIZZY: "😵", SICK: "🤒", SHUSH: "🤫",
  EYES: "👀", EYE: "👁️", CHECK: "✔️", STRONG: "💪", RAISEHAND: "🙋", YES: "🙆", NO: "🙅",
  ROSE: "🌹", CAKE: "🎂", BEER: "🍺", COFFEE: "☕", SUN: "☀️", MOON: "🌙", STAR: "⭐", ROCKET: "🚀",
  GLANCE: "👀", JIAYI: "➕1", DULL: "😐", BLACKFACE: "🌚", FULLMOONFACE: "🌝", EATINGFOOD: "😋",
  COLDSWEAT: "😰", SPITBLOOD: "🫠", TRICK: "😜", ENOUGH: "😣", FINGERHEART: "🫰", YOUARETHEBEST: "🫵👍",
  JIAYOU: "💪", APPLAUSE: "👏", STRIVE: "💪", THANKFUL: "🙏", ENCOURAGE: "🙌", CHEERS: "🍻",
  SALUTEFACE: "🫡", CONGRATULATIONS: "🎉", CELEBRATE: "🎉", FIREWORKS: "🎆", TADA: "🎉",
  SALUTE2: "🫡", WAIL: "😭", GRIMACE: "😬", MONKEY: "🙈", SMART: "🤓", SHOCK: "😱", HEADSET: "🎧",
  DELIGHTED: "😃", TONGUE: "😛", TERROR: "😱", CRAZY: "🤪", SLIGHT: "🙂", WRATH: "😡", SILENT: "😶",
  SPEECHLESS: "😶", KUDOS: "👏", RELIEVED: "😌", ANXIOUS: "😟", SIGH: "😮‍💨", PENSIVE: "😔",
  CLAPPINGHANDS: "👏", ROSEHEART: "💖", FISTPUMP: "✊", FOLDEDHANDS: "🙏", RAISEDHAND: "✋",
  DOGE: "🐶", DOG: "🐶", CAT: "🐱", PENGUIN: "🐧", POOP: "💩", HANDSHAKE: "🤝", VICTORY: "✌️",
  ONIT: "🫡", LOOK: "👀", GET: "👌", GOTIT: "👌", PLUSONE: "➕1", "100": "💯", "+1": "👍",
}));

export function emotionSymbol(key: string) {
  const name = key.replace(/^Lark_Emoji_(.+)_\d+$/i, "$1");
  const normalized = name.toUpperCase().replace(/_/g, "");
  const tone = /^(MEDIUMLIGHT|MEDIUMDARK|MEDIUM|LIGHT|DARK)(THUMBSUP|THUMBSDOWN|CLAP|WAVE|MUSCLE|PRAY|FINGERHEART|FIST|VICTORY)$/.exec(normalized);
  if (tone) {
    const skin: Record<string, string> = { LIGHT: "🏻", MEDIUMLIGHT: "🏼", MEDIUM: "🏽", MEDIUMDARK: "🏾", DARK: "🏿" };
    return symbols.get(tone[2])!.replace("️", "") + skin[tone[1]];
  }
  return symbols.get(normalized) ?? "[" + name + "]";
}

export function inlineEmotions(text: string, legacy?: string[]) {
  let index = 0;
  return text.replace(/\[表情(?::([a-zA-Z0-9_+-]{1,64}))?\]/g, (token, key) => {
    const name = key || legacy?.[index++];
    return name ? emotionSymbol(name) : token;
  });
}
