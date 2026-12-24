import { addDays, todayISO, TIMEZONE } from "./nanti-utils";
import { normalizeCasualIndonesian } from "./nanti-language";

const DAY_NAMES_ID = ["minggu", "senin", "selasa", "rabu", "kamis", "jumat", "sabtu"];
const DAY_NAMES_EN = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_NAMES_ID = [
  "januari",
  "februari",
  "maret",
  "april",
  "mei",
  "juni",
  "juli",
  "agustus",
  "september",
  "oktober",
  "november",
  "desember",
];
const MONTH_NAMES_EN = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

export interface DateParseResult {
  date: string | null;
  time: string | null;
  confidence: number;
  raw: string;
}

function getCurrentYear(): number {
  const d = new Date();
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, year: "numeric" }).format(d),
  );
}

function getDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

function getNextWeekday(targetDay: number): string {
  const today = todayISO();
  const current = getDayOfWeek(today);
  let diff = targetDay - current;
  if (diff <= 0) diff += 7;
  return addDays(today, diff);
}

// "senin depan" / "jumat depan" = that weekday in next calendar week (weeks start Monday).
// On a Friday, "jumat depan" is 7 days away and "senin depan" is 3 days away.
function getWeekdayNextWeek(targetDay: number): string {
  const today = todayISO();
  const current = getDayOfWeek(today);
  const daysToNextMonday = ((8 - current) % 7) || 7;
  const offsetFromMonday = (targetDay + 6) % 7;
  return addDays(today, daysToNextMonday + offsetFromMonday);
}

// Weekday mentioned next to "minggu depan" / "next week" ("rabu minggu depan").
// Index 0 ("minggu") is skipped because it is the week word itself.
function findWeekdayIndex(lower: string): number | null {
  for (let i = 1; i < DAY_NAMES_ID.length; i++) {
    if (new RegExp(`\\b${DAY_NAMES_ID[i]}\\b`).test(lower)) return i;
  }
  for (let i = 0; i < DAY_NAMES_EN.length; i++) {
    if (new RegExp(`\\b${DAY_NAMES_EN[i]}\\b`).test(lower)) return i;
  }
  return null;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addMonths(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const day = Math.min(d!, daysInMonth(year, month));
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const PERIOD_DEFAULT_TIME: Record<string, string> = {
  pagi: "08:00",
  subuh: "05:00",
  siang: "12:00",
  sore: "17:00",
  malam: "20:00",
};

const SETENGAH_WORD_NUMBERS: Record<string, number> = {
  satu: 1,
  dua: 2,
  tiga: 3,
  empat: 4,
  lima: 5,
  enam: 6,
  tujuh: 7,
  delapan: 8,
  sembilan: 9,
  sepuluh: 10,
  sebelas: 11,
  "dua belas": 12,
};

const DAY_PART_ALIASES: Record<string, string> = {
  subuh: "pagi",
  ashar: "sore",
  asar: "sore",
  maghrib: "malam",
  magrib: "malam",
  isya: "malam",
  isa: "malam",
};

function lastDayPeriod(text: string): string | undefined {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  for (let i = words.length - 1; i >= 0; i--) {
    const word = words[i]!;
    if (["pagi", "siang", "sore", "malam"].includes(word)) return word;
    if (DAY_PART_ALIASES[word]) return DAY_PART_ALIASES[word];
  }
  return undefined;
}

function parseTime(text: string): string | null {
  const normalize = (hourValue: string, minuteValue?: string, periodValue?: string) => {
    let hour = parseInt(hourValue, 10);
    const minute = minuteValue ? parseInt(minuteValue, 10) : 0;
    const period = (periodValue || "").toLowerCase();

    if (period === "siang") {
      // "jam 11 siang" is late morning; only 1-6 roll into the afternoon.
      if (hour >= 1 && hour <= 6) hour += 12;
    } else if (period === "malam" && hour <= 4) {
      // "jam 2 malam" means 02:00, "jam 12 malam" means midnight.
    } else if (period === "malam" && hour === 12) {
      hour = 0;
    } else if (period === "sore" || period === "pm" || period === "malam") {
      if (hour < 12) hour += 12;
    } else if (period === "pagi" || period === "am") {
      if (hour === 12) hour = 0;
    }

    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  };

  const labelled =
    /\b(?:jam|pukul)\s+(\d{1,2})(?:[.:](\d{2}))?(?:\s*(pagi|siang|sore|malam|am|pm))?\b/i.exec(
      text,
    );
  if (labelled) {
    // The day part often comes before the clock: "besok sore jam 4", "abis isya jam 8".
    const leadingPeriod = labelled[3] ? undefined : lastDayPeriod(text.slice(0, labelled.index));
    return normalize(labelled[1]!, labelled[2], labelled[3] ?? leadingPeriod);
  }

  const adjacentPeriod = (match: RegExpExecArray, suffix?: string) =>
    suffix ?? /\b(pagi|siang|sore|malam)\s+(?:(?:jam|pukul)\s+)?$/i.exec(text.slice(0, match.index))?.[1];

  // Indonesian "setengah tiga" = half to three = 02:30 (also word numbers: "setengah tujuh")
  const setengah =
    /\bsetengah\s+(\d{1,2}|dua belas|sebelas|sepuluh|sembilan|delapan|tujuh|enam|lima|empat|tiga|dua|satu)(?:\s*(pagi|siang|sore|malam|am|pm))?\b/i.exec(
      text,
    );
  if (setengah) {
    const raw = setengah[1]!.toLowerCase();
    const hour = /^\d+$/.test(raw) ? parseInt(raw, 10) : SETENGAH_WORD_NUMBERS[raw];
    if (hour != null) {
      const period = adjacentPeriod(setengah, setengah[2])?.toLowerCase();
      const previousHour = hour === 1 && (period === "siang" || period === "pm") ? 12 : hour - 1;
      return normalize(String(previousHour), "30", period);
    }
  }

  const clock =
    /\b(\d{1,2})[.:](\d{2})(?:\s*(pagi|siang|sore|malam|am|pm))?\b/i.exec(text);
  if (clock) return normalize(clock[1]!, clock[2], adjacentPeriod(clock, clock[3]));

  // English meridiem without "jam": "2 pm", "10am", "at 3PM".
  // Runs after the clock rule and ignores digits glued to ":"/"." so the minutes
  // in "4:15 pm" are not mistaken for the hour.
  const bareMeridiem = /(?<![:\d.])\b(\d{1,2})\s*(am|pm)\b/i.exec(text);
  if (bareMeridiem) return normalize(bareMeridiem[1]!, undefined, bareMeridiem[2]);

  // Prayer-time anchors common in Indonesian chat: "abis maghrib", "setelah isya".
  // Defaults are rough Jakarta times shortly after each prayer; the user can edit them.
  const prayer =
    /\b(?:abis|habis|setelah|sesudah|bada|ba'da|selesai)\s+(subuh|shubuh|dzuhur|zuhur|zhuhur|lohor|ashar|asar|maghrib|magrib|isya|isa)\b/i.exec(
      text,
    );
  if (prayer) return PRAYER_AFTER_TIME[prayer[1]!.toLowerCase()] ?? null;

  return null;
}

const PRAYER_AFTER_TIME: Record<string, string> = {
  subuh: "05:30",
  shubuh: "05:30",
  dzuhur: "12:30",
  zuhur: "12:30",
  zhuhur: "12:30",
  lohor: "12:30",
  ashar: "15:30",
  asar: "15:30",
  maghrib: "18:30",
  magrib: "18:30",
  isya: "19:30",
  isa: "19:30",
};

function parseMonthDay(
  text: string,
): { month: number; day: number | null; year?: number } | null {
  const lower = text.toLowerCase();

  // The day number must sit directly beside the month name ("28 agustus" / "agustus 28")
  // and the month must be a whole word. This stops an unrelated digit
  // ("jam 10 di bulan mei") from being read as a day, and stops "may" from matching
  // inside "maybe". An optional 4-digit year may follow: "28 agustus 2026".
  const tryMonths = (names: string[]) => {
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      const before = new RegExp(`\\b(\\d{1,2})\\s+${name}\\b(?:\\s+(\\d{4})\\b)?`).exec(lower);
      if (before) {
        return {
          month: i + 1,
          day: parseInt(before[1]!, 10),
          year: before[2] ? parseInt(before[2], 10) : undefined,
        };
      }
      const after = new RegExp(
        `\\b${name}\\b(?:\\s+(\\d{1,2})\\b)?(?:\\s+(\\d{4})\\b)?`,
      ).exec(lower);
      // Require a day or a year next to the month; a bare month ("saya suka mei")
      // is not a date.
      if (after && (after[1] !== undefined || after[2] !== undefined)) {
        return {
          month: i + 1,
          day: after[1] ? parseInt(after[1], 10) : null,
          year: after[2] ? parseInt(after[2], 10) : undefined,
        };
      }
    }
    return null;
  };

  const indonesian = tryMonths(MONTH_NAMES_ID);
  if (indonesian) return indonesian;

  const english = tryMonths(MONTH_NAMES_EN);
  if (english) return english;

  // Try "tanggal 28" with implied month
  const dateMatch = /tanggal\s+(\d{1,2})/.exec(lower);
  if (dateMatch) {
    return { month: -1, day: parseInt(dateMatch[1]!, 10) }; // month=-1 means current month
  }

  return null;
}

export function parseIndonesianDate(text: string): DateParseResult {
  const normalizedText = normalizeCasualIndonesian(text);
  const lower = normalizedText.toLowerCase().trim();
  const today = todayISO();
  const year = getCurrentYear();
  const time = parseTime(normalizedText);

  // "hari ini"
  if (/\bhari\s+ini\b/.test(lower)) {
    return { date: today, time, confidence: 1.0, raw: normalizedText };
  }

  // English: "day after tomorrow" before "tomorrow"
  if (/\bday\s+after\s+tomorrow\b/.test(lower)) {
    return { date: addDays(today, 2), time, confidence: 1.0, raw: normalizedText };
  }

  if (/\b(tomorrow|tmrw|tmr)\b/.test(lower)) {
    return { date: addDays(today, 1), time, confidence: 1.0, raw: normalizedText };
  }

  if (/\btonight\b/.test(lower)) {
    return { date: today, time: time || PERIOD_DEFAULT_TIME["malam"]!, confidence: 0.9, raw: normalizedText };
  }

  if (/\btoday\b/.test(lower)) {
    return { date: today, time, confidence: 1.0, raw: normalizedText };
  }

  // "besok" and common chat shorthand ("bsk")
  if (/\b(besok|bsk)\b/.test(lower)) {
    return { date: addDays(today, 1), time, confidence: 1.0, raw: normalizedText };
  }

  // "lusa"
  if (/\blusa\b/.test(lower)) {
    return { date: addDays(today, 2), time, confidence: 1.0, raw: normalizedText };
  }

  // "nanti sore", "nanti malam", "nanti pagi" = today
  const nantiPeriod = /\bnanti\s+(pagi|siang|sore|malam)\b/.exec(lower);
  if (nantiPeriod) {
    return {
      date: today,
      time: time || PERIOD_DEFAULT_TIME[nantiPeriod[1]!] || null,
      confidence: 0.9,
      raw: normalizedText,
    };
  }

  // "sore ini", "malam ini", "pagi ini" = today
  const iniPeriod = /\b(pagi|siang|sore|malam)\s+ini\b/.exec(lower);
  if (iniPeriod) {
    return {
      date: today,
      time: time || PERIOD_DEFAULT_TIME[iniPeriod[1]!] || null,
      confidence: 0.9,
      raw: normalizedText,
    };
  }

  // "3 hari lagi", "5 hari lagi"
  const daysLaterMatch = /(\d+)\s+hari\s+lagi/.exec(lower);
  if (daysLaterMatch) {
    const days = parseInt(daysLaterMatch[1], 10);
    return { date: addDays(today, days), time, confidence: 0.95, raw: normalizedText };
  }

  // "minggu depan" / "next week" = next week same day,
  // or the named weekday of next week ("rabu minggu depan", "next week tuesday")
  if (/minggu\s+depan|\bnext\s+week\b/.test(lower)) {
    const weekday = findWeekdayIndex(lower);
    if (weekday != null) {
      return { date: getWeekdayNextWeek(weekday), time, confidence: 0.85, raw: normalizedText };
    }
    return { date: addDays(today, 7), time, confidence: 0.85, raw: normalizedText };
  }

  // "bulan depan" = same day next month
  if (/bulan\s+depan/.test(lower)) {
    // "tanggal 3 bulan depan" names the day; plain "bulan depan" keeps today's day.
    const dayNext = /tanggal\s+(\d{1,2})\b/.exec(lower);
    if (dayNext) {
      const [ty, tm] = today.split("-").map(Number) as [number, number];
      const ny = tm === 12 ? ty + 1 : ty;
      const nm = tm === 12 ? 1 : tm + 1;
      const d = Math.min(parseInt(dayNext[1]!, 10), daysInMonth(ny, nm));
      if (d >= 1) {
        return {
          date: `${ny}-${String(nm).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
          time,
          confidence: 0.9,
          raw: normalizedText,
        };
      }
    }
    return { date: addMonths(today, 1), time, confidence: 0.8, raw: normalizedText };
  }

  // "akhir bulan" / "end of the month" = last day of the current Jakarta month
  const [todayYear, todayMonth] = today.split("-").map(Number) as [number, number];
  if (/akhir\s+bul(an)?|\bend\s+of\s+(?:the\s+)?month\b/.test(lower)) {
    const lastDayStr = `${todayYear}-${String(todayMonth).padStart(2, "0")}-${String(daysInMonth(todayYear, todayMonth)).padStart(2, "0")}`;
    return { date: lastDayStr, time, confidence: 0.85, raw: normalizedText };
  }

  // "awal bulan" = the 1st; once the 1st has passed it means next month's 1st
  if (/awal\s+bul(an)?/.test(lower)) {
    const firstDay = `${todayYear}-${String(todayMonth).padStart(2, "0")}-01`;
    const date = firstDay < today ? addMonths(firstDay, 1) : firstDay;
    return { date, time, confidence: 0.85, raw: normalizedText };
  }

  // "tanggal 28", "28 agustus", "28 agustus 2026" — explicit dates win over weekday names
  const monthDay = parseMonthDay(lower);
  if (monthDay) {
    const impliedMonth = monthDay.month === -1;
    const explicitYear = monthDay.year;
    let m = impliedMonth ? new Date().getMonth() + 1 : monthDay.month;
    let y = explicitYear ?? year;
    const day = monthDay.day ?? 1;
    const build = () =>
      `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    let dateStr = build();

    // Only roll forward when the user did not give an explicit year.
    // Day already passed: roll to next month (implied) or next year (explicit month)
    if (explicitYear === undefined && dateStr < today) {
      if (impliedMonth) {
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
      } else {
        y += 1;
      }
      dateStr = build();
    }

    // Day does not exist in that month (e.g. "31" in September): roll forward
    while (day > daysInMonth(y, m)) {
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
      dateStr = build();
    }

    return { date: dateStr, time, confidence: impliedMonth ? 0.9 : 0.95, raw: normalizedText };
  }

  // Day name: "jumat", "senin depan", "jumat ini"
  for (let i = 0; i < DAY_NAMES_ID.length; i++) {
    if (lower.includes(DAY_NAMES_ID[i]!)) {
      const nextMatch = /depan/.test(lower);
      let targetDate: string;
      if (nextMatch) {
        targetDate = getWeekdayNextWeek(i);
      } else {
        targetDate = getNextWeekday(i);
      }
      return { date: targetDate, time, confidence: 0.85, raw: normalizedText };
    }
  }

  // English day names
  for (let i = 0; i < DAY_NAMES_EN.length; i++) {
    if (lower.includes(DAY_NAMES_EN[i]!)) {
      const targetDate = getNextWeekday(i);
      return { date: targetDate, time, confidence: 0.85, raw: normalizedText };
    }
  }

  // ISO date pattern
  const isoMatch = /(\d{4})-(\d{2})-(\d{2})/.exec(normalizedText);
  if (isoMatch) {
    return {
      date: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`,
      time,
      confidence: 1.0,
      raw: normalizedText,
    };
  }

  return { date: null, time, confidence: 0, raw: normalizedText };
}

export function parseSmartDate(text: string): DateParseResult {
  return parseIndonesianDate(text);
}
