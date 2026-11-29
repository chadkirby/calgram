// The connector's MCP server: the tools an agent sees. Each tool is a thin description
// over a function in ./tools.ts, run on the database of the account the token is for.
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Db } from "jazz-tools/backend";
import { z } from "zod";
import { bodyWeightUnits, calorieUnits, mealWeightUnits } from "../../src/schema";
import {
  addMeal,
  addWeighIn,
  applyRename,
  dailyTotals,
  deleteMeal,
  deleteWeighIn,
  findFoods,
  listMeals,
  listWeighIns,
  previewRename,
  ToolError,
  undoLastChange,
  updateMeal,
  updateWeighIn,
} from "./tools";

const INSTRUCTIONS = `Sammygram is the user's calorie tracker: meals weighed on a kitchen scale, and body weigh-ins.

- A meal is a food, its category, how much was weighed, and the food's calorie density. Calories are weight × density; you never set them directly.
- Before logging a food, call find_foods to see whether it has been logged before. If it has, use that exact foodName and leave out foodCategory and caloriesPerUnit so they match the last time.
- A meal's timestamp is the user's local time with its UTC offset (2026-11-28T12:30:00-08:00). Ask the user for their time zone if you don't know it; never send UTC.
- Food thrown out rather than eaten is logged with thrownOut: true and counts against the day.
- Every change you make is recorded and can be undone: by you with undo_last_change, or by the user in Sammygram's Settings. Tell the user that when you delete or rename.
- To rename a food or a category across its meals, call preview_rename, tell the user what it found (how many meals, and whether the new name is already in use, which merges the two), and call apply_rename only once they agree. One rename changes at most 100 meals; while moreMealsRemain is true, preview and apply again. The user agreeing to the rename covers the repeats.`;

const dayText = z.string().describe("A date, YYYY-MM-DD.");
const mealUnit = z.enum(mealWeightUnits);
const calorieUnit = z.enum(calorieUnits);

const mealFields = {
  timestamp: z
    .string()
    .describe(
      "The user's local date and time with its UTC offset, e.g. 2026-11-28T12:30:00-08:00.",
    ),
  foodName: z
    .string()
    .describe("The food. Reuse the exact name from find_foods when there is one."),
  foodCategory: z
    .string()
    .describe("The food's category, e.g. Breakfast or Treats. Leave out for a food logged before."),
  weight: z.number().positive().describe("How much food, in weightUnit."),
  weightUnit: mealUnit.describe(
    "Unit of weight. Defaults to the user's preferred unit. In update_meal, a unit sent without weight only changes the unit the same amount is shown in.",
  ),
  caloriesPerUnit: z
    .number()
    .nonnegative()
    .describe("Calories in one calorieUnit of the food. Leave out for a food logged before."),
  calorieUnit: calorieUnit.describe("Unit caloriesPerUnit is per. Defaults to g."),
  thrownOut: z.boolean().describe("True for food thrown out rather than eaten."),
  notes: z.string(),
};

const weighInFields = {
  date: dayText.describe("The day of the weigh-in, YYYY-MM-DD."),
  weight: z.number().positive(),
  unit: z.enum(bodyWeightUnits).describe("Defaults to the user's preferred unit."),
  notes: z.string(),
};

const range = {
  from: dayText.describe("First day, YYYY-MM-DD."),
  to: dayText.describe("Last day, inclusive. Defaults to the same day as from.").optional(),
};

/** What to tell the agent about a failure, so its next step is the right one. */
function failureText(error: unknown): string {
  if (error instanceof ToolError) return error.message;
  const { name, code } = error as { name?: string; code?: string };
  if (code === "no_account") {
    return "This connection is no longer linked to a Sammygram account. Ask the user to disconnect it in Sammygram's Settings and connect again.";
  }
  // The write is still queued and may yet be saved: a blind retry could log it twice.
  if (name === "WriteWaitTimeoutError") {
    return "Sammygram didn't confirm that change in time, and it may still be saved. Check with list_meals or list_weigh_ins before trying again, so it isn't entered twice.";
  }
  if (name === "PersistedWriteRejectedError") {
    return "Sammygram refused that change. Trying again won't help.";
  }
  return "Sammygram couldn't do that just now. Nothing was changed.";
}

/** Run a tool function, answering its result as JSON and a `ToolError` as a tool error. */
async function answer(run: () => Promise<Record<string, unknown>>) {
  try {
    const result = await run();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (error) {
    if (!(error instanceof ToolError)) console.error("Connector tool failed:", error);
    return { content: [{ type: "text" as const, text: failureText(error) }], isError: true };
  }
}

/** The MCP endpoint. `db` opens the database of the account a request's token is for. */
export function connectorMcp(db: (accountId: string) => Promise<Db>) {
  const handler = createMcpHandler(({ authInfo }) => {
    const accountId = String(authInfo?.extra?.accountId ?? "");
    const open = () => db(accountId);
    const who = {
      app: String(authInfo?.extra?.app ?? "An app"),
      clientId: authInfo?.clientId ?? "",
    };
    const server = new McpServer(
      { name: "sammygram", title: "Sammygram", version: "1.0.0" },
      { instructions: INSTRUCTIONS },
    );
    const read = { readOnlyHint: true, openWorldHint: false };
    const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

    server.registerTool(
      "list_meals",
      {
        title: "List meals",
        description:
          "The meals logged on a day or a range of up to 31 days, oldest first, with each day's calorie total.",
        inputSchema: z.object(range),
        annotations: read,
      },
      (args) => answer(async () => listMeals(await open(), args)),
    );
    server.registerTool(
      "daily_totals",
      {
        title: "Daily calorie totals",
        description:
          "Calories and meal count for each day in a range of up to 366 days, without the meals themselves.",
        inputSchema: z.object(range),
        annotations: read,
      },
      (args) => answer(async () => dailyTotals(await open(), args)),
    );
    server.registerTool(
      "find_foods",
      {
        title: "Find foods",
        description:
          "Foods the user has logged before, most recent first, each with the category and calorie density of its latest meal. Up to 50; narrow with query.",
        inputSchema: z.object({
          query: z.string().describe("Part of a food name, any case.").optional(),
        }),
        annotations: read,
      },
      (args) => answer(async () => findFoods(await open(), args)),
    );
    server.registerTool(
      "add_meal",
      {
        title: "Log a meal",
        description:
          "Log one meal. For a food logged before, foodCategory and caloriesPerUnit default to its latest meal's. A new food needs both.",
        inputSchema: z.object({
          timestamp: mealFields.timestamp,
          foodName: mealFields.foodName,
          foodCategory: mealFields.foodCategory.optional(),
          weight: mealFields.weight,
          weightUnit: mealFields.weightUnit.optional(),
          caloriesPerUnit: mealFields.caloriesPerUnit.optional(),
          calorieUnit: mealFields.calorieUnit.optional(),
          thrownOut: mealFields.thrownOut.optional(),
          notes: mealFields.notes.optional(),
        }),
        annotations: write,
      },
      (args) => answer(async () => addMeal(await open(), args, who)),
    );
    server.registerTool(
      "update_meal",
      {
        title: "Change a meal",
        description:
          "Change fields of one meal, by its id from list_meals. Fields left out stay as they are; calories are recalculated when the weight or calorie density changes.",
        inputSchema: z.object({
          id: z.string(),
          ...z.object(mealFields).partial().shape,
        }),
        annotations: { ...write, idempotentHint: true },
      },
      (args) => answer(async () => updateMeal(await open(), args, who)),
    );
    server.registerTool(
      "list_weigh_ins",
      {
        title: "List weigh-ins",
        description: "The user's body weigh-ins, oldest first, optionally within a range of days.",
        inputSchema: z.object({ from: dayText.optional(), to: dayText.optional() }),
        annotations: read,
      },
      (args) => answer(async () => listWeighIns(await open(), args)),
    );
    server.registerTool(
      "add_weigh_in",
      {
        title: "Log a weigh-in",
        description: "Log one body weigh-in for a day.",
        inputSchema: z.object({
          date: weighInFields.date,
          weight: weighInFields.weight,
          unit: weighInFields.unit.optional(),
          notes: weighInFields.notes.optional(),
        }),
        annotations: write,
      },
      (args) => answer(async () => addWeighIn(await open(), args, who)),
    );
    server.registerTool(
      "update_weigh_in",
      {
        title: "Change a weigh-in",
        description: "Change fields of one weigh-in, by its id from list_weigh_ins.",
        inputSchema: z.object({
          id: z.string(),
          ...z.object(weighInFields).partial().shape,
        }),
        annotations: { ...write, idempotentHint: true },
      },
      (args) => answer(async () => updateWeighIn(await open(), args, who)),
    );
    const remove = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
    server.registerTool(
      "delete_meal",
      {
        title: "Delete a meal",
        description: "Delete one meal, by its id from list_meals. undo_last_change brings it back.",
        inputSchema: z.object({ id: z.string() }),
        annotations: remove,
      },
      (args) => answer(async () => deleteMeal(await open(), args, who)),
    );
    server.registerTool(
      "delete_weigh_in",
      {
        title: "Delete a weigh-in",
        description:
          "Delete one weigh-in, by its id from list_weigh_ins. undo_last_change brings it back.",
        inputSchema: z.object({ id: z.string() }),
        annotations: remove,
      },
      (args) => answer(async () => deleteWeighIn(await open(), args, who)),
    );

    const rename = {
      field: z
        .enum(["foodName", "foodCategory"])
        .describe("What to rename: a food (foodName) or a category (foodCategory)."),
      from: z.string().describe("The current name, exactly as stored."),
      to: z.string().describe("The new name."),
    };
    server.registerTool(
      "preview_rename",
      {
        title: "Preview a rename",
        description:
          "What renaming a food or a category would change: up to 100 of the meals that have it, the days they span, whether more remain, whether the new name is already in use (a merge), a few examples, and a token for apply_rename. Changes nothing.",
        inputSchema: z.object(rename),
        annotations: read,
      },
      (args) => answer(async () => previewRename(await open(), args)),
    );
    server.registerTool(
      "apply_rename",
      {
        title: "Rename a food or category",
        description:
          "Rename the meals preview_rename described (at most 100), using its token. Refused if they changed since the preview. Ask the user first. If moreMealsRemain is true, preview and apply again. undo_last_change reverses one apply at a time.",
        inputSchema: z.object({
          ...rename,
          token: z
            .string()
            .describe("The token from preview_rename for the same field, from and to."),
        }),
        annotations: remove,
      },
      (args) => answer(async () => applyRename(await open(), args, who)),
    );
    server.registerTool(
      "undo_last_change",
      {
        title: "Undo your last change",
        description:
          "Undo the most recent change this app made that hasn't been undone: an add, a change, a delete or a whole rename. Rows the user has changed again since are left alone and counted. Calling it again undoes the change before that. It can't undo changes made in the app or by another connected app.",
        inputSchema: z.object({}),
        annotations: write,
      },
      () => answer(async () => undoLastChange(await open(), who)),
    );
    return server;
  });
  return handler;
}
