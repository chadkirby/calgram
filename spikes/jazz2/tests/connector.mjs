// Connector spike: can the Worker act as a user from a long-lived bearer token?
// A grant (a backend user id) is linked to the browser's device account with
// `session.linkDeviceAccount()`; then plain HTTP requests carrying the grant's
// token read and write that account's rows through `jazz.forReqUser`.
import { chromium } from "@playwright/test";
const URL = process.env.URL ?? "http://localhost:5287/";
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const browser = await chromium.launch();
const errs = [];
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok });
  log(ok ? "ok  " : "FAIL", name, detail);
};

async function open(name) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errs.push(`[${name}] ${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => errs.push(`[${name}] pageerror: ${e.message}`));
  await page.goto(URL);
  await page.getByTestId("user").waitFor({ timeout: 30000 });
  return { ctx, page };
}
const text = (p, id) => p.getByTestId(id).first().textContent();
const waitCount = (p, n, ms = 20000) =>
  p.waitForFunction((n) => document.querySelector("[data-testid=count]")?.textContent === String(n), n, { timeout: ms });
const who = (p) =>
  p.evaluate(() => {
    const s = window.__session;
    const u = s.user ?? s.getSnapshot?.().user;
    return { status: s.status ?? s.getSnapshot?.().status, account: u?.accountId, kind: u?.kind, issuer: u?.identity?.issuer };
  });

// The server, with no browser: only the token.
const api = async (path, token, body) => {
  const res = await fetch(new globalThis.URL(path, URL), {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

/** The consent step, as the signed-in page would run it. */
const connect = (page) =>
  page.evaluate(async () => {
    const proof = window.__db.getDeviceAccountProof();
    const started = await fetch("/api/grant/start", { method: "POST", headers: { Authorization: `Bearer ${proof}` } });
    if (!started.ok) return { error: `start ${started.status} ${await started.text()}` };
    const { account, grant } = await started.json();
    // Link by hand, on Jazz's own link routes, so the browser's session stays
    // a device account: `session.linkDeviceAccount()` turns it into the grant's
    // cookie session, which signs the browser out once the cookie is gone.
    let linkError = null;
    try {
      const aud = JSON.parse(atob(proof.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aud;
      const base = `/jazz/apps/${encodeURIComponent(aud)}/accounts/backend-link`;
      const asked = await fetch(`${base}/challenge`, { method: "POST", headers: { "X-Spike-Link-Grant": grant } });
      if (!asked.ok) throw new Error(`challenge ${asked.status} ${await asked.text()}`);
      const { challenge } = await asked.json();
      const linked = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Spike-Link-Grant": grant },
        body: JSON.stringify({
          challenge,
          proof: window.__signChallenge(window.__session.exportDeviceKey(), challenge),
          audience: aud,
        }),
      });
      if (!linked.ok) throw new Error(`link ${linked.status} ${await linked.text()}`);
      const answer = await linked.json();
      if (answer.account !== account) throw new Error(`linked to ${answer.account}`);
    } catch (e) {
      linkError = `${e?.code ?? ""} ${String(e)}`.slice(0, 300);
    }
    return { account, grant, linkError };
  });

try {
  // --- A makes an account, writes rows, and keeps its key.
  const A = await open("A");
  await waitCount(A.page, 0);
  await A.page.getByRole("button", { name: "add" }).click();
  await A.page.getByRole("button", { name: "add" }).click();
  await waitCount(A.page, 2);
  const before = await who(A.page);
  await A.page.getByRole("button", { name: "export key" }).click();
  const key = (await text(A.page, "key")).trim();
  log("A before link", JSON.stringify(before));

  // --- Connect.
  const grantA = await connect(A.page);
  log("A connect", JSON.stringify({ ...grantA, grant: grantA.grant?.slice(0, 20) }));
  check("link succeeds", !grantA.error && !grantA.linkError, grantA.error ?? grantA.linkError ?? "");
  check("grant/start named A's account from its device proof", grantA.account === before.account);
  const after = await who(A.page);
  log("A after link", JSON.stringify(after));
  check("A is still the same account after linking", after.account === before.account);

  // --- The server acts as A with only the token.
  const list1 = await api("/api/mcp/list", grantA.grant);
  check("token reads A's 2 rows", list1.status === 200 && list1.body?.rows?.length === 2, JSON.stringify(list1).slice(0, 200));
  const added = await api("/api/mcp/add", grantA.grant, { notes: "from-token" });
  check("token inserts a row", added.status === 200, JSON.stringify(added).slice(0, 200));
  await waitCount(A.page, 3).then(
    () => check("A's browser sees the token's row live", true),
    () => check("A's browser sees the token's row live", false),
  );
  const aRowId = (await A.page.evaluate(() => window.__ids))[0];
  const upd = await api("/api/mcp/update", grantA.grant, { id: aRowId, notes: "edited-by-token" });
  check("token edits a row A's browser wrote", upd.status === 200, JSON.stringify(upd).slice(0, 200));
  await A.page
    .waitForFunction(() => [...document.querySelectorAll("[data-testid=rows] li")].some((l) => l.dataset.notes === "edited-by-token"), null, { timeout: 15000 })
    .then(() => check("A's browser sees the edit", true), () => check("A's browser sees the edit", false));
  // And the other way: can the browser still edit the token's row?
  const tokenRowId = added.body?.row?.id;
  const browserEdit = await A.page.evaluate(async (id) => {
    try {
      await window.__db.update(window.__app.weightEntries, id, { notes: "edited-by-browser" }).wait({ tier: "global" });
      return "ok";
    } catch (e) {
      return String(e).slice(0, 200);
    }
  }, tokenRowId);
  check("A's browser edits the token's row", browserEdit === "ok", browserEdit);

  // --- The device account still works without the grant: reload, and a fresh
  // profile restoring the key (what a passkey restore does).
  await A.page.reload();
  await A.page.getByTestId("user").waitFor({ timeout: 30000 });
  await waitCount(A.page, 3);
  const reloaded = await who(A.page);
  log("A after reload", JSON.stringify(reloaded));
  check("reload keeps A's account and rows", reloaded.account === before.account);
  await A.page.getByRole("button", { name: "add" }).click();
  await waitCount(A.page, 4);
  const list2 = await api("/api/mcp/list", grantA.grant);
  check("token sees a row A wrote after reload", list2.body?.rows?.length === 4, String(list2.body?.rows?.length));
  await A.page.getByRole("button", { name: "export key" }).click();
  check("device key is unchanged by linking", (await text(A.page, "key")).trim() === key);

  const C = await open("C");
  await C.page.getByTestId("restore-input").fill(key);
  await C.page.getByRole("button", { name: "restore", exact: true }).click();
  await C.page
    .waitForFunction((u) => document.querySelector("[data-testid=user]")?.textContent === u, before.account, { timeout: 30000 })
    .then(() => check("key restores A in a fresh profile after linking", true), () => check("key restores A in a fresh profile after linking", false));
  await waitCount(C.page, 4, 30000).then(
    () => check("restored profile sees all 4 rows", true),
    () => check("restored profile sees all 4 rows", false),
  );
  const cWho = await who(C.page);
  log("C (restored)", JSON.stringify(cWho));

  // --- A second connection to the same account (Claude and another client).
  const grantA2 = await connect(C.page);
  check("a second grant links to the same account", !grantA2.linkError && !grantA2.error, grantA2.linkError ?? grantA2.error ?? "");
  const list3 = await api("/api/mcp/list", grantA2.grant ?? "none");
  check("second token reads A's rows", list3.body?.rows?.length === 4, JSON.stringify(list3).slice(0, 160));
  const list3b = await api("/api/mcp/list", grantA.grant);
  check("first token still works", list3b.body?.rows?.length === 4);

  // --- A third grant, made on the server from the first with `linkIdentity`.
  const grantA3 = await C.page.evaluate(async (from) => {
    const res = await fetch("/api/grant/more", {
      method: "POST",
      headers: { Authorization: `Bearer ${window.__db.getDeviceAccountProof()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from }),
    });
    return res.ok ? res.json() : { error: `${res.status} ${await res.text()}` };
  }, grantA.grant);
  const list3c = await api("/api/mcp/list", grantA3.grant ?? "none");
  check("a grant made with linkIdentity reads A's rows", list3c.body?.rows?.length === 4, grantA3.error ?? JSON.stringify(list3c).slice(0, 160));

  // --- A token is good on the connector's routes only: it can't sign in to sync.
  const appId = await A.page.evaluate(() => JSON.parse(atob(window.__db.getDeviceAccountProof().split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aud);
  const signIn = await fetch(new globalThis.URL(`/jazz/apps/${appId}/accounts/backend-sign-in`, URL), {
    method: "POST",
    headers: { Authorization: `Bearer ${grantA.grant}`, Origin: new globalThis.URL(URL).origin },
  });
  check("a token can't sign in to Jazz sync", signIn.status === 401, `${signIn.status} ${(await signIn.text()).slice(0, 120)}`);

  // --- Isolation: B's token sees only B; a made-up token sees nothing.
  const B = await open("B");
  await waitCount(B.page, 0);
  const grantB = await connect(B.page);
  check("B links its own grant", !grantB.linkError && !grantB.error, grantB.linkError ?? grantB.error ?? "");
  const listB = await api("/api/mcp/list", grantB.grant);
  check("B's token sees 0 rows", listB.status === 200 && listB.body?.rows?.length === 0, JSON.stringify(listB).slice(0, 160));
  const bEdit = await api("/api/mcp/update", grantB.grant, { id: aRowId, notes: "hacked" });
  check("B's token can't edit A's row", bEdit.status !== 200, JSON.stringify(bEdit).slice(0, 120));
  const unlinked = await api("/api/mcp/list", "spike-grant-never-linked");
  check("a token nobody linked reads nothing", unlinked.status !== 200 || unlinked.body?.rows?.length === 0, JSON.stringify(unlinked).slice(0, 200));
  const list4 = await api("/api/mcp/list", grantA.grant);
  check("A's rows untouched by B's token", !list4.body?.rows?.some((r) => r.notes === "hacked"));

  // --- Disconnect.
  const revoke = await api("/api/grant/revoke", "x", { grant: grantA.grant });
  log("revoke ->", JSON.stringify(revoke));
  const list5 = await api("/api/mcp/list", grantA.grant);
  check("revoked token is refused", list5.status !== 200, JSON.stringify(list5).slice(0, 160));
  const list6 = await api("/api/mcp/list", grantA2.grant ?? "none");
  check("the other token still works", list6.body?.rows?.length === 4);
  await A.page.getByRole("button", { name: "add" }).click();
  await waitCount(A.page, 5).then(
    () => check("A's browser still writes after a disconnect", true),
    () => check("A's browser still writes after a disconnect", false),
  );

  const failed = checks.filter((c) => !c.ok);
  log(failed.length ? `RESULT: FAIL (${failed.map((c) => c.name).join("; ")})` : "RESULT: PASS");
} catch (e) {
  log("RESULT: FAIL (threw)", e.message.split("\n")[0]);
} finally {
  console.log("console errors/warnings:\n" + errs.slice(0, 30).join("\n"));
  await browser.close();
}
