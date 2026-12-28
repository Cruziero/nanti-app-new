const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const { PGlite } = require("@electric-sql/pglite");
const { renderToStaticMarkup } = require("react-dom/server");
const React = require("react");

const root = path.join(__dirname, "../src");
const modules = new Map();
const mocks = {
  "@tanstack/react-router": { createFileRoute: () => (config) => config },
  "@/components/nanti/item-detail": { useItemDetail: () => () => {} },
  "@/components/nanti/app-shell": {
    Section: ({ children }) => children,
    PageHeader: () => null,
    EmptyState: () => null,
  },
  "lucide-react": { Hourglass: () => null, TriangleAlert: () => null },
  sonner: {},
};
const clock = { now: Date.parse("2031-01-14T02:00:00Z") };
class FixedDate extends Date {
  static now() {
    return clock.now;
  }
  constructor(...args) {
    super(...(args.length ? args : [clock.now]));
  }
}
let outbound = 0;
function forbidden() {
  outbound++;
  throw Error("Unexpected delivery");
}
mocks["@/lib/nanti-email.server"] = { sendEmailNotification: forbidden };

function load(file) {
  if (modules.has(file)) return modules.get(file);
  const exports = {};
  modules.set(file, exports);
  const filename = path.join(root, file);
  const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  function local(id) {
    if (mocks[id]) return mocks[id];
    if (id.startsWith("@/")) return load(id.slice(2) + ".ts");
    if (id.startsWith(".")) return load(path.join(path.dirname(file), id) + ".ts");
    if (["react/jsx-runtime", "react"].includes(id)) return require(id);
    throw Error("Unexpected dependency " + id);
  }
  new Function("require", "exports", "Date", "process", "fetch", js)(
    local,
    exports,
    FixedDate,
    { env: { CRON_SECRET: "synthetic" } },
    forbidden,
  );
  return exports;
}

const {
  invoiceFromPaste,
  pendingInvoice,
  prepareInvoice,
  externalDraftInput,
  invoiceBody,
  wibInstant,
} = load("lib/nanti-delegation.ts");
const { draftToItem } = load("lib/nanti-import.ts");
const { waitingToItem } = load("lib/nanti-waiting.ts");
const message =
  "Bu Sari janji kirim invoice 15 Januari 2031 jam 09.00 WIB. Ralat, jam 14.30 WIB. Kalau belum masuk, ingetin gue pas jam itu buat follow up.";
const due = "2031-01-15T07:30:00.000Z";
const owner = "10000000-0000-4000-8000-000000000001";
const id = "20000000-0000-4000-8000-000000000002";

test("paste keeps the vendor and corrected Jakarta occurrence", () => {
  const draft = invoiceFromPaste(message);
  const item = draftToItem(draft, {
    people: [{ id: "other", name: "Bu Tia" }],
    projects: [],
    sourceType: "paste",
  });
  assert.equal(item.personId, undefined);
  assert.equal(item.personName, "Bu Sari");
  assert.equal(item.semanticContext.owner, "other");
  assert.equal(item.kind, "waiting");
  assert.equal(item.followUpAt, due);
  assert.equal(item.quote, message);
  assert.equal(wibInstant("2031-01-15", "00:30"), "2031-01-14T17:30:00.000Z");
  for (const bad of ["31 Februari", "15 Foo"])
    assert.equal(invoiceFromPaste(message.replace("15 Januari", bad)), null);
  assert.equal(invoiceFromPaste(message.replace("Bu Sari", "Saya")), null);
  assert.equal(invoiceFromPaste(message + " Batal."), null);
});

test("private context never reaches the external draft boundary", () => {
  const sentinel = "INTERNAL_ONLY_COST_zzz";
  const privateRow = { title: sentinel, quote: sentinel, cost: sentinel, approved_range: [11, 19] };
  const input = externalDraftInput(privateRow);
  const draft = invoiceBody(input);
  assert.ok(draft.includes("11–19"));
  assert.ok(!JSON.stringify({ input, draft }).includes(sentinel));
  assert.equal(externalDraftInput({ approved_range: [11, sentinel] }).range, null);
  assert.equal(privateRow.cost, sentinel);
});

test("cron isolates failed invoices, respects cooldown and persists one owner-only draft", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "invoice-review-"));
  let db = new PGlite(dir);
  t.after(async () => {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.waiting_items (
      id uuid primary key, user_id uuid not null, status text default 'waiting', person_id uuid,
      title text, person_name text, quote text, semantic_context jsonb, follow_up_at timestamptz,
      auto_follow_up_enabled boolean default true, follow_up_count integer default 0
    );`);
  await db.exec(
    fs.readFileSync(
      path.join(root, "../supabase/migrations/20261227090000_invoice_review.sql"),
      "utf8",
    ),
  );
  const schema = fs.readFileSync(
    path.join(root, "../supabase/migrations/20260814143349_create_nanti_schema.sql"),
    "utf8",
  );
  const policies = schema.match(
    /ALTER TABLE waiting_items ENABLE ROW LEVEL SECURITY;[\s\S]+?CREATE POLICY "delete_own_waiting"[^;]+;/,
  )[0];
  await db.exec(`
    create schema auth;
    create function auth.uid() returns uuid language sql as $$
      select current_setting('test.uid')::uuid
    $$;
    grant usage on schema auth to authenticated;
    grant select, insert, update, delete on waiting_items to authenticated;
    ${policies}
  `);
  const other = "50000000-0000-4000-8000-000000000005";
  async function asUser(uid, fn) {
    return db.transaction(async (tx) => {
      await tx.exec("set local role authenticated");
      await tx.query("select set_config('test.uid',$1,true)", [uid]);
      return fn(tx);
    });
  }
  const browser = process.env.NANTI_LOCAL_CHROMIUM
    ? await require("./invoice-browser.cjs")(t, clock)
    : null;
  let item;
  const insert = (key, uid = owner) =>
    asUser(uid, (tx) =>
      tx.query(
        "insert into waiting_items (id,user_id,title,person_name,quote,semantic_context,follow_up_at) values ($1,$2,$3,$4,$5,$6,$7)",
        [
          key,
          owner,
          item.title,
          item.personName,
          item.quote,
          JSON.stringify(item.semanticContext),
          item.followUpAt,
        ],
      ),
    );
  async function save(imported) {
    item = imported;
    item.semanticContext.internalCost = "INTERNAL_ONLY_COST_zzz";
    item.semanticContext.approvedClientRange = [11, 19];
    await insert(id);
    return id;
  }
  if (browser) await browser.importItem(message, save);
  else
    await save(
      draftToItem(invoiceFromPaste(message), { people: [], projects: [], sourceType: "paste" }),
    );
  await assert.rejects(insert("30000000-0000-4000-8000-000000000003"), { code: "23505" });
  await assert.rejects(insert("60000000-0000-4000-8000-000000000006", other), { code: "42501" });
  async function row() {
    return JSON.parse(JSON.stringify((await db.query("select * from waiting_items")).rows[0]));
  }
  async function persist(args) {
    const result = await db.query("select prepare_invoice_review($1,$2,$3,$4,$5,$6) as prepared", [
      args.p_id,
      args.p_user,
      args.p_version,
      args.p_at,
      args.p_tick,
      args.p_body,
    ]);
    return result.rows[0].prepared;
  }
  const ordinary = {
    id: "40000000-0000-4000-8000-000000000004",
    user_id: owner,
    title: "Synthetic check",
    follow_up_at: due,
    follow_up_version: "v1",
    next_delivery_at: null,
  };
  const sink = [];
  let injectFailure = true;
  const { createClient } = require("@supabase/supabase-js");
  mocks["@supabase/supabase-js"] = {
    createClient: () =>
      createClient("https://local.invalid", "synthetic", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: async (url, options) => {
            const u = new URL(url);
            if (u.pathname.endsWith("/rpc/prepare_invoice_review")) {
              if (injectFailure)
                return Response.json({ message: "synthetic failure" }, { status: 400 });
              return Response.json(await persist(JSON.parse(options.body)));
            }
            if (u.pathname.endsWith("/notifications") && options.method === "POST") {
              sink.push(JSON.parse(options.body));
              return Response.json([{ id: "internal" }]);
            }
            if (u.pathname.endsWith("/waiting_items") && options.method === "PATCH") {
              assert.equal(u.searchParams.get("id"), "eq." + ordinary.id);
              assert.equal(u.searchParams.get("follow_up_version"), "eq.v1");
              Object.assign(ordinary, JSON.parse(options.body));
              return new Response(null, { status: 204 });
            }
            if (u.pathname.endsWith("/user_settings")) {
              return Response.json([
                { user_id: owner, settings: { reminderChannels: ["in_app"] } },
              ]);
            }
            if (options.method !== "GET") return forbidden();
            if (u.pathname.endsWith("/waiting_items") && u.searchParams.has("draft_version")) {
              assert.match(u.searchParams.get("select"), /workflow:semantic_context->>workflow/);
              assert.ok(
                u.searchParams
                  .get("select")
                  .includes("approved_range:semantic_context->approvedClientRange"),
              );
              assert.equal(u.searchParams.get("draft_version"), "is.null");
              const r = await row();
              const eligible =
                r.status === "waiting" &&
                !r.draft_version &&
                Date.parse(r.follow_up_at) <= clock.now;
              assert.equal(
                u.searchParams.get("or"),
                "(next_delivery_at.is.null,next_delivery_at.lte." +
                  new FixedDate().toISOString() +
                  ")",
              );
              const available =
                Date.parse(ordinary.follow_up_at) <= clock.now &&
                (!ordinary.next_delivery_at || Date.parse(ordinary.next_delivery_at) <= clock.now);
              const invoices = eligible
                ? [
                    {
                      ...r,
                      workflow: r.semantic_context.workflow,
                      approved_range: r.semantic_context.approvedClientRange,
                    },
                  ]
                : [];
              return Response.json(available ? [...invoices, ordinary] : invoices);
            }
            return Response.json([]);
          },
        },
      }),
  };
  const handler = load("routes/api/cron/check-reminders.tsx").Route.server.handlers.GET;
  async function tick(suffix = "") {
    const response = await handler({
      request: new Request("https://local.invalid/api/cron/check-reminders" + suffix, {
        headers: { Authorization: "Bearer synthetic" },
      }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  clock.now = Date.parse(due) - 1;
  assert.equal((await tick()).processed, 0);
  clock.now += 1;
  await tick("?dry_run=1");
  assert.equal((await row()).pending_draft, null);
  const selected = await row();
  assert.equal(await prepareInvoice({ ...selected, user_id: id }, new FixedDate(), persist), false);
  assert.equal(
    await prepareInvoice(
      { ...selected, follow_up_at: "2031-01-15T07:00:00Z" },
      new FixedDate(),
      persist,
    ),
    false,
  );
  const partial = await tick();
  assert.equal(partial.invoiceFailures, 1);
  assert.equal(partial.processed, 1);
  assert.equal((await row()).pending_draft, null);
  assert.equal(sink.length, 1);
  assert.equal(sink[0].item_id, ordinary.id);
  assert.equal(ordinary.follow_up_at, due);
  assert.equal(Date.parse(ordinary.next_delivery_at), clock.now + 86400000);
  injectFailure = false;
  for (const count of [1, 0, 0]) {
    const result = await tick();
    assert.equal(result.invoiceFailures, 0);
    assert.equal(result.processed, count);
    assert.equal(result.attempted, 0);
  }
  assert.equal(await prepareInvoice(selected, new FixedDate(), persist), false);
  await db.close();
  db = new PGlite(dir);
  const read = (uid) =>
    asUser(uid, async (tx) =>
      JSON.parse(JSON.stringify((await tx.query("select * from waiting_items")).rows)),
    );
  const owned = await read(owner);
  assert.equal(owned.length, 1);
  const saved = owned[0];
  assert.deepEqual(await read(other), []);
  const receive = (uid) =>
    asUser(
      uid,
      async (tx) =>
        (
          await tx.query("update waiting_items set status='received' where id=$1 returning id", [
            id,
          ])
        ).rows.length,
    );
  assert.equal(await receive(other), 0);
  await assert.rejects(
    asUser(other, (tx) =>
      tx.query("select prepare_invoice_review($1,$2,$3,$4,$4,'invalid')", [
        id,
        owner,
        saved.follow_up_version,
        due,
      ]),
    ),
    { code: "42501" },
  );
  assert.equal(saved.follow_up_at, due);
  assert.equal(saved.follow_up_count, 0);
  const review = pendingInvoice(saved);
  assert.equal(review.version, selected.follow_up_version);
  assert.ok(review.text.includes("11–19"));
  assert.ok(!review.text.includes("INTERNAL_ONLY_COST_zzz"));
  assert.equal(saved.semantic_context.internalCost, "INTERNAL_ONLY_COST_zzz");
  let current = saved;
  mocks["@/lib/nanti-store"] = {
    useNanti: () => ({
      items: [waitingToItem(current)],
      personOf: () => null,
    }),
  };
  const view = load("routes/app.waiting.tsx").Route.component;
  const html = renderToStaticMarkup(React.createElement(view));
  assert.equal(html.match(/<textarea/g)?.length, 1);
  assert.match(html, /2031-01-15T14:30/);
  assert.match(html, /belum dikirim/);
  assert.ok(html.includes(review.text));

  if (browser) {
    await browser.verify(owned, await read(other), async () => {
      assert.equal(await receive(owner), 1);
      return read(owner);
    });
    assert.equal((await row()).pending_draft, null);
    await db.exec("update waiting_items set status='waiting'");
    assert.equal((await tick()).processed, 1);
  }
  const change = (at) => db.query("update waiting_items set follow_up_at=$1", [at]);
  await change("2031-01-15T08:00:00Z");
  current = await row();
  assert.equal(pendingInvoice(current), undefined);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(view)), /<textarea/);
  const beforeCorrection = await row();
  clock.now = Date.parse("2031-01-15T08:05:00Z");
  await change(due);
  assert.equal(await prepareInvoice(beforeCorrection, new FixedDate(), persist), false);
  assert.equal(await prepareInvoice(selected, new FixedDate(), persist), false);
  assert.equal((await tick()).processed, 1);
  assert.ok(pendingInvoice(await row()));
  await change("2031-01-15T08:01:00Z");
  const beforeReceipt = await row();
  await db.exec("update waiting_items set status='received'");
  assert.equal(await prepareInvoice(beforeReceipt, new FixedDate(), persist), false);
  assert.equal((await tick()).processed, 0);
  current = await row();
  assert.equal(pendingInvoice(current), undefined);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(view)), /<textarea/);
  await db.exec("update waiting_items set status='waiting'");
  const reopened = await row();
  const race = await Promise.all([
    prepareInvoice(reopened, new FixedDate(), persist),
    prepareInvoice(reopened, new FixedDate(), persist),
  ]);
  assert.equal(race.filter(Boolean).length, 1);
  await db.exec("update waiting_items set status='received'");
  assert.equal((await row()).pending_draft, null);
  assert.equal(sink.length, 1);
  assert.equal(outbound, 0);
});
