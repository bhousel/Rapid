import { describe, it, expect } from 'bun:test';
import { formatOpeningHours, formatOpeningHoursText } from '../../../modules/lib/opening_hours.ts';

const examples = [
  ['English', 'Opening hours\nMonday-Friday 09:00-18:00\nSunday closed', 'Mo-Fr 09:00-18:00; Su off'],
  ['Spanish', 'Horario de apertura\nDe lunes a viernes de 09:00 a 18:00\nDomingo cerrado', 'Mo-Fr 09:00-18:00; Su off'],
  ['Portuguese', 'Horário de funcionamento\nSegunda a sexta das 09:00 às 18:00\nDomingo fechado', 'Mo-Fr 09:00-18:00; Su off'],
  ['German', 'Öffnungszeiten\nVon Montag bis Freitag von 09:00 bis 18:00\nSonntag geschlossen', 'Mo-Fr 09:00-18:00; Su off'],
  ['Norwegian', 'Åpningstider\nFra mandag til fredag fra 09:00 til 18:00\nSøndag stengt', 'Mo-Fr 09:00-18:00; Su off'],
  ['Italian', 'Orari di apertura\nDal lunedì al venerdì dalle 09:00 alle 12:30 e dalle 14:00 alle 18:00\nDomenica chiuso', 'Mo-Fr 09:00-12:30,14:00-18:00; Su off'],
  ['Italian', 'Lun-Ven 09:00-18:00\nSab 10:00-14:00\nDom chiuso', 'Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off'],
  ['Italian', 'Tutti i giorni 08:00-20:00', 'Mo-Su 08:00-20:00'],
  ['Japanese', '営業時間\n月曜日〜金曜日 09:00〜18:00\n土曜日 10:00〜14:00\n日曜日 休み', 'Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off'],
  ['Japanese', '月〜金 ９：００～１８：００\n土 １０：００～１４：００\n日 定休日', 'Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off'],
  ['Japanese', '月曜日〜土曜日 午前9時〜午後6時', 'Mo-Sa 09:00-18:00'],
  ['Japanese', '月曜日 9時30分〜18時30分', 'Mo 09:30-18:30'],
  ['Japanese', '月曜日 9時半〜18時半', 'Mo 09:30-18:30'],
  ['Japanese', '毎日 09:00〜18:00', 'Mo-Su 09:00-18:00'],
  ['Japanese', '定休日：日曜日', 'Su off'],
  ['Japanese', '24時間営業', '24/7'],
  ['Korean', '영업시간\n월요일~금요일 09:00~18:00\n토요일 10:00~14:00\n일요일 휴무', 'Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off'],
  ['Korean', '월~금 09:00~18:00\n토 10:00~14:00\n일 휴무', 'Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off'],
  ['Korean', '월요일~토요일 오전 9시~오후 6시', 'Mo-Sa 09:00-18:00'],
  ['Korean', '월요일 9시 30분~18시 30분', 'Mo 09:30-18:30'],
  ['Korean', '매일 09:00~18:00', 'Mo-Su 09:00-18:00'],
  ['Korean', '휴무일: 일요일', 'Su off'],
  ['Korean', '24시간 영업', '24/7'],
  ['Korean', '(월~금) 09:00~18:00', 'Mo-Fr 09:00-18:00'],
  ['Japanese', '（月〜金）９：００〜１８：００', 'Mo-Fr 09:00-18:00'],
  ['Turkish', 'Çalışma saatleri\nPazartesi-Cuma 09:00-18:00\nPazar kapalı', 'Mo-Fr 09:00-18:00; Su off'],
  ['Turkish', 'Pazartesiden Cumaya 09:00-18:00', 'Mo-Fr 09:00-18:00'],
  ['Turkish', 'Pzt-Cum 09:00-18:00\nCmt 10:00-14:00\nPaz kapalı', 'Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off'],
  ['Turkish', 'Her gün 09:00-18:00', 'Mo-Su 09:00-18:00'],
  ['Hungarian', 'Nyitvatartás\nHétfő-Péntek 09:00-18:00\nVasárnap zárva', 'Mo-Fr 09:00-18:00; Su off'],
  ['Hungarian', 'Hétfőtől péntekig 09:00-18:00', 'Mo-Fr 09:00-18:00'],
  ['Hungarian', 'H-P 09:00-18:00\nSzo 10:00-14:00\nV zárva', 'Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off'],
  ['Polish', 'Godziny otwarcia\nPoniedziałek-Piątek 09:00-18:00\nNiedziela nieczynne', 'Mo-Fr 09:00-18:00; Su off'],
  ['Polish', 'Pon. do Pt. 09:00-18:00', 'Mo-Fr 09:00-18:00'],
  ['Czech', 'Otevírací doba\nPondělí-Pátek 09:00-18:00\nNeděle zavřeno', 'Mo-Fr 09:00-18:00; Su off'],
  ['Slovak', 'Otváracie hodiny\nPondelok-Piatok 09:00-18:00\nNedeľa zatvorené', 'Mo-Fr 09:00-18:00; Su off'],
  ['Russian', 'Режим работы\nПонедельник-Пятница 09:00-18:00\nВоскресенье закрыто', 'Mo-Fr 09:00-18:00; Su off'],
  ['Russian', 'Воскресенье выходной', 'Su off'],
  ['Ukrainian', "Години роботи\nПонеділок-Пʼятниця 09:00-18:00\nНеділя зачинено", 'Mo-Fr 09:00-18:00; Su off'],
  ['Ukrainian', 'Неділя вихідний', 'Su off'],
  ['Bulgarian', 'Работно време\nПонеделник-Петък 09:00-18:00\nНеделя затворено', 'Mo-Fr 09:00-18:00; Su off'],
  ['Croatian', 'Radno vrijeme\nPonedjeljak-Petak 09:00-18:00\nNedjelja zatvoreno', 'Mo-Fr 09:00-18:00; Su off'],
  ['Serbian Latin', 'Radno vreme\nPonedeljak-Petak 09:00-18:00\nNedelja zatvoreno', 'Mo-Fr 09:00-18:00; Su off'],
  ['Slovenian', 'Odpiralni čas\nPonedeljek-Petek 09:00-18:00\nNedelja zaprto', 'Mo-Fr 09:00-18:00; Su off']
];

describe('opening hours from signs', () => {
  it('formats explicit hours and preserves unrelated text', () => {
    expect(formatOpeningHours('Monday-Friday 9am-5pm').value).toBe('Mo-Fr 09:00-17:00');
    const output = formatOpeningHoursText('Shop telephone +351 123456789\nMonday-Friday 9am-5pm');
    expect(output.value).toContain('Shop telephone +351 123456789');
    expect(output.value).toContain('Mo-Fr 09:00-17:00');
    expect(formatOpeningHours('Mon-Fri 9-5pm').error).toBeTruthy();
  });

  it('formats a French sign while rejecting omitted exceptions', () => {
    const sign = 'Ouvert du lundi au samedi\nde 6h30 à 19h30 non-stop';
    expect(formatOpeningHours(sign).value).toBe('Mo-Sa 06:30-19:30');
    expect(formatOpeningHoursText(sign).hours).toBe('Mo-Sa 06:30-19:30');
    expect(formatOpeningHoursText(sign + '\nsauf jours fériés').error).toBeTruthy();
  });


  it('does not mistake a breakfast business name for a break condition', () => {
    expect(formatOpeningHoursText('Breakfast Cafe\nMonday-Friday 09:00-18:00').value).toBe('Breakfast Cafe\nMo-Fr 09:00-18:00');
  });
  it.each(['en', 'fr', 'de', 'es', 'pt', 'nb', 'it', 'ja', 'ko', 'tr', 'hu', 'pl', 'cs', 'sk', 'ru', 'uk', 'bg', 'hr', 'sr-Latn', 'sl'])('maps all seven full CLDR weekday names in %s', locale => {
    const names = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
    for (const [index, expected] of ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].entries()) {
      const name = names.format(new Date(Date.UTC(2024, 0, 1 + index)));
      expect(formatOpeningHours(name + ' 09:00-18:00')).toEqual({ value: expected + ' 09:00-18:00' });
    }
  });
  it.each(examples)('%s: selected and whole-text conversion of %s', (_, input, expected) => {
    expect(formatOpeningHours(input)).toEqual({ value: expected });
    expect(formatOpeningHoursText(input).hours).toBe(expected);
    const wrapped = formatOpeningHoursText('Example shop\n' + input + '\nTel: +123456789');
    expect(wrapped.hours).toBe(expected);
    expect(wrapped.value).toBe('Example shop\n' + expected + '\nTel: +123456789');
  });

  it.each([
    'festivi esclusi', 'solo su appuntamento', '祝日は休業', '第2月曜日休み', '予約制', '不定休',
    '공휴일 휴무', '둘째 월요일 휴무', '예약제', '점심시간 12:00~13:00',
    'Bayram günleri kapalı', 'Ünnepnapokon zárva', 'Święta nieczynne', 'Ve svátky zavřeno',
    'Sviatky zatvorené', 'В праздничные дни закрыто', 'Святкові дні зачинено', 'Prazniki zaprto'
  ])('never drops an exception: %s', exception => {
    const input = 'Mo-Fr 09:00-18:00\n' + exception;
    expect(formatOpeningHours(input)).toHaveProperty('error');
    expect(formatOpeningHoursText(input)).toHaveProperty('error');
  });

  it.each([
    'so 09:00-18:00', 'st 09:00-18:00', '月〜金 午前9時〜6時', '월~금 오전9시~6시',
    '月〜金 25:00〜26:00', 'Lun-Ven 9-5', '平日 09:00〜18:00', '평일 09:00~18:00',
    '月〜金 9時〜5時', '월~금 9시~5시',
    '月 09:00〜18:00\n火 09:00〜18:00\n火 10:00〜12:00'
  ])('fails on ambiguity rather than guessing: %s', input => {
    expect(formatOpeningHours(input)).toHaveProperty('error');
    expect(formatOpeningHoursText(input)).toHaveProperty('error');
  });

  it('keeps adjacent Japanese weekday lists and midnight periods explicit', () => {
    expect(formatOpeningHours('月・水・金 22時〜翌2時')).toHaveProperty('error');
    expect(formatOpeningHours('月・水・金 22:00〜02:00').value).toBe('Mo,We,Fr 22:00-02:00');
    expect(formatOpeningHours('월요일 오전12시~오후12시').value).toBe('Mo 00:00-12:00');
  });
});
