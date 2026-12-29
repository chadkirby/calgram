import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { addMeal, importFile, openDataCard, startNewAccount } from "./support/app";

// The MCP connector, end to end: an AI app registers, the user allows it on /connect,
// and the app then reads and writes that account's rows through /mcp with only its
// token. The token's reach is what worker/connector/account.ts promises: one account,
// under the app's permissions, on the connector's own routes.

const REDIRECT = "https://agent.example/callback";
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local

const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");

/** The local time now with its UTC offset, the form a meal's timestamp takes. */
function localTimestamp() {
  const now = new Date();
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 19);
  return `${local}${offset < 0 ? "-" : "+"}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

interface Agent {
  token: string;
  refreshToken?: string;
  clientId: string;
  /** Call a tool; resolves with its structured result, or `{ error }` for a tool error. */
  call(name: string, args?: Record<string, unknown>): Promise<Record<string, any>>;
}

/** One JSON-RPC request to /mcp. The answer comes as JSON or as a one-message event stream. */
async function rpc(request: APIRequestContext, token: string, method: string, params: unknown) {
  const response = await request.post("/mcp", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    data: { jsonrpc: "2.0", id: 1, method, params },
  });
  const body = await response.text();
  const data = (response.headers()["content-type"] ?? "").includes("text/event-stream")
    ? body
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .at(-1)
    : body;
  return { status: response.status(), message: data ? JSON.parse(data) : null };
}

/** Register an app, send the page to /connect for it, and return the authorize URL's parts. */
async function beginConnecting(request: APIRequestContext, name = "Test Agent") {
  const registered = await request.post("/oauth/register", {
    data: {
      client_name: name,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    },
  });
  expect(registered.status()).toBe(201);
  const { client_id: clientId } = await registered.json();
  // Made up for this run, never a fixed secret.
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(8).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return { clientId, verifier, state, query };
}

/** Where the app is sent after Allow or Cancel: capture it instead of loading it. */
async function callbackOf(page: Page, act: () => Promise<void>): Promise<URL> {
  await page.route(`${REDIRECT}*`, (route) => route.fulfill({ body: "back at the agent" }));
  const arrived = page.waitForURL(`${REDIRECT}*`);
  await act();
  await arrived;
  return new URL(page.url());
}

/** The whole dance for the account signed in on `page`. */
async function connectAgent(page: Page, name?: string): Promise<Agent> {
  const request = page.request;
  // Not the page's own address: after an earlier connection it is the agent's callback.
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const { clientId, verifier, state, query } = await beginConnecting(request, name);
  query.set("resource", `${origin}/mcp`);
  // A full page load, so the account signs in the way a returning user's does: with the
  // Ed25519 proof that `classicalKeys` in worker/index.ts is there to accept.
  await page.goto(`/connect?${query}`);
  const callback = await callbackOf(page, () =>
    page.getByRole("button", { name: "Allow" }).click(),
  );
  expect(callback.searchParams.get("state")).toBe(state);
  const code = callback.searchParams.get("code");
  expect(code).toBeTruthy();

  const exchanged = await request.post("/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code: code!,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      resource: `${origin}/mcp`,
    },
  });
  expect(exchanged.status()).toBe(200);
  const tokens = await exchanged.json();
  const token: string = tokens.access_token;

  return {
    token,
    refreshToken: tokens.refresh_token,
    clientId,
    async call(tool, args = {}) {
      const { status, message } = await rpc(request, token, "tools/call", {
        name: tool,
        arguments: args,
      });
      expect(status).toBe(200);
      const result = message.result;
      if (result?.isError) return { error: result.content[0].text };
      expect(result, JSON.stringify(message)).toBeTruthy();
      return result.structuredContent;
    },
  };
}

test("an app the user allows reads and writes that account's meals and weigh-ins", async ({
  page,
}) => {
  await startNewAccount(page);
  await addMeal(page, { food: "Oatmeal", category: "Breakfast", grams: 80, caloriesPerUnit: 3.8 });
  await expect(page.getByText("Oatmeal").first()).toBeVisible();

  const agent = await connectAgent(page);

  // The protocol itself: initialize and the tool list.
  const hello = await rpc(page.request, agent.token, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  expect(hello.message.result.serverInfo.name).toBe("sammygram");
  const listed = await rpc(page.request, agent.token, "tools/list", {});
  const names = listed.message.result.tools.map((tool: { name: string }) => tool.name).toSorted();
  expect(names).toEqual([
    "add_meal",
    "add_weigh_in",
    "apply_rename",
    "daily_totals",
    "delete_meal",
    "delete_weigh_in",
    "find_foods",
    "list_meals",
    "list_weigh_ins",
    "preview_rename",
    "undo_last_change",
    "update_meal",
    "update_weigh_in",
  ]);

  // Reads what the app wrote.
  const before = await agent.call("list_meals", { from: today() });
  expect(before.meals).toHaveLength(1);
  expect(before.meals[0]).toMatchObject({
    foodName: "Oatmeal",
    foodCategory: "Breakfast",
    weight: 80,
    weightUnit: "g",
    caloriesPerUnit: 3.8,
    calories: 304,
    thrownOut: false,
  });
  expect(before.dailyTotals).toEqual([{ day: today(), calories: 304, meals: 1 }]);

  const foods = await agent.call("find_foods", { query: "oat" });
  expect(foods.foods).toEqual([
    expect.objectContaining({
      foodName: "Oatmeal",
      foodCategory: "Breakfast",
      caloriesPerUnit: 3.8,
    }),
  ]);

  // Logs a known food by name and weight alone, like the meal form's autofill.
  const added = await agent.call("add_meal", {
    timestamp: localTimestamp(),
    foodName: "Oatmeal",
    weight: 50,
  });
  expect(added.meal).toMatchObject({ foodCategory: "Breakfast", calories: 190, day: today() });

  // A new food needs its category and calories.
  const unknown = await agent.call("add_meal", {
    timestamp: localTimestamp(),
    foodName: "Dragonfruit",
    weight: 10,
  });
  expect(unknown.error).toContain("hasn't been logged before");
  // And a time with no offset is refused rather than guessed.
  const naive = await agent.call("add_meal", {
    timestamp: `${today()}T12:00:00`,
    foodName: "Oatmeal",
    weight: 10,
  });
  expect(naive.error).toContain("UTC offset");

  // Changes a meal the app wrote; the total follows the weight.
  const changed = await agent.call("update_meal", { id: before.meals[0].id, weight: 100 });
  expect(changed.meal).toMatchObject({ weight: 100, calories: 380 });
  // A unit alone changes how the amount is shown, not the amount.
  const shown = await agent.call("update_meal", { id: before.meals[0].id, weightUnit: "oz" });
  expect(shown.meal).toMatchObject({ weightUnit: "oz", weight: 3.527, calories: 380 });
  const totals = await agent.call("daily_totals", { from: today() });
  expect(totals.dailyTotals).toEqual([{ day: today(), calories: 570, meals: 2 }]);

  // The app shows the agent's writes, live.
  await page.goto("/daily");
  await expect(page.getByText("Oatmeal")).toHaveCount(2);

  // Weigh-ins.
  const weighed = await agent.call("add_weigh_in", { date: today(), weight: 42.5, unit: "kg" });
  expect(weighed.weighIn).toMatchObject({ date: today(), weight: 42.5, unit: "kg" });
  const reweighed = await agent.call("update_weigh_in", { id: weighed.weighIn.id, weight: 42 });
  expect(reweighed.weighIn.weight).toBe(42);
  expect((await agent.call("list_weigh_ins")).weighIns).toEqual([
    expect.objectContaining({ id: weighed.weighIn.id, weight: 42 }),
  ]);

  // The browser is still the same device account, and still writes.
  await addMeal(page, { food: "Apple", category: "Snacks", grams: 150, caloriesPerUnit: 0.5 });
  await expect
    .poll(async () => (await agent.call("list_meals", { from: today() })).meals.length)
    .toBe(3);
});

test("a token reaches one account, and only through the connector", async ({ page, browser }) => {
  // The Jazz app's id, from the address of the page's own sync connection.
  const jazzApp = new Promise<string>((resolve) => {
    const read = (url: string) => {
      const id = /\/jazz\/apps\/([^/]+)\//.exec(url)?.[1];
      if (id) resolve(id);
    };
    page.on("request", (request) => read(request.url()));
    page.on("websocket", (socket) => read(socket.url()));
  });
  await startNewAccount(page, "Alice");
  await addMeal(page, { food: "Alice's lunch", category: "Lunch", grams: 100, caloriesPerUnit: 2 });
  const alice = await connectAgent(page);
  const aliceMeals = (await alice.call("list_meals", { from: today() })).meals;
  expect(aliceMeals).toHaveLength(1);

  // No token, or a made-up one: refused, with where to authorize.
  const anonymous = await page.request.post("/mcp", { data: {} });
  expect(anonymous.status()).toBe(401);
  expect(anonymous.headers()["www-authenticate"]).toContain("resource_metadata=");
  const forged = await rpc(page.request, randomBytes(24).toString("base64url"), "tools/list", {});
  expect(forged.status).toBe(401);

  // Another account's app sees and changes nothing of Alice's.
  const bobContext = await browser.newContext();
  const bobPage = await bobContext.newPage();
  await startNewAccount(bobPage, "Bob");
  const bob = await connectAgent(bobPage);
  expect((await bob.call("list_meals", { from: today() })).meals).toEqual([]);
  expect((await bob.call("update_meal", { id: aliceMeals[0].id, weight: 1 })).error).toContain(
    "No meal has the id",
  );
  expect((await alice.call("list_meals", { from: today() })).meals[0].weight).toBe(100);
  await bobContext.close();

  // The token is no sign-in for Jazz itself, as a bearer or in the header the link routes
  // read a device proof from. (That a real proof names only its own account's connector
  // identity is by construction in worker/connector/account.ts; this checks the token
  // isn't accepted as one.)
  const app = await jazzApp;
  const attempts = ["backend-sign-in", "backend-link/challenge"].flatMap((route) =>
    [{ Authorization: `Bearer ${alice.token}` }, { "X-Sammygram-Device-Proof": alice.token }].map(
      async (headers) => {
        const response = await page.request.post(`/jazz/apps/${app}/accounts/${route}`, {
          headers,
        });
        expect(response.status(), `${route} ${Object.keys(headers)[0]}`).toBe(401);
      },
    ),
  );
  await Promise.all(attempts);
});

test("Settings lists a connected app, and Disconnect ends its access", async ({ page }) => {
  await startNewAccount(page);
  const agent = await connectAgent(page, "Meal Bot");
  expect((await agent.call("list_meals", { from: today() })).meals).toEqual([]);

  await page.goto("/daily");
  await page.getByTitle("Application settings").filter({ visible: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByText(`${new URL(page.url()).origin}/mcp`)).toBeVisible();
  const row = settings.getByRole("listitem").filter({ hasText: "Meal Bot" });
  // The list is fetched when Settings opens.
  await expect(row).toContainText("agent.example", { timeout: 15_000 });
  await row.getByRole("button", { name: "Disconnect" }).click();
  await expect(row).toBeHidden({ timeout: 15_000 });

  await expect
    .poll(async () => (await rpc(page.request, agent.token, "tools/list", {})).status, {
      timeout: 15_000,
    })
    .toBe(401);
  const refreshed = await page.request.post("/oauth/token", {
    form: {
      grant_type: "refresh_token",
      refresh_token: agent.refreshToken ?? "",
      client_id: agent.clientId,
    },
  });
  expect(refreshed.status()).toBe(400);

  // The account itself is untouched: the browser still writes.
  await page.keyboard.press("Escape");
  await addMeal(page, { food: "Toast", category: "Breakfast", grams: 30, caloriesPerUnit: 2.5 });
  await expect(page.getByText("Toast").first()).toBeVisible();
});

test("a signed-out visitor is brought back to the connection after starting", async ({ page }) => {
  const { query, state } = await beginConnecting(page.request, "Later Bot");
  await page.goto(`/connect?${query}`);
  // The welcome screen, with the connection remembered.
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("First name").fill("Newcomer");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Connect Later Bot to Sammygram?")).toBeVisible();
  await expect(page.getByText("agent.example")).toBeVisible();

  const callback = await callbackOf(page, () =>
    page.getByRole("button", { name: "Cancel" }).click(),
  );
  expect(callback.searchParams.get("error")).toBe("access_denied");
  expect(callback.searchParams.get("state")).toBe(state);
});

test("an app's changes are logged, and it or the user can undo them", async ({ page }) => {
  test.slow(); // Two connections and a trip through Settings.
  await startNewAccount(page);
  await addMeal(page, { food: "Oatmeal", category: "Breakfast", grams: 80, caloriesPerUnit: 3.8 });
  const agent = await connectAgent(page, "Meal Bot");
  const other = await connectAgent(page, "Other Bot");
  const meals = async () => (await agent.call("list_meals", { from: today() })).meals;
  const [oatmeal] = await meals();

  // The app undoes its own add.
  await agent.call("add_meal", { timestamp: localTimestamp(), foodName: "Oatmeal", weight: 50 });
  expect(await meals()).toHaveLength(2);
  // Another connected app can't undo it.
  expect((await other.call("undo_last_change")).error).toContain("no change of yours");
  expect(await agent.call("undo_last_change")).toMatchObject({
    undone: expect.stringMatching(/^Logged Oatmeal, 50 g, on \w+ \d+, \d{4}$/),
    rowsRestored: 1,
    rowsSkippedBecauseChangedSince: 0,
  });
  expect(await meals()).toEqual([oatmeal]);

  // A change, then the undo before it: each call walks one change further back.
  await agent.call("update_meal", { id: oatmeal.id, weight: 100, notes: "seconds" });
  expect((await meals())[0]).toMatchObject({ weight: 100, calories: 380, notes: "seconds" });
  // The summary says which day and what changed.
  expect((await agent.call("undo_last_change")).undone).toMatch(
    /^Changed Oatmeal on \w+ \d+, \d{4}: 80 g → 100 g, notes$/,
  );
  expect(await meals()).toEqual([oatmeal]);
  expect((await agent.call("undo_last_change")).error).toContain("no change of yours");

  // The app deletes a meal; the user brings it back from the changes page, which
  // Settings links to.
  expect((await agent.call("delete_meal", { id: oatmeal.id })).deleted.id).toBe(oatmeal.id);
  expect(await meals()).toEqual([]);
  await page.goto("/daily");
  await expect(page.getByText("Oatmeal")).toHaveCount(0);
  await page.getByTitle("Application settings").filter({ visible: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("link", { name: "See what connected apps have changed" }).click();
  await expect(page).toHaveURL(/\/changes$/);
  await expect(settings).toBeHidden();
  // Back returns to the page it was opened from.
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(/\/daily$/);
  await page.goForward();
  const deleted = page.getByRole("listitem").filter({ hasText: "Deleted Oatmeal, 80 g, on" });
  await expect(deleted).toContainText("Meal Bot");
  await deleted.getByRole("button", { name: "Undo" }).click();
  await expect(deleted).toContainText("Undone");
  await page.goto("/daily");
  await expect(page.getByText("Oatmeal").first()).toBeVisible();
  // Back with the same id and values, and no longer the app's to undo.
  await expect.poll(meals).toEqual([oatmeal]);
  expect((await agent.call("undo_last_change")).error).toContain("no change of yours");

  // An undo leaves alone what the user changed afterwards.
  const added = await agent.call("add_weigh_in", { date: today(), weight: 40, unit: "kg" });
  await other.call("update_weigh_in", { id: added.weighIn.id, weight: 41 });
  expect(await agent.call("undo_last_change")).toMatchObject({
    rowsRestored: 0,
    rowsSkippedBecauseChangedSince: 1,
  });
  expect((await agent.call("list_weigh_ins")).weighIns).toHaveLength(1);

  // On the changes page, changes can be undone in any order. One that can't be yet (a later
  // change sits on top of it) stays in the list, and works once that one is undone.
  await agent.call("update_meal", { id: oatmeal.id, notes: "first" });
  await agent.call("update_meal", { id: oatmeal.id, notes: "second" });
  // This time by the header's link, which is there now that an app has changed something.
  await page.goto("/daily");
  await page
    .getByRole("link", { name: "Changes by connected apps" })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(/\/changes$/);
  // Opened directly, with nothing to go back to, Back goes to the Daily page.
  await page.goto("/changes");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(/\/daily$/);
  await page.goto("/changes");
  const changed = page.getByRole("listitem").filter({ hasText: /Changed Oatmeal on .*: notes/ });
  const [newer, older] = [changed.nth(0), changed.nth(1)];
  await older.getByRole("button", { name: "Undo" }).click();
  await expect(older).toContainText("Nothing to undo");
  await expect(older.getByRole("button", { name: "Undo" })).toBeEnabled();
  expect((await meals())[0].notes).toBe("second");
  await newer.getByRole("button", { name: "Undo" }).click();
  await expect(newer).toContainText("Undone");
  await older.getByRole("button", { name: "Undo" }).click();
  await expect(older).toContainText("Undone");
  await expect.poll(meals).toEqual([oatmeal]);
});

test("a rename is previewed, applied as previewed, and undone as one change", async ({
  page,
  browser,
}) => {
  // Another account's meals in the same categories, more than one rename reads: they must
  // not use up this one's limits.
  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  await startNewAccount(otherPage, "Other");
  const otherData = await openDataCard(otherPage);
  await importFile(otherPage, {
    version: "1.2",
    exportDate: new Date().toISOString(),
    profile: {},
    mealEntries: Array.from({ length: 107 }, (_, i) => ({
      id: `co_zOther${i}`,
      timestamp: localTimestamp(),
      foodName: "Nuts",
      foodCategory: i < 2 ? "Snacks" : "Treats",
      caloriesPerGram: 6,
      weightInGrams: 10,
      totalCalories: 60,
    })),
    weightEntries: [],
  });
  await expect(otherData.getByRole("alert")).toContainText("Imported 107 meals");
  const other = await connectAgent(otherPage);
  // Once the import has reached the server.
  await expect
    .poll(async () => (await other.call("list_meals", { from: today() })).meals.length, {
      timeout: 20_000,
    })
    .toBe(107);
  await otherContext.close();

  await startNewAccount(page);
  const agent = await connectAgent(page);
  const log = (foodName: string, foodCategory: string) =>
    agent.call("add_meal", {
      timestamp: localTimestamp(),
      foodName,
      foodCategory,
      weight: 10,
      caloriesPerUnit: 4,
    });
  await log("Biscuit", "Treats");
  await log("Chew", "Treats");
  await log("Apple", "Snacks");
  const categories = async () =>
    (await agent.call("list_meals", { from: today() })).meals
      .map((meal: { foodCategory: string }) => meal.foodCategory)
      .toSorted();
  const rename = { field: "foodCategory", from: "Treats", to: "Snacks" };

  const preview = await agent.call("preview_rename", rename);
  expect(preview).toMatchObject({
    mealsToChange: 2,
    moreMealsRemain: false,
    newNameAlreadyInUse: true,
    firstDay: today(),
  });
  expect(preview.sample).toHaveLength(2);
  expect(await categories()).toEqual(["Snacks", "Treats", "Treats"]);

  // Not without the preview's token, and not once the meals have changed since.
  expect((await agent.call("apply_rename", { ...rename, token: "0".repeat(24) })).error).toContain(
    "preview_rename again",
  );
  await log("Biscuit", "Treats");
  expect(await categories()).toHaveLength(4);
  expect((await agent.call("apply_rename", { ...rename, token: preview.token })).error).toContain(
    "preview_rename again",
  );
  expect(await categories()).toEqual(["Snacks", "Treats", "Treats", "Treats"]);

  const again = await agent.call("preview_rename", rename);
  expect(await agent.call("apply_rename", { ...rename, token: again.token })).toMatchObject({
    renamed: 3,
  });
  expect(await categories()).toEqual(["Snacks", "Snacks", "Snacks", "Snacks"]);

  // Undo separates the merged names again: only the renamed meals go back.
  expect(await agent.call("undo_last_change")).toMatchObject({ rowsRestored: 3 });
  expect(await categories()).toEqual(["Snacks", "Treats", "Treats", "Treats"]);

  expect((await agent.call("preview_rename", { ...rename, from: "Nothing" })).mealsToChange).toBe(
    0,
  );

  // A first meal under the new name turns a rename into a merge: preview again.
  const fresh = { field: "foodCategory", from: "Treats", to: "Goodies" };
  const stale = await agent.call("preview_rename", fresh);
  expect(stale.newNameAlreadyInUse).toBe(false);
  await log("Pear", "Goodies");
  expect((await agent.call("apply_rename", { ...fresh, token: stale.token })).error).toContain(
    "preview_rename again",
  );
});

test("a rename changes at most 100 meals at a time, each undone on its own", async ({ page }) => {
  await startNewAccount(page);
  const dataCard = await openDataCard(page);
  await importFile(page, {
    version: "1.2",
    exportDate: new Date().toISOString(),
    profile: {},
    mealEntries: Array.from({ length: 105 }, (_, i) => ({
      id: `co_zKibble${i}`,
      timestamp: localTimestamp(),
      foodName: "Kibble",
      foodCategory: "Dry",
      caloriesPerGram: 4,
      weightInGrams: 10,
      totalCalories: 40,
    })),
    weightEntries: [],
  });
  await expect(dataCard.getByRole("alert")).toContainText("Imported 105 meals");
  await page.keyboard.press("Escape");
  const agent = await connectAgent(page);
  await page.goto("/daily");
  const rename = { field: "foodCategory", from: "Dry", to: "Dry food" };
  const named = async (category: string) =>
    (await agent.call("list_meals", { from: today() })).meals.filter(
      (meal: { foodCategory: string }) => meal.foodCategory === category,
    ).length;

  // Once the import has reached the server.
  await expect.poll(() => named("Dry"), { timeout: 20_000 }).toBe(105);
  const first = await agent.call("preview_rename", rename);
  expect(first).toMatchObject({ mealsToChange: 100, moreMealsRemain: true });
  expect(await agent.call("apply_rename", { ...rename, token: first.token })).toMatchObject({
    renamed: 100,
    moreMealsRemain: true,
  });
  expect(await named("Dry")).toBe(5);

  const rest = await agent.call("preview_rename", rename);
  expect(rest).toMatchObject({ mealsToChange: 5, moreMealsRemain: false });
  await agent.call("apply_rename", { ...rename, token: rest.token });
  expect(await named("Dry food")).toBe(105);

  // Undo walks back one apply at a time.
  expect(await agent.call("undo_last_change")).toMatchObject({ rowsRestored: 5 });
  expect(await agent.call("undo_last_change")).toMatchObject({ rowsRestored: 100 });
  expect(await named("Dry")).toBe(105);
});

test("the consent API acts only for a caller that proves its account", async ({ page }) => {
  await startNewAccount(page);
  const { query } = await beginConnecting(page.request);
  const bodies: Record<string, unknown> = {
    approve: { query: query.toString() },
    connections: {},
    disconnect: { id: "anything" },
    undo: { group: "anything" },
  };
  const answers = await Promise.all(
    Object.entries(bodies).flatMap(([route, data]) =>
      [{}, { Authorization: `Bearer ${randomBytes(24).toString("base64url")}` }].map(
        async (headers) => {
          const response = await page.request.post(`/api/connector/${route}`, { data, headers });
          return [route, response.status()];
        },
      ),
    ),
  );
  expect(answers).toEqual(
    Object.keys(bodies).flatMap((route) => [
      [route, 401],
      [route, 401],
    ]),
  );
});

test("an account can connect a second app, and each is listed", async ({ page }) => {
  await startNewAccount(page);
  const first = await connectAgent(page, "First Bot");
  // The account already has its connector identity: this one approves without linking.
  const second = await connectAgent(page, "Second Bot");
  expect((await first.call("list_meals", { from: today() })).meals).toEqual([]);
  expect((await second.call("list_meals", { from: today() })).meals).toEqual([]);

  await page.goto("/daily");
  await page.getByTitle("Application settings").filter({ visible: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("listitem")).toHaveCount(2, { timeout: 15_000 });
  await settings
    .getByRole("listitem")
    .filter({ hasText: "First Bot" })
    .getByRole("button", { name: "Disconnect" })
    .click();
  await expect(settings.getByRole("listitem")).toHaveCount(1);
  await expect
    .poll(async () => (await rpc(page.request, first.token, "tools/list", {})).status)
    .toBe(401);
  expect((await rpc(page.request, second.token, "tools/list", {})).status).toBe(200);
});

test("a connection link that can't be checked isn't called invalid", async ({ page }) => {
  await startNewAccount(page);
  await page.route("**/api/connector/request", (route) =>
    route.fulfill({ status: 503, json: { error: "unavailable" } }),
  );
  await page.goto("/connect?client_id=any");
  await expect(page.getByText("Couldn't open this connection link")).toBeVisible();

  await page.unroute("**/api/connector/request");
  await page.route("**/api/connector/request", (route) => route.abort());
  await page.reload();
  await expect(page.getByText("Sammygram couldn't be reached")).toBeVisible();
});

test("a new connection link never shows under the last one's app", async ({ page }) => {
  await startNewAccount(page);
  const second = Promise.withResolvers<void>();
  await page.route("**/api/connector/request", async (route) => {
    const isSecond = route.request().postData()!.includes("second");
    if (isSecond) await second.promise;
    await route.fulfill({
      json: {
        clientName: isSecond ? "Second App" : "First App",
        redirectHost: "agent.example",
        denyUrl: REDIRECT,
      },
    });
  });
  await page.goto("/connect?client_id=first");
  await expect(page.getByText("Connect First App to Sammygram?")).toBeVisible();

  // Within the page, as its router does it: no reload.
  await page.evaluate(() => {
    window.history.pushState(null, "", "/connect?client_id=second");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByRole("button", { name: "Allow" })).toBeHidden();
  second.resolve();
  await expect(page.getByText("Connect Second App to Sammygram?")).toBeVisible();
});

test("a connection link that isn't a real request says so", async ({ page }) => {
  await startNewAccount(page);
  await page.goto(
    "/connect?client_id=nobody&response_type=code&redirect_uri=https://evil.example/",
  );
  await expect(page.getByText("This connection link isn't valid")).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);

  // A real app, asking to be sent somewhere it didn't register.
  const { query } = await beginConnecting(page.request);
  query.set("redirect_uri", "https://evil.example/callback");
  await page.goto(`/connect?${query}`);
  await expect(page.getByText("This connection link isn't valid")).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
});
