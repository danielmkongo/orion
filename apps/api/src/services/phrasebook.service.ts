import { aiService } from './ai.service.js';

/**
 * The sentences Orion speaks with, as templates with blanks.
 *
 * Privacy by design: Gemini is asked, about once a day for the whole platform, for fresh ways to say these
 * lines. The request is the same fixed text whoever is signed in. It holds no names, readings, places, times or
 * device types, and not even which findings occurred. Orion fills the blanks on this server.
 */
export interface Phrase { about: string; lines: string[]; not?: RegExp }

const HIGH = /\b(average|lower|fell|drop|dropped|less|low|down|below|minimum)\b/i, LOW = /\b(average|higher|rose|climb|climbed|more|peak|up|above|maximum)\b/i;

const UP = /\b(lower|fell|drop|dropped|less|low|down|below)\b/i, DOWN = /\b(higher|rose|climbed|more|peak|up|above|increased|grew)\b/i;

export const PHRASES = {
  hello_morning: { about: 'Greeting someone by name in the morning', lines: ['Good morning, {name}.', 'Morning, {name}.', 'Hello {name}, the day is yours.'] },
  hello_afternoon: { about: 'Greeting someone by name in the afternoon', lines: ['Good afternoon, {name}.', 'Hello again, {name}.', 'Hey {name}, good to see you.'] },
  hello_evening: { about: 'Greeting someone by name in the evening', lines: ['Good evening, {name}.', 'Evening, {name}.', 'Hey {name}, winding down?'] },
  hello_night: { about: 'Greeting someone by name very late at night', lines: ['Still up, {name}?', 'Late one, {name}?', 'Hello {name}, the night shift.'] },
  hello_back: { about: 'Greeting someone by name who has been away for a period', lines: ['Welcome back, {name}. It has been {duration}.', 'There you are, {name}. {duration} is a while.', 'Good to see you again, {name}, after {duration}.'] },
  calm: { about: 'Nothing unusual happened and every device is working', lines: ['Everything is running and nothing needs you. Enjoy it.', 'All quiet, in the good way.', 'Your devices are behaving. Suspiciously well.'] },
  record_high: { about: 'A parameter reached a value higher than anything in the period before', lines: ['{parameter} reached {value} {time}, higher than anything in the {duration} before.', '{parameter} set a new high of {value} {time}, beating the previous {duration}.'], not: HIGH },
  record_low: { about: 'A parameter reached a value lower than anything in the period before', lines: ['{parameter} went down to {value} {time}, lower than anything in the {duration} before.', '{parameter} set a new low of {value} {time}, under everything in the previous {duration}.'], not: LOW },
  up: { about: 'The average of a parameter is higher than in the period before, by an amount', lines: ['{parameter} averaged {value}, which is {change} higher than the period before.', '{parameter} ran {change} higher than the period before, at {value} on average.'], not: UP },
  down: { about: 'The average of a parameter is lower than in the period before, by an amount', lines: ['{parameter} averaged {value}, which is {change} lower than the period before.', '{parameter} ran {change} lower than the period before, at {value} on average.'], not: DOWN },
  spike: { about: 'One reading of a parameter did not fit the readings around it; it may have been too high or too low, so do not say which', lines: ['{parameter} read {value} {time}, unlike the readings before and after.', '{parameter} read {value} {time}, out of step with everything around that moment.'], not: /\b(rose|surged?|spiked?|fell|dropped|jumped|climbed|peaked|trend)\b/i },
  silence: { about: 'A device sent nothing for a while, starting at a time', lines: ['No data arrived for {duration}, starting {time}.', 'It went silent {time} and stayed that way for {duration}.'] },
  alert: { about: 'An alert with a title was raised a number of times, the first at a time', lines: ['The alert {title} was raised {count}, first {time}.', '{title} came up {count}, starting {time}.'] },
  travel: { about: 'A vehicle covered a distance', lines: ['It covered about {distance}.', 'It put about {distance} behind it.'] },
  pattern: { about: 'A parameter is usually highest around a certain hour of the day', lines: ['Expect the highest {parameter} around {hour}.', 'The daily high of {parameter} usually comes around {hour}.'] },
  steady: { about: 'A parameter hardly changed during the whole period', lines: ['{parameter} stayed close to {value} throughout.', '{parameter} barely moved from {value}.'] },
  peak: { about: 'The highest value of a parameter and when it happened', lines: ['{parameter} peaked at {value} {time}.', '{parameter} got as far as {value} {time}.'] },
  quiet_devices: { about: 'A number of devices have not reported for a day', lines: ['{count} went quiet more than a day ago. Worth a look.', 'Not a word from {count} for over a day. Have a look when you can.'] },
} satisfies Record<string, Phrase>;
export type PhraseKind = keyof typeof PHRASES;
const book: Record<string, Phrase> = PHRASES;

const slots = (s: string) => (s.match(/\{[^}]*\}/g) ?? []).sort().join();

/** A line is only used when it has exactly the right blanks and claims nothing of its own. */
export function usable(kind: PhraseKind, line: unknown): line is string {
  if (typeof line !== 'string' || line.length < 8 || line.length > 150) return false;
  const p = book[kind], bare = line.replace(/\{[^}]*\}/g, '');
  return slots(line) === slots(p.lines[0]) && !/[\d!<>*_`[\]\n—]|https?:/.test(bare) && !/[{}]/.test(bare) && /[.?]$/.test(line) && !p.not?.test(bare)
    // Names can be plural, so nothing may agree with them; and counts already say "4 times".
    && !/\{parameter\} (is|was|has|does|tends|stays|seems)\b|\{count\} (times?|devices?|occasions?|have|has|are|is)\b|\b(at|on|around|since|from|until|by|before|after|in) \{time\}|highest \{parameter\} was/i.test(line)
    && !/\b(because|due to|caused|thanks to|probably|today|yesterday|tonight|last night)\b/i.test(bare);
}

const SYSTEM = `You write short interface sentences for a product that watches devices. The voice is warm, dry and brief: a sharp colleague, never a mascot.
Rules: keep every blank such as {value} exactly as given, each once, and add no other blanks. {time} stands for words such as "on Tuesday at 14:05" or "yesterday at 09:30", so never put "on", "at" or "since" before it. {count} stands for "once", "4 times" or "2 devices", so never write "times" or "devices" after it. {duration} stands for "3 hours", {value} and {change} for a number with its unit. {parameter} is a measurement name that may be singular or plural, so only use past-tense verbs with it such as reached, averaged or peaked, never is, was or has. Read each sentence back with these words filled in: it must be natural English. Never state a cause, a number, a place, a day or advice. No exclamation marks, no emoji, no dashes, plain words, at most 18 words, end with a full stop or a question mark.`;

const DAY = 86_400_000;
let fresh: Partial<Record<PhraseKind, string[]>> = {};
let nextTry = 0;

/** The whole request. A constant, so there is nothing in it to leak. */
export const phraseRequest = () => ({
  system: SYSTEM,
  prompt: `For each kind, write 5 different ways to say it.\n${Object.entries(book).map(([k, p]) => `${k}: ${p.about}. Example: ${p.lines[0]}`).join('\n')}`,
  schema: {
    type: 'OBJECT', required: Object.keys(book),
    properties: Object.fromEntries(Object.keys(book).map(k => [k, { type: 'ARRAY', items: { type: 'STRING' } }])),
  },
  maxTokens: 4000,
});

async function refresh() {
  nextTry = Date.now() + 3_600_000; // a failure is retried in an hour, never on every page view
  try {
    const got = await aiService.json<Record<string, unknown>>(phraseRequest());
    fresh = Object.fromEntries((Object.keys(book) as PhraseKind[]).map(k => [k, (Array.isArray(got[k]) ? got[k] as unknown[] : []).filter((l): l is string => usable(k, l)).slice(0, 5)]));
    nextTry = Date.now() + DAY;
  } catch (err: any) { console.warn('[phrasebook] keeping the built-in lines:', err?.message ?? err); }
}

const hash = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0)!, 16777619); return h >>> 0; };

/** Fill a line. The same seed gives the same wording, so a page does not change its mind on refresh. */
export function say(kind: PhraseKind, values: Record<string, string>, seed: string, used?: Set<string>): string {
  if (aiService.isConfigured() && Date.now() > nextTry) void refresh();
  const all = [...book[kind].lines, ...(fresh[kind] ?? [])], unused = all.filter(l => !used?.has(l)), lines = unused.length ? unused : all;
  const line = lines[hash(seed + kind) % lines.length];
  used?.add(line);
  const text = line.replace(/\{(\w+)\}/g, (_, k) => {
    const v = values[k] ?? '';
    // "Water level" in the middle of a sentence is "water level"; "CO₂" and "PM2.5" stay as they are.
    return k === 'parameter' && !line.startsWith('{') && /^\p{Lu}\p{Ll}/u.test(v) ? v[0].toLowerCase() + v.slice(1) : v;
  });
  return /^\p{Ll}\p{Lu}/u.test(text) ? text : text[0].toUpperCase() + text.slice(1); // pH stays pH
}
