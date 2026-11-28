import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";

/**
 * Pi 1.7.0 reports an invalid models.json in `createAgentSessionServices`
 * diagnostics instead of only failing later with "Model not found". The desktop
 * shows diagnostics as notices, so a typo in models.json has to reach the user.
 */
await test("a broken models.json reaches the first subscriber as a warning notice", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fxagent-models-json-notice-"));
  const agentDir = join(root, "agent");
  const workspacePath = join(root, "workspace");
  await mkdir(agentDir);
  await mkdir(workspacePath);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [] }));
  const modelsPath = join(agentDir, "models.json");
  // A quoted number is the typo pi's release notes name for this diagnostic.
  await writeFile(
    modelsPath,
    JSON.stringify({
      providers: {
        "fxagent-models-json": {
          baseUrl: "http://127.0.0.1:9/never-contact",
          apiKey: "LOCAL_TEST_CANARY",
          api: "openai-completions",
          models: [{ id: "kept", input: ["text"], contextWindow: "32000", maxTokens: 4096 }],
        },
      },
    }),
  );

  const driver = new PiSdkDriver({
    agentDir,
    catalogFilePath: join(agentDir, "catalogs.json"),
    createAgentSessionRuntimeImpl: async (options) =>
      createAgentSessionRuntimeWithNpmFallback({ ...options, tools: [] }),
  });
  const snapshot = await driver.createSession(
    { workspaceId: "models-json-workspace", path: workspacePath },
    {},
  );
  t.after(() => driver.closeSession(snapshot.ref));

  const notices: string[] = [];
  driver.subscribe(snapshot.ref, (event) => {
    if (event.type === "hostUiRequest" && event.request.kind === "notify") {
      notices.push(`${event.request.level}: ${event.request.message}`);
    }
  });

  assert.match(
    notices[0] ?? "",
    /^warning: models\.json error: Invalid models\.json schema:/,
    "the load reports the models.json error as a warning first",
  );
  assert.match(notices[0] ?? "", /providers\.fxagent-models-json\.models\.0\.contextWindow/);
  assert.match(notices[0] ?? "", new RegExp(`File: ${modelsPath}$`));
});
