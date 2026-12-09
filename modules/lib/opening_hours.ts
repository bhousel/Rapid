/**
 * Turns the opening hours written on a sign into an OSM `opening_hours` value.
 *
 * Deliberately limited sign-text conversion, not a general opening_hours parser.
 * Consume every selected character or fail; never infer missing days or AM/PM.
 * Explicit sign vocabulary only. No locale, location, network or model inference.
 * Weekday names follow Unicode CLDR; ambiguous abbreviations are rejected.
 *
 * Simon Poole's [OpeningHoursParser](https://github.com/simonpoole/OpeningHoursParser) (MIT) was
 * read as a reference, but nothing is copied from it.
 */

/** What a conversion gives back: the value, or why there isn't one. */
export interface OpeningHoursResult {
  /** The converted text */
  value?: string;
  /** Only the `opening_hours` value, when the text had other lines too */
  hours?: string;
  /** The lines of the text the hours came from */
  evidence?: string;
  /** Why the text couldn't be converted */
  error?: string;
}

const extraDayAliases = [
  'lunedì lun 月曜日 月曜 月 월요일 월 pazartesi pzt hétfő h poniedziałek pon pondělí po pondelok понедельник пн понеділок понеделник ponedjeljak ponedeljak ponedeljek',
  'martedì mar 火曜日 火曜 火 화요일 화 salı sal kedd k wtorek wt úterý út utorok ut вторник вт вівторок utorak uto torek tor',
  'mercoledì mer 水曜日 水曜 水 수요일 수 çarşamba çar szerda sze środa śr středa st streda среда ср середа сряда srijeda sri sreda sre',
  'giovedì gio 木曜日 木曜 木 목요일 목 perşembe per csütörtök cs czwartek czw čtvrtek čt štvrtok št четверг чт четвер четвъртък četvrtak čet četrtek',
  'venerdì ven 金曜日 金曜 金 금요일 금 cuma cum péntek p piątek pt pátek pá piatok pi пятница пт пʼятниця петък petak pet petek',
  'sabato sab 土曜日 土曜 土 토요일 토 cumartesi cmt szombat szo sobota so суббота сб субота събота subota sub sob',
  'domenica dom 日曜日 日曜 日 일요일 일 pazar paz vasárnap v niedziela niedz neděle ne nedeľa воскресенье вс неділя нд неделя nedjelja ned nedelja'
];

const aliases = [
  ['Mo', 'monday mon lunes lun montag lundi segunda segunda-feira seg mandag'],
  ['Tu', 'tuesday tue tues dienstag di mardi mar terca terca-feira ter tirsdag martes'],
  ['We', 'wednesday wed mittwoch mi mercredi mer quarta quarta-feira qua onsdag miercoles'],
  ['Th', 'thursday thu thur thurs donnerstag do jeudi jeu quinta quinta-feira qui torsdag jueves'],
  ['Fr', 'friday fri freitag vendredi ven sexta sexta-feira sex fredag viernes'],
  ['Sa', 'saturday sat samstag samedi sam sabado sab lordag'],
  ['Su', 'sunday sun sonntag so dimanche dim domingo dom sondag']
];

const HEADING = /^(?:opening hours|horario(?: de apertura| de funcionamento)?|horaires|offnungszeiten|apningstider|orari(?:o)?(?: di apertura)?|営業時間|영업\s*시간|calisma saatleri|acilis saatleri|nyitvatartas|godziny otwarcia|oteviraci doba|otvaracie hodiny|режим работы|години роботи|работно време|radno vreme|radno vrijeme|odpiralni cas)\s*:?\s*/u;
const CLOSED = /(?<![\p{L}])(?:closed|off|ferme|fechad[oa]|cerrad[oa]|geschlossen|stengt|chiuso|chiusa|chiusi|kapali|zarva|nieczynne|zamkniete|zavreno|zatvorene|закрыто|выходнои|зачинено|вихіднии|затворено|zatvoreno|zaprto)(?![\p{L}])|定休日|休業|休み|휴무일|휴무/gu;
const DAILY = /^(?:daily|every day|tous les jours|todos os dias|todos los dias|taglich|jeden tag|alle dager|tutti i giorni|毎日|매일|her gun|minden nap|codziennie|denne|ежедневно|щодня|всеки ден|svaki dan|vsak dan)(?=\s|\d|$)/u;

// Each day name (normalized) → its OSM abbreviation, or `null` if it could be two days.
const days = new Map<string, string | null>();
for (const [index, [day, words]] of aliases.entries()) {
  for (const alias of [day.toLowerCase(), ...words.split(' '), ...extraDayAliases[index].split(' ')]) {
    const word = normalizeHoursText(alias);
    days.set(word, days.has(word) && days.get(word) !== day ? null : day);
  }
  const english = words.split(' ')[0];
  days.set(english + 's', day);
}


/**
 * Folds the text to lowercase without accents, with one kind of dash and space.
 * @param input - Text from a sign
 * @return The normalized text
 */
export function normalizeHoursText(input: string): string {
  return input.normalize('NFKC').normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC')
    .toLowerCase().replace(/ı/g, 'i').replace(/ł/g, 'l').replace(/ø/g, 'o')
    .replace(/[’ʼ]/g, '\'').replace(/[–—−~〜～]/g, '-').replace(/ /g, ' ').trim();
}


/**
 * @param line - A normalized line
 * @return `true` if the line is only a heading, like "Opening hours"
 */
function isHoursHeading(line: string): boolean {
  return HEADING.test(line) && !line.replace(HEADING, '');
}


/**
 * @param line - A normalized line
 * @return `true` if the line says the place is always open
 */
function isAlwaysOpen(line: string): boolean {
  return /^(?:24\s*\/\s*7|open 24 hours(?: daily)?|24時間営業|24시간\s*영업)$/.test(line);
}


/**
 * Holidays, ordinal weekdays, seasonal and appointment qualifiers need manual review.
 * @param line - A normalized line
 * @return `true` if the line qualifies the hours in a way this can't convert
 */
function hasHoursCondition(line: string): boolean {
  const nativeRange = line.match(/(\d{1,2})\s*[時시](?:\s*\d{1,2}\s*[分분]|半)?\s*-\s*(\d{1,2})\s*[時시]/u);
  if (nativeRange && !/午前|午後|오전|오후/u.test(line) &&
    Number(nativeRange[1]) <= 12 && Number(nativeRange[2]) <= 12 && Number(nativeRange[2]) < Number(nativeRange[1])) return true;
  return /(?<![\p{L}])(?:except|holidays?|seasonal|summer|winter|appointment|feriados?|saison|feiertag|sauf|feries|vacances|rendez-vous|ete|hiver|festiv\p{L}*|esclus\p{L}*|su appuntamento|bayram\p{L}*|randevu\p{L}*|unnep\p{L}*|kivetel\p{L}*|swiet\p{L}*|svatk\p{L}*|sviatk\p{L}*|празд\p{L}*|свят\p{L}*|празн\p{L}*|praznik\p{L}*)(?![\p{L}])|^(?:ph|sh)\b|on request|祝|第|隔週|予約|不定休|공휴일|격주|째|예약|휴게|점심|(?<![\p{L}])(?:break|pausa|pauza|szunet)(?![\p{L}])/u.test(line);
}


/**
 * Rewrites one line of a sign in a shape that `formatOpeningHours` reads.
 * @param input - A line of text from a sign
 * @return The line, normalized, with its words for "to", "and", "closed" made into symbols
 */
function normalizeScheduleLine(input: string): string {
  let line = normalizeHoursText(input);
  if (isAlwaysOpen(line)) return '24/7';
  line = line.replace(HEADING, '')
    .replace(/^\(([^()\d]+)\)(?=\s|\d)/u, '$1 ')
    .replace(DAILY, 'mo-su ')
    .replace(/^(?:定休日|휴무일)\s*:?\s*(.+)$/u, '$1 off')
    .replace(/^ouvert(?:e|s|es)?\s+/, '').replace(/^(?:du|de|von|fra)\s+/, '')
    .replace(/^apert[oa]\s+/, '').replace(/^dal\s+/, '')
    .replace(/\b(?:de|dalle|das|von|fra)\s+(?=\d)/g, '')
    .replace(/\b(?:to|bis|a|ate|au|al|alle|as|til)\b/g, '-')
    .replace(/\s+(?:do|до)\s+/gu, '-')
    .replace(/\b(?:and|und|et|e|y|ve|es|i|og)\b/g, ',')
    .replace(/\s+non[ -]?stop$/, '')
    .replace(/^(\S+)tol\s+(\S+)ig(?=\s)/, '$1-$2')
    .replace(/^pazartesiden cumaya(?=\s)/, 'pazartesi-cuma')
    .replace(/^(?:с|з|od)\s+/u, '')
    .replace(CLOSED, 'off')
    .replace(/(\d{1,2})\s*[時시]\s*(?:(\d{1,2})\s*[分분]|(半))?/gu, (_, hour, minute, half) => hour + ':' + (half ? '30' : (minute || '00').padStart(2, '0')))
    .replace(/(?:午前|오전)\s*(\d{1,2}(?::\d{2})?)/gu, '$1am')
    .replace(/(?:午後|오후)\s*(\d{1,2}(?::\d{2})?)/gu, '$1pm')
    .replace(/([月火水木金土日](?:曜日|曜)?|[월화수목금토일](?:요일)?)\s*:?\s*(?=\d|off)/gu, '$1 ')
    .replace(/[、・]/g, ',');
  return line.trim();
}


/**
 * @param value - A time, like `9`, `9:30`, `9.30`, `9h30` or `9pm`
 * @param end - Whether it ends a range (only an end can be `24:00`)
 * @return The time as `HH:MM`
 * @throws Error if it isn't a time
 */
function timeValue(value: string, end: boolean): string {
  const match = value.trim().match(/^(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm)?$/);
  if (!match) throw new Error('time');
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  if (match[3]) {
    if (hour < 1 || hour > 12) throw new Error('time');
    hour = hour % 12 + (match[3] === 'pm' ? 12 : 0);
  }
  if (minute > 59 || hour > 24 || (hour === 24 && (!end || minute !== 0))) throw new Error('time');
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}


/**
 * @param value - Days, like `segunda-sexta` or `mon, wed`
 * @return The days as OSM writes them, like `Mo-Fr`
 * @throws Error if a word isn't a day
 */
function daySelector(value: string): string {
  if (/^(daily|every day|tous les jours|todos os dias|taglich)$/.test(value.trim())) return 'Mo-Su';
  const normalized = value.trim().replace(/\.(?=[\s,-]|$)/g, '').replace(/(segunda|terca|quarta|quinta|sexta)-feira/g, '$1').replace(/\s*([,-])\s*/g, '$1');
  const tokens = normalized.split(/([,-])/);
  if (!tokens.length || tokens.length % 2 === 0) throw new Error('days');
  return tokens.map((token, index) => {
    if (index % 2) return token;
    const day = days.get(token);
    if (!day) throw new Error('days');
    return day;
  }).join('');
}


/**
 * @param selector - Days as OSM writes them, like `Mo-Fr,Su`
 * @return The days of the week they cover, 0 for Monday
 * @throws Error if the selector names a day twice
 */
function coveredDays(selector: string): Set<number> {
  const week = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  const covered = new Set<number>();
  for (const part of selector.split(',')) {
    const ends = part.split('-');
    if (ends.length > 2) throw new Error('days');
    const first = week.indexOf(ends[0]);
    const last = ends.length === 2 ? week.indexOf(ends[1]) : first;
    for (let day = first; ; day = (day + 1) % 7) {
      if (covered.has(day)) throw new Error('overlapping days');
      covered.add(day);
      if (day === last) break;
    }
  }
  return covered;
}


/**
 * Converts a schedule, and nothing else, into an `opening_hours` value.
 * @param input - The schedule's lines, like `Monday-Friday 9am-5pm`
 * @return `{ value }`, or `{ error }` if any part of it can't be converted
 */
export function formatOpeningHours(input: string): OpeningHoursResult {
  if (typeof input !== 'string' || !input.trim() || input.length > 4000) return { error: 'Select a short, complete opening-hours schedule.' };
  try {
    if (input.split(/\r?\n/).some(line => hasHoursCondition(normalizeHoursText(line)))) throw new Error('condition');
    const normalized = input.split(/\r?\n/).map(normalizeScheduleLine).join('\n').trim();
    if (/^(?:24\s*\/\s*7|open 24 hours(?: daily)?)$/.test(normalized)) return { value: '24/7' };
    const rules = normalized.split(/[;\n]+/).map(rule => rule.trim()).filter(Boolean);
    const result: string[] = [];
    const covered = new Set<number>();
    for (let index = 0; index < rules.length; index++) {
      let rule = rules[index];
      // A heading alone is harmless; never discard an unknown line.
      if (isHoursHeading(rule)) continue;
      let match = rule.match(/^(.+?)\s*:?\s+(\d.*|closed|off|ferme|fechado|geschlossen)$/);
      if (!match && index + 1 < rules.length) {
        daySelector(rule.replace(/:$/, '')); // Only join a complete weekday line.
        rule += ' ' + rules[++index];
        match = rule.match(/^(.+?)\s*:?\s+(\d.*|closed|off|ferme|fechado|geschlossen)$/);
      }
      if (!match) throw new Error('rule');
      const selector = daySelector(match[1].replace(/:$/, ''));
      for (const day of coveredDays(selector)) {
        if (covered.has(day)) throw new Error('overlapping rules');
        covered.add(day);
      }
      const hours = match[2];
      if (/^(closed|off|ferme|fechado|geschlossen)$/.test(hours)) {
        result.push(`${selector} off`);
        continue;
      }
      const ranges = hours.split(/\s*,\s*/).map(range => {
        const parts = range.split(/\s*-\s*/);
        if (parts.length !== 2) throw new Error('range');
        // Missing one AM/PM suffix is ambiguous (e.g. "9-5pm").
        if (/(?:am|pm)\s*$/.test(parts[0]) !== /(?:am|pm)\s*$/.test(parts[1])) throw new Error('meridiem');
        const start = timeValue(parts[0], false);
        const end = timeValue(parts[1], true);
        if (/^\d{1,2}$/.test(parts[0]) && /^\d{1,2}$/.test(parts[1]) && end < start) throw new Error('ambiguous overnight');
        if (start === end) throw new Error('empty range');
        return `${start}-${end}`;
      });
      result.push(`${selector} ${ranges.join(',')}`);
    }
    if (!result.length) throw new Error('empty');
    return { value: result.join('; ') };
  } catch {
    return { error: 'Could not format these hours reliably. Check the text, days and times; nothing was changed.' };
  }
}


/**
 * Converts the schedule in the text from a whole sign, and keeps the sign's other lines.
 * Keep unrelated text, but never omit an unparsed schedule rule.
 * @param input - Text read from a sign
 * @return `{ value, hours, evidence }`, or `{ error }` if the text has no schedule that can be converted
 */
export function formatOpeningHoursText(input: string): OpeningHoursResult {
  if (typeof input !== 'string' || !input.trim() || input.length > 12000) {
    return { error: 'No readable opening-hours text to format.' };
  }
  const lines = input.split(/\r?\n/);
  const schedule: string[] = [];
  const indexes: number[] = [];
  const dayWords = [...days.keys()].sort((a, b) => b.length - a.length).join('|');
  const dayStart = new RegExp(`^(?:${dayWords})(?=[\\s,.:;-]|$)`, 'i');
  let followingDay = false;
  for (let index = 0; index < lines.length; index++) {
    const original = normalizeHoursText(lines[index]);
    const line = normalizeScheduleLine(lines[index]);
    // A condition anywhere on the sign may qualify otherwise clear hours.
    if (hasHoursCondition(original)) {
      return { error: 'These hours include conditions that need manual review; nothing was changed.' };
    }
    const heading = isHoursHeading(original);
    if (!line && !heading) continue;
    const startsDay = (dayStart.test(line) || /^(?:daily|every day|tous les jours|todos os dias|taglich)\b/.test(line)) && !/^we\s+(?:accept|offer|provide|are|have|do|take|deliver|speak|sell|welcome)\b/.test(line);
    const alwaysOpen = isAlwaysOpen(line);
    const timeLine = /^(?:\d{1,2}(?:[:.h]\d{2})?\s*(?:am|pm)?\s*[-–—−]|closed$|off$|ferme$|fechado$|geschlossen$)/.test(line);
    if (heading || startsDay || alwaysOpen || (followingDay && timeLine)) {
      if (!heading) schedule.push(lines[index]);
      indexes.push(index);
      followingDay = startsDay;
    } else {
      // A free-standing time range could be a lost/unsupported rule.
      const unparsedTimeRange = /(?:^|[^\d])\d{1,2}(?:[:.h]\d{2})?\s*(?:am|pm)?\s*[-–—−]\s*\d{1,2}(?:[:.h]\d{2})?/.test(line);
      const contact = /^(?:phone|shop telephone|telephone|tel|fax|contact|address)\b/.test(line);
      if (timeLine || /^-?\s*\d{1,2}[:.h]\d{2}(?:\s*(?:am|pm))?$/.test(line) || /\b(?:off|closed|ferme|fechado|geschlossen|ruhetag)\b/.test(line) || (unparsedTimeRange && !contact)) return { error: 'A time range has no recognized days; nothing was changed.' };
      followingDay = false;
    }
  }
  if (!schedule.length) return { error: 'No recognizable opening hours found; nothing was changed.' };
  const formatted = formatOpeningHours(schedule.join('\n'));
  if (formatted.error) return formatted;
  const selected = new Set(indexes);
  const output: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (index === indexes[0]) output.push(formatted.value!);
    else if (!selected.has(index)) output.push(lines[index]);
  }
  return { value: output.join('\n'), hours: formatted.value, evidence: indexes.map(index => lines[index]).join('\n') };
}
