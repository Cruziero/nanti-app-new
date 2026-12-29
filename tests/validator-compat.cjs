const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function validators(file) {
  const filename = path.join(__dirname, "../src/lib", file);
  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = {};
  vm.runInNewContext(source, {
    exports: api,
    require(id) {
      if (id === "./nanti-language" || id === "@supabase/supabase-js") return {};
      if (id === "zod") return require(id);
      if (id === "@/integrations/supabase/auth-middleware") return {};
      if (id !== "@tanstack/react-start") throw new Error(id);
      return {
        createServerFn: () => ({
          middleware() { return this; },
          inputValidator(parse) { this.parse = parse; return this; },
          handler() { return this.parse; },
        }),
      };
    },
  }, { filename });
  return api;
}

test("briefings and settings preserve nested values and require records", () => {
  const { upsertDailyBriefing } = validators("nanti-supabase-v2.ts");
  const { upsertUserSettings } = validators("nanti-supabase.ts");
  const data = { count: 2, list: ["invoice", null], flags: { active: true } };
  const date = "2030-01-15";
  assert.deepEqual(upsertDailyBriefing({ date, briefing: data }).briefing, data);
  assert.deepEqual(upsertUserSettings({ settings: data }).settings, data);
  for (const invalid of [null, [], "text", 7, undefined]) {
    assert.throws(() => upsertDailyBriefing({ date, briefing: invalid }), require("zod").ZodError);
    assert.throws(() => upsertUserSettings({ settings: invalid }), require("zod").ZodError);
  }
});

test("language memory validates UUIDs, enum values, defaults and record contents", () => {
  const { recordLanguageMemory } = validators("nanti-learning.functions.ts");
  const input = {
    memory_type: "phrase_alias",
    pattern_key: "bsk",
    pattern_text: "besok",
    source_item_id: "15b5a061-4e16-46b7-8f55-7e7844e1e1b0",
  };
  const result = recordLanguageMemory(input);
  assert.equal(result.confidence, 0.72);
  assert.deepEqual(Object.keys(result.learned_value), []);
  const learned_value = { alias: "besok", count: 1 };
  assert.deepEqual(recordLanguageMemory({ ...input, learned_value }).learned_value, learned_value);
  for (const patch of [{ source_item_id: "invalid" }, { memory_type: "invalid" }, { learned_value: [] }]) {
    assert.throws(() => recordLanguageMemory({ ...input, ...patch }), require("zod").ZodError);
  }
});


test("stored PostgreSQL IDs keep the Zod 3 shape contract across server inputs", () => {
  const legacy = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const v4 = "12345678-abcd-4123-a231-111111111111";
  const z = require("zod");
  assert.equal(require("zod/v3").string().uuid().safeParse(legacy).success, true);
  assert.equal(z.uuid().safeParse(legacy).success, false);

  const tasks = validators("nanti-supabase.ts");
  const memory = validators("nanti-learning.functions.ts");
  const context = validators("nanti-context-memory.functions.ts");
  const billing = validators("nanti-supabase-v2.ts");
  const calendar = validators("nanti-calendar.functions.ts");
  const checks = [
    (id) => tasks.deleteWaitingItem({ id }).id,
    (id) => tasks.deleteTask({ id }).id,
    (id) => billing.deleteInvoice({ id }).id,
    (id) => memory.setLanguageMemoryActive({ id, active: true }).id,
    (id) => context.deleteEntityAlias({ id }).id,
    (id) => calendar.createGoogleCalendarEvent({ task_id: id }).task_id,
    (id) => memory.recordLanguageMemory({
      memory_type: "phrase_alias", pattern_key: "bsk", pattern_text: "besok", source_item_id: id,
    }).source_item_id,
  ];
  for (const check of checks) {
    for (const id of [legacy, legacy.toUpperCase(), v4]) assert.equal(check(id), id);
    for (const id of ["", "demo-42", legacy.slice(1), legacy.replace("a", "g"),
      legacy.replaceAll("-", ""), " " + v4, v4 + "x", 42, {}]) {
      assert.throws(() => check(id), z.ZodError);
    }
  }
  assert.equal(memory.recordLanguageMemory({
    memory_type: "phrase_alias", pattern_key: "bsk", pattern_text: "besok", source_item_id: null,
  }).source_item_id, null);
});
