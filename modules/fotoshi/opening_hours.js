// Deliberately limited sign-text conversion, not a general opening_hours parser.
// Consume every selected character or fail; never infer missing days or AM/PM.
const aliases = [
    ['Mo', 'monday mon lunes lun montag lundi segunda segunda-feira seg mandag'],
    ['Tu', 'tuesday tue tues dienstag di mardi mar terca terca-feira ter tirsdag martes'],
    ['We', 'wednesday wed mittwoch mi mercredi mer quarta quarta-feira qua onsdag miercoles'],
    ['Th', 'thursday thu thur thurs donnerstag do jeudi jeu quinta quinta-feira qui torsdag jueves'],
    ['Fr', 'friday fri freitag vendredi ven sexta sexta-feira sex fredag viernes'],
    ['Sa', 'saturday sat samstag samedi sam sabado sab lordag'],
    ['Su', 'sunday sun sonntag so dimanche dim domingo dom sondag']
];
const days = new Map();
for (const [day, words] of aliases) {
    for (const word of [day.toLowerCase(), ...words.split(' ')]) days.set(word, day);
    const english = words.split(' ')[0];
    days.set(english + 's', day);
}

function timeValue(value, end) {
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

function daySelector(value) {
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

function coveredDays(selector) {
    const week = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
    const covered = new Set();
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

// Normalize only explicit schedule wording, not arbitrary sign prose or exceptions.
function normalizeScheduleLine(input) {
    return input.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/ø/g, 'o').replace(/[–—−]/g, '-').replace(/\u00a0/g, ' ').trim()
        .replace(/^ouvert(?:e|s|es)?\s+/, '').replace(/^du\s+/, '')
        .replace(/\bde\s+(?=\d)/g, '')
        .replace(/\b(to|bis|a|ate|au)\b/g, '-')
        .replace(/\s+non[ -]?stop$/, '');
}

export function formatOpeningHours(input) {
    if (typeof input !== 'string' || !input.trim() || input.length > 4000) return { error: 'Select a short, complete opening-hours schedule.' };
    try {
        const normalized = input.split(/\r?\n/).map(normalizeScheduleLine).join('\n').trim();
        if (/^(?:24\s*\/\s*7|open 24 hours(?: daily)?)$/.test(normalized)) return { value: '24/7' };
        const rules = normalized.split(/[;\n]+/).map(rule => rule.trim()).filter(Boolean);
        const result = [];
        const covered = new Set();
        for (let index = 0; index < rules.length; index++) {
            let rule = rules[index];
            // A heading alone is harmless; never discard an unknown line.
            if (/^(opening hours|horario|horaires|offnungszeiten)\s*:?$/.test(rule)) continue;
            rule = rule.replace(/\b(and|und|et|e|y)\b/g, ',');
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

// Whole OCR text: keep unrelated text, but never omit an unparsed schedule rule.
export function formatOpeningHoursText(input) {
    if (typeof input !== 'string' || !input.trim() || input.length > 12000) {
        return { error: 'No readable opening-hours text to format.' };
    }
    const lines = input.split(/\r?\n/);
    const schedule = [];
    const indexes = [];
    const dayWords = [...days.keys()].sort((a, b) => b.length - a.length).join('|');
    const dayStart = new RegExp(`^(?:${dayWords})(?=[\\s,.:;-]|$)`, 'i');
    let followingDay = false;
    for (let index = 0; index < lines.length; index++) {
        const line = normalizeScheduleLine(lines[index]);
        if (!line) continue;
        // A condition anywhere on the sign may qualify otherwise clear hours.
        if (/\b(except|holiday|holidays|seasonal|summer|winter|appointment|feriados?|saison|feiertag|sauf|feries|vacances|rendez-vous|ete|hiver)\b/.test(line) || /^(ph|sh)\b/.test(line) || /\bon request\b/.test(line)) {
            return { error: 'These hours include conditions that need manual review; nothing was changed.' };
        }
        const heading = /^(opening hours|horario|horaires|offnungszeiten)\s*:?$/.test(line);
        const startsDay = (dayStart.test(line) || /^(?:daily|every day|tous les jours|todos os dias|taglich)\b/.test(line)) && !/^we\s+(?:accept|offer|provide|are|have|do|take|deliver|speak|sell|welcome)\b/.test(line);
        const alwaysOpen = /^(?:24\s*\/\s*7|open 24 hours(?: daily)?)$/.test(line);
        const timeLine = /^(?:\d{1,2}(?:[:.h]\d{2})?\s*(?:am|pm)?\s*[-–—−]|closed$|off$|ferme$|fechado$|geschlossen$)/.test(line);
        if (heading || startsDay || alwaysOpen || (followingDay && timeLine)) {
            if (!heading) schedule.push(lines[index]);
            indexes.push(index);
            followingDay = startsDay;
        } else {
            // A free-standing time range could be a lost/unsupported rule.
            const unparsedTimeRange = /(?:^|[^\d])\d{1,2}(?:[:.h]\d{2})?\s*(?:am|pm)?\s*[-–—−]\s*\d{1,2}(?:[:.h]\d{2})?/.test(line);
            const contact = /^(?:phone|shop telephone|telephone|tel|fax|contact|address)\b/.test(line);
            if (timeLine || /^-?\s*\d{1,2}[:.h]\d{2}(?:\s*(?:am|pm))?$/.test(line) || /\b(?:closed|ferme|fechado|geschlossen|ruhetag)\b/.test(line) || (unparsedTimeRange && !contact)) return { error: 'A time range has no recognized days; nothing was changed.' };
            followingDay = false;
        }
    }
    if (!schedule.length) return { error: 'No recognizable opening hours found; nothing was changed.' };
    const formatted = formatOpeningHours(schedule.join('\n'));
    if (formatted.error) return formatted;
    const selected = new Set(indexes);
    const output = [];
    for (let index = 0; index < lines.length; index++) {
        if (index === indexes[0]) output.push(formatted.value);
        else if (!selected.has(index)) output.push(lines[index]);
    }
    return { value: output.join('\n'), hours: formatted.value, evidence: indexes.map(index => lines[index]).join('\n') };
}
