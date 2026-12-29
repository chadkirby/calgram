// @vitest-environment node
import { expect, it, vi } from "vitest";
import { app } from "../../jazz/jazz.generated";
import { serviceWorker } from "../service-worker";

const PLAIN = "assets/jazz_wasm_plain_bg-abc.wasm";
const FULL = "assets/jazz_wasm_bg-abc.wasm";

/** Run the plugin on a build whose entry chunk names `assets`; returns the build error, if any. */
function errorFor(assets: string[]) {
  const entry = {
    type: "chunk",
    fileName: "assets/index.js",
    name: "index",
    code: assets.join(" "),
    isEntry: true,
    imports: [],
    dynamicImports: [],
  };
  const bundle = Object.fromEntries([
    ["index.html", { type: "asset", fileName: "index.html", source: "/assets/index.js" }],
    ["assets/index.js", entry],
    ...assets.map((fileName) => [
      fileName,
      { type: "asset", fileName, source: new Uint8Array([0]) },
    ]),
  ]);
  const error = vi.fn<(message: string) => void>();
  const { generateBundle } = serviceWorker() as unknown as {
    generateBundle: { handler(this: unknown, options: unknown, bundle: unknown): void };
  };
  generateBundle.handler.call({ error }, {}, bundle);
  return error.mock.calls[0]?.[0];
}

it("leaves out the Jazz engine the app doesn't load", () => {
  expect(errorFor([PLAIN, FULL])).toBeUndefined();
});

it("fails the build if the engine the app loads is missing or renamed", () => {
  expect(errorFor([FULL])).toContain("not: none");
  expect(errorFor(["assets/jazz_engine-abc.wasm"])).toContain("jazz_engine-abc.wasm");
});

it("fails the build if another engine would be precached too", () => {
  expect(errorFor([PLAIN, "assets/jazz_wasm_new_bg-abc.wasm"])).toContain("jazz_wasm_new_bg");
});

it("the schema has no encryption, for which Jazz loads the full engine", async () => {
  // Jazz's own rule, which it doesn't export.
  const jazz = import.meta.resolve("jazz-tools");
  const { declaresEncryption } = (await import(
    /* @vite-ignore */ new URL("./encryption/plain-schema.js", jazz).href
  )) as { declaresEncryption(app: unknown): boolean };
  expect(declaresEncryption(app)).toBe(false);
});
