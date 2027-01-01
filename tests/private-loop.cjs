const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const { PGlite } = require("@electric-sql/pglite");
const vm = require("node:vm");

const phone = "12025550100";
const jid = phone + "@s.whatsapp.net";
const auth = "Bearer " + "x".repeat(40);
const due = Date.parse("2031-01-14T07:30:00Z");
let now = due - 7200000;
class Clock extends Date {
  constructor(...args) {
    super(...(args.length ? args : [now]));
  }
  static now() {
    return now;
  }
}
let external = 0;
function deny() {
  external++;
  throw Error("unexpected external dependency");
}
const deps = {
  "@tanstack/react-router": { createFileRoute: () => (x) => x },
  "node:crypto": require("node:crypto"),
  "@supabase/supabase-js": { createClient: deny },
  "@/lib/nanti-email.server": { sendEmailNotification: deny },
  "@/lib/nanti-learning.functions": { loadLanguageLearningPrompt: async () => "" },
  "@/lib/nanti-context-memory.functions": { loadEntityRoutinePrompt: async () => "" },
  "@/lib/nanti-utils": {},
  "@/lib/nanti-dates": {},
  "@/lib/nanti-ai.server": { extractItems: deny },
  "@/lib/nanti-delegation": { invoiceWorkflow: "invoice", prepareInvoice: deny },
};
function load(path, extra = "", env = {}) {
  const source = fs
    .readFileSync(__dirname + "/../src/" + path, "utf8")
    .replace('import.meta.env["VITE_SUPABASE_URL"]', "undefined");
  const js = ts.transpileModule(source + "\n" + extra, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(js, {
    exports,
    Date: Clock,
    Response,
    Buffer,
    URL,
    console,
    fetch: deny,
    process: { env },
    require: (id) => deps[id] ?? deny(),
  });
  return exports;
}
deps["@/lib/nanti-language"] = load("lib/nanti-language.ts");
const webhook = "routes/api/webhooks/whatsapp.tsx";
test("private provider cannot enter the hosted handler", async () => {
  const { Route } = load(webhook, "", { WHATSAPP_PROVIDER: "evolution" });
  const request = new Request("https://offline.invalid", { method: "POST", body: "{}" });
  assert.equal((await Route.server.handlers.POST({ request })).status, 403);
  assert.equal(request.bodyUsed, false);
  assert.equal(external, 0);
});

// Local PostgREST subset backed by a real PostgreSQL engine. Unique source keys
// and message status survive across independent handler and scheduler calls.
async function fixture(db) {
  await db.exec(`create table records (id serial primary key, kind text, doc jsonb);
 create unique index inbound on records ((doc->>'external_message_id'));
 create unique index sources on records(kind,(doc->>'user_id'),(doc->>'source_external_id'));`);
  const rows = async (kind) =>
    (await db.query("select id,doc from records where kind=$1", [kind])).rows.map((r) => ({
      ...r.doc,
      id: r.id,
    }));
  let failSettings = false;
  function from(kind) {
    const filters = [];
    let op = "get",
      value,
      keys;
    const builder = {
      select() {
        return this;
      },
      eq(k, v) {
        filters.push((r) => r[k] === v);
        return this;
      },
      gt(k, v) {
        filters.push((r) => r[k] > v);
        return this;
      },
      not(k) {
        filters.push((r) => r[k] != null);
        return this;
      },
      // Only empty waiting_items queries are used by this fixture.
      in() {
        assert.equal(kind, "waiting_items");
        return this;
      },
      is() {
        assert.equal(kind, "waiting_items");
        return this;
      },
      or() {
        assert.equal(kind, "waiting_items");
        return this;
      },
      lte() {
        assert.equal(kind, "waiting_items");
        return this;
      },
      insert(v) {
        op = "insert";
        value = v;
        return this;
      },
      upsert(v, opts) {
        op = "upsert";
        value = v;
        keys = (opts?.onConflict || "user_id").split(",");
        return this;
      },
      update(v) {
        op = "update";
        value = v;
        return this;
      },
      async maybeSingle() {
        const result = await execute();
        assert.ok(result.data.length <= 1);
        return { ...result, data: result.data[0] ?? null };
      },
      async single() {
        const result = await this.maybeSingle();
        assert.ok(result.data);
        return result;
      },
      then(ok, err) {
        return execute().then(ok, err);
      },
    };
    async function execute() {
      if (kind === "user_settings" && failSettings) {
        failSettings = false;
        return { data: [], error: new Error("synthetic settings failure") };
      }
      const all = await rows(kind);
      let data = all.filter((r) => filters.every((f) => f(r)));
      if (op === "upsert") data = all.filter((r) => keys.every((k) => r[k] === value[k]));
      if (op === "insert" || (op === "upsert" && !data.length)) {
        const {
          rows: [row],
        } = await db.query("insert into records(kind,doc) values ($1,$2) returning id", [
          kind,
          JSON.stringify(value),
        ]);
        data = [{ ...value, id: row.id }];
      } else if (op !== "get") {
        for (const row of data)
          await db.query("update records set doc=doc || $1::jsonb where id=$2", [
            JSON.stringify(value),
            row.id,
          ]);
      }
      return { data, error: null };
    }
    return builder;
  }
  return {
    from,
    rows,
    failOnce() {
      failSettings = true;
    },
  };
}

test("private link, retry after failed settings read, replay, corrected WIB tick", async (t) => {
  const receive = require("./private-envelope.cjs");
  const db = new PGlite();
  t.after(() => db.close());
  const store = await fixture(db);
  await store
    .from("whatsapp_user_links")
    .insert({ user_id: "A", link_code: "SYN123", link_expires_at: new Clock(due).toISOString() });
  await store.from("user_settings").insert({ user_id: "A", settings: { reminderChannels: [] } });
  const { handleMessage } = load(webhook, "exports.handleMessage=handleMessage");
  const { runReminderTick } = load(
    "routes/api/cron/check-reminders.tsx",
    "exports.runReminderTick=runReminderTick",
  );
  const prompt = "Gue kirim invoice 14 Jan 2031 jam 13, eh ralat 14.30 WIB. Remind pas jamnya ya.";
  const replies = [],
    deliveries = [];
  let models = 0,
    clients = 0;
  async function extract(text) {
    models++;
    assert.equal(text, prompt);
    return {
      items: [
        {
          title: "Kirim invoice",
          kind: "task",
          confidence: 1,
          whenParsed: "2031-01-14",
          dueTime: "14:30",
          reminder: { shouldRemind: true, offsetMinutes: 0 },
        },
      ],
    };
  }
  const config = { instance: "fixture", secret: auth.slice(7), allowed: new Set([phone]) };
  async function post(id, body, fields = {}, authorization = auth) {
    const key = { id, remoteJid: jid, fromMe: false, ...fields };
    const request = new Request("https://offline.invalid/", {
      method: "POST",
      headers: { authorization },
      body: JSON.stringify({
        instance: "fixture",
        event: "messages.upsert",
        data: { key, message: { conversation: body } },
      }),
    });
    return receive(request, config, (msg) =>
      handleMessage(
        msg,
        () => {
          clients++;
          return store;
        },
        async (to, text) => {
          replies.push({ to, text });
          return true;
        },
        extract,
      ),
    );
  }
  const link = "LINK SYN123";
  assert.equal(await post("x", link, {}, "bad"), 403);
  for (const key of [
    { fromMe: true },
    { remoteJid: "12025550101@s.whatsapp.net" },
    { remoteJid: "123@g.us" },
    { remoteJid: phone + "@lid" },
    { remoteJid: "777@lid", remoteJidAlt: jid },
    { remoteJidAlt: "12025550101@s.whatsapp.net" },
  ]) {
    assert.equal(await post("x", link, key), 204);
  }
  assert.equal(clients, 0);
  assert.equal(replies.length, 0);
  assert.equal(await post("link", link), 204);
  const links = await store.rows("whatsapp_user_links");
  assert.equal(links.length, 1);
  assert.equal(links[0].phone_number, "+" + phone);
  assert.ok(links[0].verified_at);
  assert.equal(links[0].link_code, null);
  store.failOnce();
  assert.equal(await post("task", prompt), 500);
  const status = async () =>
    (await store.rows("whatsapp_messages")).find((m) => m.external_message_id.endsWith(":task"))
      .status;
  assert.equal(await status(), "failed");
  assert.equal(models, 0);
  assert.equal(await post("task", prompt), 204);
  assert.equal(await status(), "processed");
  assert.equal(await post("task", prompt), 204);
  assert.equal(models, 1);
  assert.equal(replies.length, 2);
  assert.equal((await store.rows("conversations")).length, 1);
  const tasks = await store.rows("tasks");
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].user_id, "A");
  assert.equal(Date.parse(tasks[0].reminder_time), due);
  assert.deepEqual(tasks[0].reminder_channels, ["whatsapp"]);
  const sender = async (_, owner, body) => {
    deliveries.push({ owner, body });
    return 1;
  };
  for (const [time, count] of [
    [due - 1, 0],
    [due, 1],
    [due + 60000, 0],
    [due + 120000, 0],
  ]) {
    now = time;
    const result = await runReminderTick(store, new Clock(), false, false, sender);
    assert.equal((await result.json()).processed, count);
  }
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].owner, "A");
  assert.match(deliveries[0].body, /Kirim invoice/);
  assert.equal(external, 0);
});
