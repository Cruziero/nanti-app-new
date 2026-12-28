const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright-core");
const { build } = require("esbuild");

module.exports = async (t, clock) => {
  const browser = await chromium.launch({ executablePath: process.env.NANTI_LOCAL_CHROMIUM });
  t.after(() => browser.close());
  const mocks = {
    "@tanstack/react-router": "export const createFileRoute=()=>x=>x,useNavigate=()=>()=>{}",
    "@/lib/nanti-store": "export const useNanti=()=>window.store",
    "@/components/nanti/item-detail": "export const useItemDetail=()=>()=>{}",
    "@/components/nanti/app-shell":
      "export const PageHeader=()=>null,EmptyState=()=> 'empty', Section=({children})=>children",
    "@/components/nanti/kind-badge": "export const KindBadge=()=>null",
    "@/lib/nanti-ai.functions":
      "export const analyzeConversation=()=>{throw Error('Unexpected model call')},analyzeScreenshot=analyzeConversation",
  };
  const result = await build({
    stdin: {
      resolveDir: path.join(__dirname, ".."),
      loader: "jsx",
      contents: `
      import { createRoot } from 'react-dom/client';
      import { Route as Import } from './src/routes/app.import';
      import { Route as Waiting } from './src/routes/app.waiting';
      import { waitingToItem } from './src/lib/nanti-waiting';
      import { useState } from 'react';
      function App(){
        const [rows,setRows]=useState(window.rows);
        window.store={people:[],projects:[],personOf:()=>null,
          items:rows?.map(waitingToItem) || [],
          addItems:async items=>{const id=await window.save(items);window.saved=items;return [{index:0,id}]},
          complete:async id=>{setRows(await window.receive(id));return true}};
        const Page=rows?Waiting.component:Import.component;
        return <Page/>;
      }
      createRoot(document.body).render(<App/>);
    `,
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "local-only",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) =>
            Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined,
          );
          b.onLoad({ filter: /.*/, namespace: "mock" }, (a) => ({ contents: mocks[a.path] }));
        },
      },
    ],
  });
  const errors = [];
  async function open(rows, receive) {
    const page = await browser.newPage({ timezoneId: "Asia/Jakarta", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (err) => errors.push(err.message));
    await page.route("**/*", (r) => {
      errors.push("network");
      return r.abort();
    });
    await page.clock.setFixedTime(new Date(clock.now));
    if (receive) await page.exposeFunction("receive", receive);
    await page.evaluate((value) => (window.rows = value), rows);
    await page.addScriptTag({ content: result.outputFiles[0].text });
    return page;
  }
  return {
    async importItem(message, save) {
      const page = await open(null);
      await page.exposeFunction("save", async (items) => {
        assert.equal(items.length, 1);
        return save(items[0]);
      });
      await page.locator("textarea").fill(message);
      await page.getByText("Analyze with NANTI").click();
      await page.getByText("Remember all").click();
      await page.waitForFunction(() => window.saved);
      const items = await page.evaluate(() => window.saved);
      await page.close();
      assert.equal(browser.contexts().flatMap((c) => c.pages()).length, 0);
      assert.equal(items.length, 1);
      assert.equal(items[0].followUpAt, "2031-01-15T07:30:00.000Z");
      t.diagnostic("Chromium import committed and all tabs closed before the first worker tick");
    },
    async verify(owned, other, receive) {
      const page = await open(owned, receive);
      await page.locator("textarea").waitFor();
      assert.equal(await page.locator("textarea").count(), 1);
      assert.equal(
        await page.locator("input[type=datetime-local]").inputValue(),
        "2031-01-15T14:30",
      );
      const body = await page.locator("textarea").inputValue();
      assert.match(body, /11–19/);
      assert.doesNotMatch(body, /INTERNAL_ONLY/);
      const b = await open(other);
      await b.getByText("empty").waitFor();
      assert.equal(await b.locator("textarea").count(), 0);
      await b.close();
      await page.getByText("Done", { exact: true }).click();
      await page.getByText("empty").waitFor();
      assert.equal(await page.locator("textarea").count(), 0);
      await page.close();
      assert.deepEqual(errors, []);
      t.diagnostic("Chromium reopened one pending draft, isolated user B and recorded receipt");
    },
  };
};
