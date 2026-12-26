// Explicit sign vocabulary only. No locale, location, network or model inference.
// Weekday names follow Unicode CLDR; ambiguous abbreviations are rejected by the caller.
export const extraDayAliases = [
    'lunedì lun 月曜日 月曜 月 월요일 월 pazartesi pzt hétfő h poniedziałek pon pondělí po pondelok понедельник пн понеділок понеделник ponedjeljak ponedeljak ponedeljek',
    'martedì mar 火曜日 火曜 火 화요일 화 salı sal kedd k wtorek wt úterý út utorok ut вторник вт вівторок utorak uto torek tor',
    'mercoledì mer 水曜日 水曜 水 수요일 수 çarşamba çar szerda sze środa śr středa st streda среда ср середа сряда srijeda sri sreda sre',
    'giovedì gio 木曜日 木曜 木 목요일 목 perşembe per csütörtök cs czwartek czw čtvrtek čt štvrtok št четверг чт четвер четвъртък četvrtak čet četrtek',
    'venerdì ven 金曜日 金曜 金 금요일 금 cuma cum péntek p piątek pt pátek pá piatok pi пятница пт пʼятниця петък petak pet petek',
    'sabato sab 土曜日 土曜 土 토요일 토 cumartesi cmt szombat szo sobota so суббота сб субота събота subota sub sob',
    'domenica dom 日曜日 日曜 日 일요일 일 pazar paz vasárnap v niedziela niedz neděle ne nedeľa воскресенье вс неділя нд неделя nedjelja ned nedelja'
];

export function normalizeHoursText(input: string) {
    return input.replace(/([2-6]\.?)ª/g, '$1°').normalize('NFKC').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
        .toLowerCase().replace(/ı/g, 'i').replace(/ł/g, 'l').replace(/ø/g, 'o')
        .replace(/[’ʼ]/g, '\'').replace(/[–—−~〜～]/g, '-').replace(/\u00a0/g, ' ').trim();
}

const heading = /^(?:opening hours|horarios?(?: de apertura| de abertura| de funcionamento)?|horaires|offnungszeiten|apningstider|orari(?:o)?(?: di apertura)?|営業時間|영업\s*시간|calisma saatleri|acilis saatleri|nyitvatartas|godziny otwarcia|oteviraci doba|otvaracie hodiny|режим работы|години роботи|работно време|radno vreme|radno vrijeme|odpiralni cas)\s*:?\s*/u;
const closed = /(?<![\p{L}])(?:closed|off|ferme|fechad[oa]|encerrad[oa]|cerrad[oa]|geschlossen|stengt|chiuso|chiusa|chiusi|kapali|zarva|nieczynne|zamkniete|zavreno|zatvorene|закрыто|выходнои|зачинено|вихіднии|затворено|zatvoreno|zaprto)(?![\p{L}])|定休日|休業|休み|휴무일|휴무/gu;
const daily = /^(?:daily|every day|tous les jours|todos os dias|todos los dias|taglich|jeden tag|alle dager|tutti i giorni|毎日|매일|her gun|minden nap|codziennie|denne|ежедневно|щодня|всеки ден|svaki dan|vsak dan)(?=\s|\d|$)/u;

export function isHoursHeading(line: string) { return heading.test(line) && !line.replace(heading, ''); }
export function isAlwaysOpen(line: string) { return /^(?:24\s*\/\s*7|open 24 hours(?: daily)?|24時間営業|24시간\s*영업)$/.test(line); }

export function hasHoursCondition(line: string) {
    const nativeRange = line.match(/(\d{1,2})\s*[時시](?:\s*\d{1,2}\s*[分분]|半)?\s*-\s*(\d{1,2})\s*[時시]/u);
    if (nativeRange && !/午前|午後|오전|오후/u.test(line) &&
        Number(nativeRange[1]) <= 12 && Number(nativeRange[2]) <= 12 && Number(nativeRange[2]) < Number(nativeRange[1])) return true;
    // Holidays, ordinal weekdays, seasonal and appointment qualifiers need manual review.
    return /(?<![\p{L}])(?:except|holidays?|seasonal|summer|winter|appointment|feriados?|saison|feiertag|sauf|feries|vacances|rendez-vous|ete|hiver|festiv\p{L}*|esclus\p{L}*|su appuntamento|bayram\p{L}*|randevu\p{L}*|unnep\p{L}*|kivetel\p{L}*|swiet\p{L}*|svatk\p{L}*|sviatk\p{L}*|празд\p{L}*|свят\p{L}*|празн\p{L}*|praznik\p{L}*)(?![\p{L}])|^(?:ph|sh)\b|on request|祝|第|隔週|予約|不定休|공휴일|격주|째|예약|휴게|점심|(?<![\p{L}])(?:break|pausa|pauza|szunet)(?![\p{L}])/u.test(line);
}

export function normalizeScheduleLine(input: string) {
    let line = normalizeHoursText(input);
    if (isAlwaysOpen(line)) return '24/7';
    line = line.replace(heading, '')
        .replace(/\b([2-6])(?:\s*[-.]?\s*°\s*(?:-?\s*feira)?|\s*-\s*feira)(?![\p{L}\d])/gu, (_, day) =>
            ['mo', 'tu', 'we', 'th', 'fr'][Number(day) - 2])
        .replace(/^(?:encerrad[oa]s?|fechad[oa]s?|encerra|fecha)\s+a(?:o|os|s)\s+(.+)$/, '$1 off')
        .replace(/\b(\d{1,2})\s*h\s*(?:(\d{2})(?!\d))?(?![\p{L}\d])/gu, (_, hour, minute) =>
            hour + ':' + (minute || '00'))
        .replace(/^\(([^()\d]+)\)(?=\s|\d)/u, '$1 ')
        .replace(daily, 'mo-su ')
        .replace(/^(?:定休日|휴무일)\s*:?\s*(.+)$/u, '$1 off')
        .replace(/^ouvert(?:e|s|es)?\s+/, '').replace(/^(?:du|de|von|fra)\s+/, '')
        .replace(/^apert[oa]\s+/, '').replace(/^dal\s+/, '')
        .replace(/,\s*(?=das?\s+\d)/g, ' ')
        .replace(/\b(?:de|dalle|das|da|von|fra)\s+(?=\d)/g, '')
        .replace(/\b(?:to|bis|a|ate|au|al|alle|as|til)\b/g, '-')
        .replace(/\s+(?:do|до)\s+/gu, '-')
        .replace(/\b(?:and|und|et|e|y|ve|es|i|og)\b/g, ',')
        .replace(/\s+non[ -]?stop$/, '')
        .replace(/^(\S+)tol\s+(\S+)ig(?=\s)/, '$1-$2')
        .replace(/^pazartesiden cumaya(?=\s)/, 'pazartesi-cuma')
        .replace(/^(?:с|з|od)\s+/u, '')
        .replace(closed, 'off')
        .replace(/(\d{1,2})\s*[時시]\s*(?:(\d{1,2})\s*[分분]|(半))?/gu, (_, hour, minute, half) => hour + ':' + (half ? '30' : (minute || '00').padStart(2, '0')))
        .replace(/(?:午前|오전)\s*(\d{1,2}(?::\d{2})?)/gu, '$1am')
        .replace(/(?:午後|오후)\s*(\d{1,2}(?::\d{2})?)/gu, '$1pm')
        .replace(/([月火水木金土日](?:曜日|曜)?|[월화수목금토일](?:요일)?)\s*:?\s*(?=\d|off)/gu, '$1 ')
        .replace(/[、・]/g, ',');
    return line.trim();
}
