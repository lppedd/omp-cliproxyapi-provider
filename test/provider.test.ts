import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ProviderConfig } from "@oh-my-pi/pi-coding-agent";
import { saveConfigFile } from "../extensions/lib.ts";
import {
	FastState,
	ModelRefreshCoordinator,
	type RegistrationTarget,
	registerCliproxyProvider,
} from "../extensions/provider.ts";
import { computeElapsedMs, isPrimaryUiSession } from "../extensions/tps.ts";

describe("FastState", () => {
	test("is effective only when globally enabled and the catalog advertises the tier", () => {
		const state = new FastState(false);
		state.setSupportedModelIds(["gpt-5.5"]);
		expect(state.isEffectiveFor("gpt-5.5")).toBe(false);

		state.setEnabled(true);
		expect(state.isEffectiveFor("gpt-5.5")).toBe(true);
		expect(state.isEffectiveFor("deepseek-v4.1-flash")).toBe(false);
	});

	test("replaces the capability set wholesale and ignores blank ids", () => {
		const state = new FastState(true);
		state.setSupportedModelIds(["gpt-5.5", "  "]);
		expect(state.isModelSupported("gpt-5.5")).toBe(true);

		state.setSupportedModelIds(["gpt-6-astra"]);
		expect(state.isModelSupported("gpt-5.5")).toBe(false);
		expect(state.isModelSupported("gpt-6-astra")).toBe(true);
	});

	test("trims the queried id, matching how CPA ids arrive", () => {
		const state = new FastState(true);
		state.setSupportedModelIds(["gpt-5.5"]);
		expect(state.isEffectiveFor(" gpt-5.5 ")).toBe(true);
	});
});

describe("ModelRefreshCoordinator", () => {
	test("invalidates the superseded generation when a newer refresh starts", () => {
		const coordinator = new ModelRefreshCoordinator();
		const first = coordinator.begin();
		expect(coordinator.isCurrent(first.generation)).toBe(true);

		const second = coordinator.begin();
		expect(coordinator.isCurrent(first.generation)).toBe(false);
		expect(coordinator.isCurrent(second.generation)).toBe(true);
		expect(first.signal.aborted).toBe(true);
		expect(second.signal.aborted).toBe(false);
	});
});

describe("tps run accounting", () => {
	test("only the interactive parent TUI session owns the footer", () => {
		const base = { hasUI: true, mode: "tui" } as const;
		expect(isPrimaryUiSession(base as never)).toBe(true);
		expect(isPrimaryUiSession({ hasUI: true, mode: "rpc" } as never)).toBe(false);
		expect(isPrimaryUiSession({ hasUI: false, mode: "print" } as never)).toBe(false);
	});

	test("excludes gate waiting that was already in effect when the run started", () => {
		const pause = { isPaused: () => true, getPausedDurationMs: () => 5_000 };
		expect(
			computeElapsedMs({
				startMs: 5_000,
				now: 10_000,
				pausedDurationAtStartMs: 4_000,
				pauseWasEnabledAtStart: true,
				pause,
			}),
		).toBe(4_000);
	});

	test("keeps counting when the pause began mid-run, since it only gates the next request", () => {
		const pause = { isPaused: () => true, getPausedDurationMs: () => 2_000 };
		expect(
			computeElapsedMs({
				startMs: 5_000,
				now: 8_000,
				pausedDurationAtStartMs: 2_000,
				pauseWasEnabledAtStart: false,
				pause,
			}),
		).toBe(3_000);
	});

	test("never reports negative elapsed time", () => {
		const pause = { isPaused: () => false, getPausedDurationMs: () => 0 };
		expect(
			computeElapsedMs({
				startMs: 9_000,
				now: 1_000,
				pausedDurationAtStartMs: 0,
				pauseWasEnabledAtStart: false,
				pause,
			}),
		).toBe(0);
	});
});

describe("registerCliproxyProvider", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "cliproxyapi-provider-"));
		// Fresh prices, so that no test asks models.dev for them.
		mkdirSync(join(dir, "tmp"));
		const prices = { timestamp: Date.now(), providers: { none: { models: {} } } };
		writeFileSync(join(dir, "tmp", "models-dev-cache.json"), JSON.stringify(prices));
		delete process.env.CLIPROXYAPI_API_KEY;
		delete process.env.CLIPROXYAPI_BASE_URL;
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function register(options: Partial<Parameters<typeof registerCliproxyProvider>[1]> = {}): ProviderConfig {
		let registered: ProviderConfig | undefined;
		const target = {
			pi: {
				unregisterProvider: () => {},
				registerProvider: (_id: string, config: ProviderConfig) => {
					registered = config;
				},
			},
			agentDir: dir,
			providerId: "cliproxyapi",
			providerName: "CLIProxyAPI",
			fastState: new FastState(false),
			refreshCoordinator: new ModelRefreshCoordinator(),
		} as unknown as RegistrationTarget;
		registerCliproxyProvider(target, { baseUrlInput: "http://127.0.0.1:1", ...options });
		return registered!;
	}

	test("has an address of its own only next to static models, because omp would prefer it to theirs", () => {
		expect(register().baseUrl).toBeUndefined();
		const model = { id: "a", baseUrl: "http://127.0.0.1:1/v1beta" } as never;
		expect(register({ models: [model] }).baseUrl).toBe("http://127.0.0.1:1/backend-api/");
	});

	test("lists the current models of the address that a later login in another process has saved", async () => {
		const config = register();
		let slug = "claude-opus-5-6";
		using server = Bun.serve({
			port: 0,
			fetch: (request) =>
				request.headers.get("authorization") === "Bearer broker-key"
					? Response.json({ models: request.url.includes("/v1beta/") ? [] : [{ slug }] })
					: new Response("", { status: 401 }),
		});
		saveConfigFile(dir, { baseUrl: server.url.origin });

		const first = await config.fetchDynamicModels!("broker-key");
		expect(first).toMatchObject([{ id: slug, api: "anthropic-messages", baseUrl: server.url.origin }]);

		slug = "gemini-3.5-flash";
		const second = await config.fetchDynamicModels!("broker-key");
		expect(second.map((model) => model.id)).toEqual([slug]);
	});

	test("lists nothing without a login or a key", async () => {
		expect(await register().fetchDynamicModels!(undefined)).toEqual([]);
	});
});
