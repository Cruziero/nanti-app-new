const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const cache = new Map();

function load(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;

  const localRequire = (id) => {
    if (id.startsWith(".")) {
      const base = path.resolve(path.dirname(filename), id);
      const target = ["", ".ts", ".tsx"].map((ext) => base + ext).find((file) =>
        fs.existsSync(file) && fs.statSync(file).isFile(),
      );
      if (!target) throw new Error(`Cannot resolve ${id} from ${filename}`);
      return load(target);
    }
    return require(id);
  };

  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(
    localRequire,
    module,
    module.exports,
  );
  return module.exports;
}

const language = load(path.join(root, "src/lib/nanti-language.ts"));
const dates = load(path.join(root, "src/lib/nanti-dates.ts"));
const importer = load(path.join(root, "src/lib/nanti-import.ts"));

const raw = "Saya beosok harus oulang dr puncak jam 10 pagi";
const normalized = language.normalizeCasualIndonesian(raw);
assert.equal(normalized.toLowerCase(), "saya besok harus pulang dari puncak jam 10 pagi");
assert.equal(language.normalizeActionTitle(raw).toLowerCase(), "pulang dari puncak");

const parsed = dates.parseSmartDate(raw);
assert.ok(parsed.date, "tomorrow should be detected");
assert.equal(parsed.time, "10:00");

const item = importer.chatMessageToFallbackItem(raw, { people: [], projects: [] });
assert.ok(item, "explicit self-action should become a task");
assert.equal(item.title.toLowerCase(), "pulang dari puncak");
assert.equal(item.time, "10:00");
assert.equal(item.quote, raw);
assert.equal(item.semanticContext?.who, "user");
assert.equal(item.semanticContext?.where?.toLowerCase(), "puncak");
assert.equal(item.semanticContext?.reminder?.offsetMinutes, 60);
assert.equal(item.semanticContext?.typoCorrected, true);
assert.ok(item.reminderTime, "travel task should get a reminder");
assert.equal(
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(item.reminderTime)),
  "09:00",
);

assert.equal(language.normalizeCasualIndonesian("ulang meeting"), "ulang meeting");
assert.equal(
  language.normalizedIntentText("Whatt am I forgeting?"),
  "what am i forgetting",
);

const meetingRaw = "gw bsk meeting sm bu rina jam 2 siang di scbd";
assert.equal(
  language.normalizeCasualIndonesian(meetingRaw).toLowerCase(),
  "gw besok meeting sama bu rina jam 2 siang di scbd",
);
const meetingDate = dates.parseSmartDate(meetingRaw);
assert.ok(meetingDate.date);
assert.equal(meetingDate.time, "14:00");

const invoiceRaw = "jgn lupa krm invoice ke pak dodi tgl 25";
const invoiceItem = importer.chatMessageToFallbackItem(invoiceRaw, {
  people: [],
  projects: [],
});
assert.ok(invoiceItem, "reminder shorthand should become a task");
assert.equal(invoiceItem.title.toLowerCase(), "kirim invoice ke pak dodi");
assert.equal(invoiceItem.personName?.toLowerCase(), "pak dodi");
assert.equal(invoiceItem.semanticContext?.where, undefined);
assert.equal(invoiceItem.semanticContext?.reminder?.strategy, "morning_of");
assert.ok(invoiceItem.due);

const callRaw = "saya besok harus tlp bu rina via wa jam 4 sore";
const callItem = importer.chatMessageToFallbackItem(callRaw, {
  people: [],
  projects: [],
});
assert.ok(callItem);
assert.equal(callItem.time, "16:00");
assert.equal(callItem.personName?.toLowerCase(), "bu rina");
assert.equal(callItem.semanticContext?.how, "WhatsApp");
assert.equal(callItem.semanticContext?.reminder?.offsetMinutes, 15);

assert.equal(
  language.normalizedIntentText("gw udh bayar yg invoice tadi"),
  "gw sudah bayar yang invoice tadi",
);
assert.equal(
  language.normalizeCasualIndonesian("remind me 30 mnt sblm meeting").toLowerCase(),
  "ingatkan saya 30 menit sebelum meeting",
);

const taughtAlias = language.detectExplicitLanguageTeaching(
  "kalau aku bilang OTW maksudnya on the way",
);
assert.ok(taughtAlias);
assert.equal(taughtAlias.memoryType, "phrase_alias");
assert.equal(taughtAlias.pattern.toLowerCase(), "otw");
assert.equal(taughtAlias.meaning.toLowerCase(), "on the way");

const taughtReminder = language.detectExplicitLanguageTeaching(
  "kalau meeting ingatkan saya 30 menit sebelum",
);
assert.ok(taughtReminder);
assert.equal(taughtReminder.memoryType, "reminder_preference");
assert.equal(taughtReminder.pattern.toLowerCase(), "meeting");
assert.equal(taughtReminder.offsetMinutes, 30);

const taughtPerson = language.detectExplicitLanguageTeaching("Pak B itu Budi");
assert.ok(taughtPerson);
assert.equal(taughtPerson.memoryType, "entity_alias");
assert.equal(taughtPerson.entityType, "person");
assert.equal(taughtPerson.pattern.toLowerCase(), "pak b");
assert.equal(taughtPerson.meaning.toLowerCase(), "budi");

const taughtProject = language.detectExplicitLanguageTeaching(
  "proyek TPS maksudnya The Padel Side",
);
assert.ok(taughtProject);
assert.equal(taughtProject.memoryType, "entity_alias");
assert.equal(taughtProject.entityType, "project");
assert.equal(taughtProject.meaning, "The Padel Side");

const taughtLocation = language.detectExplicitLanguageTeaching(
  "lokasi kantor = SCBD",
);
assert.ok(taughtLocation);
assert.equal(taughtLocation.memoryType, "entity_alias");
assert.equal(taughtLocation.entityType, "location");
assert.equal(taughtLocation.meaning, "SCBD");

assert.equal(
  language.detectExplicitLanguageTeaching("Pak B itu belum bales"),
  null,
  "ordinary entity statements must not be misclassified as alias teaching",
);

assert.equal(
  language.detectExplicitLanguageTeaching("besok saya meeting jam 10"),
  null,
  "ordinary tasks must never be misclassified as teaching",
);

const multiRaw = "saya mau uodate nanti bsk jam 9 dan jam 12 siang solat jumat";
assert.equal(
  language.normalizeCasualIndonesian(multiRaw).toLowerCase(),
  "saya mau update nanti besok jam 9 dan jam 12 siang solat jumat",
);
const multiItems = importer.chatMessageToFallbackItems(multiRaw, {
  people: [],
  projects: [],
});
assert.equal(multiItems.length, 2, "two explicit actions must become two tasks");
assert.ok(
  multiItems[0].title.toLowerCase().includes("update nanti"),
  `first task should be Update NANTI, got "${multiItems[0].title}"`,
);
assert.equal(multiItems[0].time, "09:00");
assert.ok(
  multiItems[1].title.toLowerCase().includes("solat jumat"),
  `second task should be Solat Jumat, got "${multiItems[1].title}"`,
);
assert.equal(multiItems[1].time, "12:00");
assert.equal(
  multiItems[0].due,
  multiItems[1].due,
  "both tasks should share tomorrow's date",
);
assert.equal(multiItems[0].quote, multiRaw);
assert.equal(multiItems[1].quote, multiRaw);

const screenshotRaw =
  "sy bsk harus update nanti jam 9 pagi dan jam 12 siang solat jumat";
assert.equal(
  language.normalizeCasualIndonesian(screenshotRaw).toLowerCase(),
  "saya besok harus update nanti jam 9 pagi dan jam 12 siang solat jumat",
);
const screenshotItems = importer.chatMessageToFallbackItems(screenshotRaw, {
  people: [],
  projects: [],
});
assert.equal(
  screenshotItems.length,
  2,
  "date-first Indonesian phrasing must also become two tasks",
);
assert.ok(screenshotItems[0].title.toLowerCase().includes("update nanti"));
assert.equal(screenshotItems[0].time, "09:00");
assert.ok(screenshotItems[1].title.toLowerCase().includes("solat jumat"));
assert.equal(screenshotItems[1].time, "12:00");
assert.equal(screenshotItems[0].due, screenshotItems[1].due);

// "<weekday> depan" means that weekday in next calendar week (Monday start),
// never two weeks out. Checked against an independent calculation for today.
{
  const utils = load(path.join(root, "src/lib/nanti-utils.ts"));
  const today = utils.todayISO();
  const [y, m, d] = today.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const nextMonday = utils.addDays(today, dow === 0 ? 1 : 8 - dow);
  const expectNextWeek = (phrase, mondayOffset) => {
    assert.equal(
      dates.parseSmartDate(phrase).date,
      utils.addDays(nextMonday, mondayOffset),
      `"${phrase}" must land in next calendar week`,
    );
  };
  expectNextWeek("senin depan jam 9 pagi", 0);
  expectNextWeek("jumat depan jam 3 sore", 4);
  expectNextWeek("rabu minggu depan", 2);
  expectNextWeek("minggu depan kamis", 3);
  expectNextWeek("next week tuesday 3pm", 1);

  const [ty, tm] = today.split("-").map(Number);
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  assert.equal(
    dates.parseSmartDate("akhir bulan bayar sewa").date,
    `${ty}-${String(tm).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  );
  const awal = dates.parseSmartDate("awal bulan bayar listrik").date;
  assert.ok(awal >= today && awal.endsWith("-01"), "awal bulan must be a 1st that is not in the past");
}

// A leading clock time must not stay in the task title.
const leadingTime = importer.chatMessageToFallbackItem(
  "besok jam 9 pagi saya harus ketemu mas dimas di cikini",
  { people: [], projects: [] },
);
assert.equal(leadingTime.title, "Ketemu mas dimas di cikini");
assert.equal(leadingTime.personName, "mas dimas");

{
  const ctx = { people: [], projects: [] };
  for (const message of [
    "gw nggak perlu kirim invoice besok jam 9",
    "aku ga harus datang besok",
    "saya tidak lagi wajib ikut meeting besok",
    "gak perlu remind aku besok pagi",
    "gue belum perlu bayar DP besok",
    "aku gk mesti follow up besok",
  ]) {
    assert.equal(importer.chatMessageToFallbackItem(message, ctx), null, message);
    assert.equal(importer.chatMessageToFallbackItems(message, ctx).length, 0, message);
  }

  for (const message of [
    "gw perlu kirim invoice besok jam 9",
    "jangan lupa bayar DP besok",
    "kalau tidak hujan saya harus datang besok",
    "saya harus cek apakah perlu ikut meeting besok",
  ]) {
    assert.equal(importer.chatMessageToFallbackItems(message, ctx).length, 1, message);
  }

  const mixed = importer.chatMessageToFallbackItems(
    "besok gak perlu kirim invoice jam 9 dan jam 11 telepon vendor",
    ctx,
  );
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].time, "11:00");
  assert.match(mixed[0].title, /telepon vendor/i);

  const reversed = importer.chatMessageToFallbackItems(
    "besok telepon vendor jam 9 dan jam 11 nggak perlu kirim invoice",
    ctx,
  );
  assert.equal(reversed.length, 1);
  assert.equal(reversed[0].time, "09:00");
}

console.log(
  "PASS: typo/slang normalization, semantic extraction, teaching detection, people/place disambiguation and reminder strategy.",
);
