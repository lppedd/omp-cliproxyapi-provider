import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	type AssistantMessage,
	type SimpleStreamOptions,
	streamSimple,
	THINKING_EFFORTS,
	type ToolResultMessage,
} from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import {
	buildThinking,
	CONFIG_FILE_NAME,
	codexModelId,
	decodeRefreshMeta,
	encodeRefreshMeta,
	loadModelsCache,
	loadMappedModels,
	MODELS_CACHE_FILE_NAME,
	MODELS_CACHE_VERSION,
	resolveEndpoints,
	resolveIdentity,
	saveModelsCache,
	toOmpModel,
	parseBooleanSetting,
	resolveFastDefault,
	resolvePauseDefault,
	saveConfigFile,
	supportsFastServiceTier,
} from "../extensions/lib.ts";
import { completeCost } from "../extensions/protocol.ts";

let dir: string;

/** omp's constant for the name of an effort. */
function effort(name: string) {
	return THINKING_EFFORTS.find((known) => String(known) === name)!;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "cliproxyapi-lib-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
	delete process.env.CLIPROXYAPI_CLIENT_VERSION;
	delete process.env.CLIPROXYAPI_FAST;
	delete process.env.CLIPROXYAPI_PROVIDER_ID;
});

describe("resolveEndpoints", () => {
	test("maps every documented baseUrl shape onto the CPA inference and models endpoints", () => {
		const cases: Array<{ input: string; inference: string; models: string }> = [
			{
				input: "http://127.0.0.1:8317",
				inference: "http://127.0.0.1:8317/backend-api/",
				models: "http://127.0.0.1:8317/v1/models?client_version=omp",
			},
			{
				input: "https://cpa.example.com/v1",
				inference: "https://cpa.example.com/backend-api/",
				models: "https://cpa.example.com/v1/models?client_version=omp",
			},
			{
				input: "https://cpa.example.com/backend-api",
				inference: "https://cpa.example.com/backend-api/",
				models: "https://cpa.example.com/v1/models?client_version=omp",
			},
			{
				input: "https://cpa.example.com/backend-api/",
				inference: "https://cpa.example.com/backend-api/",
				models: "https://cpa.example.com/v1/models?client_version=omp",
			},
			{
				input: "https://cpa.example.com/",
				inference: "https://cpa.example.com/backend-api/",
				models: "https://cpa.example.com/v1/models?client_version=omp",
			},
			{
				input: "cpa.example.com:8317",
				inference: "http://cpa.example.com:8317/backend-api/",
				models: "http://cpa.example.com:8317/v1/models?client_version=omp",
			},
			{
				input: "https://cpa.example.com/proxy/v1/",
				inference: "https://cpa.example.com/proxy/backend-api/",
				models: "https://cpa.example.com/proxy/v1/models?client_version=omp",
			},
		];

		for (const { input, inference, models } of cases) {
			const resolved = resolveEndpoints(input);
			expect({ input, inference: resolved.inferenceBaseUrl, models: resolved.modelsUrl }).toEqual({
				input,
				inference,
				models,
			});
		}
	});

	test("rejects an empty base URL", () => {
		expect(() => resolveEndpoints("   ")).toThrow("baseUrl is empty");
	});

	test("honors CLIPROXYAPI_CLIENT_VERSION so a deployment can reject the default", () => {
		process.env.CLIPROXYAPI_CLIENT_VERSION = "pi";
		expect(resolveEndpoints("http://127.0.0.1:8317").modelsUrl).toBe(
			"http://127.0.0.1:8317/v1/models?client_version=pi",
		);
	});
});

describe("buildThinking", () => {
	test("keeps only omp's effort ladder, in canonical order, dropping CPA's ultra", () => {
		const thinking = buildThinking(["high", "ultra", "low", "medium"]);
		expect(thinking?.mode).toBe("effort");
		expect(thinking?.efforts.map(String)).toEqual(["low", "medium", "high"]);
	});

	test("returns undefined when no CPA level maps onto an omp effort", () => {
		expect(buildThinking(["ultra"])).toBeUndefined();
		expect(buildThinking([])).toBeUndefined();
	});

	test("normalizes case and duplicates", () => {
		expect(buildThinking(["HIGH", "high", " High "])?.efforts.map(String)).toEqual(["high"]);
	});
});

describe("toOmpModel", () => {
	const context = { inferenceBaseUrl: "https://cpa.example.com/sub/backend-api/" };
	const base = {
		slug: "gpt-5.6-luna",
		display_name: "Luna",
		context_window: 272000,
		input_modalities: ["text", "image"],
	};

	test("maps a CPA model onto an omp provider model", () => {
		const mapped = toOmpModel(
			{ ...base, supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] },
			context,
		);
		expect(mapped?.id).toBe("gpt-5.6-luna");
		expect(mapped?.name).toBe("Luna");
		expect(mapped?.reasoning).toBe(true);
		expect(mapped?.input).toEqual(["text", "image"]);
		expect(mapped?.contextWindow).toBe(272000);
		expect(mapped?.maxTokens).toBe(128000);
		expect(mapped?.api).toBe("openai-codex-responses");
		expect(mapped?.baseUrl).toBe("https://cpa.example.com/sub/backend-api/");
		expect(mapped?.thinking?.mode).toBe("effort");
		expect(mapped?.thinking?.efforts.map(String)).toEqual(["low", "high"]);
	});

	test("treats a model whose only level is none as non-reasoning without an effort ladder", () => {
		const mapped = toOmpModel({ ...base, supported_reasoning_levels: ["none"] }, context);
		expect(mapped?.reasoning).toBe(false);
		expect(mapped?.thinking).toBeUndefined();
	});

	test("skips hidden models and empty slugs", () => {
		expect(toOmpModel({ ...base, visibility: "hide" }, context)).toBeNull();
		expect(toOmpModel({ ...base, slug: "  ", id: "" }, context)).toBeNull();
	});

	test("falls back to max_context_window, then the default window", () => {
		expect(toOmpModel({ slug: "a", max_context_window: 400000 }, context)?.contextWindow).toBe(400000);
		expect(toOmpModel({ slug: "a" }, context)?.contextWindow).toBe(128000);
	});

	test("always includes text input even when CPA omits the modality", () => {
		expect(toOmpModel({ slug: "a", input_modalities: ["image"] }, context)?.input).toEqual(["text", "image"]);
	});

	test("sends Claude and Gemini over their own protocols, GPT over the codex one, others and some resellers' models over Responses", () => {
		const route = (slug: string, display_name?: string) => {
			const mapped = toOmpModel({ slug, display_name }, context);
			return [mapped?.api, mapped?.baseUrl];
		};
		const claude = ["anthropic-messages", "https://cpa.example.com/sub"];
		const gemini = ["google-generative-ai", "https://cpa.example.com/sub/v1beta"];
		const codex = ["openai-codex-responses", "https://cpa.example.com/sub/backend-api/"];
		const responses = ["openai-responses", "https://cpa.example.com/sub/v1"];

		expect(route("claude-opus-5-6", "Claude Opus 5.6")).toEqual(claude);
		expect(route("team/claude-opus-5-6")).toEqual(claude);
		expect(route("gemini-3.5-flash")).toEqual(gemini);
		expect(route("gpt-6.1-terra")).toEqual(codex);
		expect(route("team/gpt-6.1-terra")).toEqual(codex);

		for (const slug of ["grok-4.7", "muse-wonder-1.0", "kimi-k2.5", "glm-5.3", "team/deepseek-v4", "gpt-oss-120b"]) {
			expect(route(slug)).toEqual(responses);
		}

		expect(route("devin/gpt-6-2-sol")).toEqual(codex);
		expect(route("copilot/gpt-6.2-sol", "GPT-6.2 Sol")).toEqual(responses);
		expect(route("team/copilot/gpt-6.2-sol")).toEqual(responses);
		expect(route("copilot/claude-opus-5.6", "Claude Opus 5.6")).toEqual(responses);
		expect(route("team/copilot/claude-opus-5.6")).toEqual(responses);
		expect(route("copilot/gemini-4-argon")).toEqual(gemini);
		expect(route("devin/gemini-4-argon")).toEqual(responses);
		expect(route("team/devin/gemini-4-argon")).toEqual(responses);
		expect(route("devin/claude-opus-5-6")).toEqual(claude);

		// CPA displays an alias under its upstream id.
		expect(route("my-opus", "claude-opus-5-6")).toEqual(claude);
		expect(route("team/my-flash", "gemini-3.5-flash")).toEqual(gemini);
		expect(route("my-grok", "grok-4.7")).toEqual(responses);
	});

	test("sends the Claude models of an OpenAI-compatible service over Chat Completions, but not its Gemini models", () => {
		const route = (slug: string, owner: string, display_name?: string) =>
			toOmpModel({ slug, display_name }, { ...context, owners: new Map([[slug, owner]]) })?.api;
		expect(route("claude-opus-5-6", "my-service")).toBe("openai-completions");
		expect(route("team/claude-opus-5-6-work", "my-service")).toBe("openai-completions");
		expect(route("gemini-3.5-flash", "my-service")).toBe("google-generative-ai");

		for (const owner of [
			"anthropic",
			"antigravity",
			"google",
			"openai",
			"xai",
			"meta",
			"copilot",
			"devin",
			"cognition",
			"",
		]) {
			expect(route("claude-opus-5-6", owner)).toBe("anthropic-messages");
		}
		expect(route("my-opus", "anthropic", "claude-opus-5-6")).toBe("anthropic-messages");
		// The id is enough to recognize Copilot and Devin.
		expect(route("copilot/claude-opus-5.6", "other")).toBe("openai-responses");
		expect(route("devin/claude-opus-5-6", "other")).toBe("anthropic-messages");
	});

	test("lists Claude's efforts for a service's models, but only sends those that CPA lists", () => {
		const map = (slug: string, supported_reasoning_levels = ["low", "medium", "high"]) =>
			toOmpModel({ slug, supported_reasoning_levels }, { ...context, owners: new Map([[slug, "my-service"]]) });
		expect(map("claude-opus-5-6")?.thinking).toEqual({
			mode: "effort",
			efforts: ["low", "medium", "high", "xhigh", "max"].map(effort),
			effortMap: { xhigh: "high", max: "high" },
			defaultLevel: effort("medium"),
		});
		// CPA would answer with an error to one below its lowest.
		expect(map("claude-sonnet-4-5")?.thinking?.effortMap).toEqual({ minimal: "low", xhigh: "high" });
		expect(map("claude-opus-5-6", ["high", "xhigh", "max"])?.thinking?.effortMap).toEqual({
			low: "high",
			medium: "high",
		});
		// An empty list means a token budget, which CPA makes of any effort.
		expect(map("claude-opus-5-6", [])?.thinking?.effortMap).toStrictEqual({});
		// CPA lists efforts for every model of a service, also for those that can't think.
		expect(map("claude-3-5-haiku-20241022")).toMatchObject({ reasoning: false, thinking: undefined });
	});

	describe("a request to a service's Claude model", () => {
		interface ServiceRequest {
			messages: Array<{ role: string }>;
		}

		const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
		const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

		/** What omp sends after a tool call with thinking and one without. */
		async function send(baseUrl: string, options: SimpleStreamOptions) {
			const requests: ServiceRequest[] = [];
			using server = Bun.serve({
				port: 0,
				async fetch(request) {
					requests.push((await request.json()) as ServiceRequest);
					const chunk = { choices: [{ index: 0, delta: { content: "Done." }, finish_reason: "stop" }] };
					return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
						headers: { "content-type": "text/event-stream" },
					});
				},
			});
			const spec = toOmpModel(
				{ slug: "claude-opus-5-6", supported_reasoning_levels: ["low", "medium", "high"] },
				{ inferenceBaseUrl: `${baseUrl}/backend-api/`, owners: new Map([["claude-opus-5-6", "my-service"]]) },
			)!;
			// The compat settings of a remote address, but a request to the server above
			const model = { ...buildModel({ ...spec, provider: "cliproxyapi" }), baseUrl: `${server.url.origin}/v1` };
			const reply = (id: string, thinking?: string): AssistantMessage => ({
				role: "assistant",
				api: model.api,
				provider: model.provider,
				model: model.id,
				content: [
					...(thinking ? [{ type: "thinking" as const, thinking, thinkingSignature: "reasoning_content" }] : []),
					{ type: "toolCall", id, name: "read", arguments: {} },
				],
				usage: { ...usage, cost },
				stopReason: "toolUse",
				timestamp: 1,
			});
			const result = (toolCallId: string): ToolResultMessage => ({
				role: "toolResult",
				toolCallId,
				toolName: "read",
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: 1,
			});
			const messages = [
				{ role: "user" as const, content: "Hi", timestamp: 1 },
				reply("call_1", "A thought"),
				result("call_1"),
				reply("call_2"),
				result("call_2"),
			];
			await streamSimple(model, { messages }, { apiKey: "key", ...options }).result();
			return requests;
		}

		for (const baseUrl of ["http://127.0.0.1:8317", "https://cpa.example.com"]) {
			test(`returns the thinking only where there was some, with CPA at ${baseUrl}`, async () => {
				const requests = await send(baseUrl, { reasoning: effort("max") });
				// omp doesn't try out how the service takes the effort.
				expect(requests).toHaveLength(1);
				expect(requests[0]).toMatchObject({ reasoning_effort: "high" });
				expect(requests[0]).not.toHaveProperty("store");
				const replies = requests[0]!.messages.filter((message) => message.role === "assistant");
				expect(replies[0]).toMatchObject({ reasoning_content: "A thought" });
				expect(replies[1]).not.toHaveProperty("reasoning_content");
			});

			test(`marks the end of the chat for the prompt cache, with CPA at ${baseUrl}`, async () => {
				const requests = await send(baseUrl, {});
				expect(JSON.stringify(requests).match(/cache_control/g)).toHaveLength(1);
				expect(requests[0]!.messages.at(-1)).toMatchObject({
					role: "tool",
					content: [{ type: "text", text: "ok", cache_control: { type: "ephemeral" } }],
				});
			});
		}
	});

	test("leaves out the output limit only where it is a guess", () => {
		const omitted = (slug: string) => toOmpModel({ slug }, context)?.omitMaxOutputTokens;
		expect(omitted("glm-5.3")).toBe(true);
		expect(omitted("claude-opus-5-6")).toBeUndefined();
		expect(omitted("gpt-6.1-terra")).toBeUndefined();
		expect(omitted("devin/gemini-4-argon")).toBe(true);
		// Without one, CPA would add a lower one.
		expect(omitted("copilot/claude-opus-5.6")).toBeUndefined();
		const owners = new Map([["claude-opus-5-6", "my-service"]]);
		expect(toOmpModel({ slug: "claude-opus-5-6" }, { ...context, owners })?.omitMaxOutputTokens).toBeUndefined();
	});

	test("takes the efforts from CPA for models on the usual Responses protocol", () => {
		const mapped = toOmpModel({ slug: "kimi-k3", supported_reasoning_levels: ["low", "high", "max"] }, context);
		expect(mapped?.thinking?.mode).toBe("effort");
		expect(mapped?.thinking?.efforts.map(String)).toEqual(["low", "high", "max"]);
	});

	test("takes the efforts and limits of Copilot's Claude models from CPA", () => {
		const limits = new Map([["copilot/claude-opus-5.6", { input: 272000, output: 64000 }]]);
		const mapped = toOmpModel(
			{ slug: "copilot/claude-opus-5.6", supported_reasoning_levels: ["low", "high"], context_window: 400000 },
			{ ...context, limits },
		);
		expect(mapped).toMatchObject({ reasoning: true, contextWindow: 272000, maxTokens: 64000 });
		expect(mapped?.thinking?.mode).toBe("effort");
		expect(mapped?.thinking?.efforts.map(String)).toEqual(["low", "high"]);
	});

	test("takes the efforts and limits of Devin's Gemini models from CPA", () => {
		const limits = new Map([["devin/gemini-4-argon", { input: 1048576, output: 65536 }]]);
		const mapped = toOmpModel(
			{ slug: "devin/gemini-4-argon", supported_reasoning_levels: ["low", "high"], context_window: 272000 },
			{ ...context, limits },
		);
		expect(mapped).toMatchObject({ reasoning: true, contextWindow: 1048576, maxTokens: 65536 });
		expect(mapped?.thinking?.mode).toBe("effort");
		expect(mapped?.thinking?.efforts.map(String)).toEqual(["low", "high"]);
	});

	test("shows an alias under its own name instead of its upstream id", () => {
		expect(toOmpModel({ slug: "team/my-opus", display_name: "claude-opus-5-6" }, context)?.name).toBe("team/my-opus");
		expect(toOmpModel({ slug: "claude-opus-5-6", display_name: "Claude Opus 5.6" }, context)?.name).toBe(
			"Claude Opus 5.6",
		);
	});

	test("takes the efforts of Claude and Gemini from omp's catalog, in the notation of the model", () => {
		// The levels CPA lists, as of 8.1.43. It lists none for models with a token budget.
		const levels = ["low", "medium", "high", "xhigh", "max"];
		const opus = toOmpModel({ slug: "claude-opus-5-6", supported_reasoning_levels: levels }, context);
		expect(opus?.thinking?.mode).toBe("anthropic-adaptive");
		expect(opus?.thinking?.efforts.map(String)).toEqual(levels);

		const older = toOmpModel({ slug: "claude-opus-4-5-20251101", supported_reasoning_levels: [] }, context);
		expect(older?.reasoning).toBe(true);
		expect(older?.thinking?.mode).toBe("anthropic-budget-effort");

		const flash = toOmpModel({ slug: "gemini-3.5-flash", supported_reasoning_levels: ["low", "high"] }, context);
		expect(flash?.thinking?.mode).toBe("google-level");
	});

	test("takes the efforts of a Claude model that omp doesn't know yet from CPA", () => {
		const mapped = toOmpModel(
			{ slug: "claude-opus-99", supported_reasoning_levels: ["low", "high", "max", "ultra"] },
			context,
		);
		expect(mapped?.reasoning).toBe(true);
		expect(mapped?.thinking?.mode).toBe("anthropic-adaptive");
		expect(mapped?.thinking?.efforts.map(String)).toEqual(["low", "high", "max"]);
	});

	test("prefers CPA's real limits over those of the GPT template, except for GPT itself", () => {
		const template = { context_window: 272000, max_context_window: 872000 };
		const limits = new Map([
			["gemini-3.5-flash", { input: 1048576, output: 65536 }],
			["gpt-6.1-sol", { input: 272000, output: 128000 }],
		]);
		const flash = toOmpModel({ slug: "gemini-3.5-flash", ...template }, { ...context, limits });
		expect(flash).toMatchObject({ contextWindow: 1048576, maxTokens: 65536 });
		expect(flash?.maxContextWindow).toBeUndefined();

		const gpt = toOmpModel(
			{ slug: "gpt-6.1-sol", context_window: 500000, max_context_window: 872000 },
			{ ...context, limits },
		);
		expect(gpt).toMatchObject({ contextWindow: 500000, maxContextWindow: 872000, maxTokens: 128000 });

		// Copilot allows less than a ChatGPT login.
		const copilot = toOmpModel(
			{ slug: "copilot/gpt-6.2-sol", context_window: 500000, max_context_window: 872000 },
			{ ...context, limits: new Map([["copilot/gpt-6.2-sol", { input: 272000, output: 128000 }]]) },
		);
		expect(copilot).toMatchObject({ contextWindow: 272000, maxTokens: 128000 });
		expect(copilot?.maxContextWindow).toBeUndefined();
	});

	test("takes the limits from omp's catalog if CPA has none for the model", () => {
		const alias = { slug: "my-opus", display_name: "claude-opus-5-6", context_window: 272000 };
		expect(toOmpModel(alias, { ...context, limits: new Map() })).toMatchObject({
			contextWindow: 1000000,
			maxTokens: 128000,
		});
	});

	test("takes the price from omp's catalog without models.dev, and none for an unknown model", () => {
		expect(toOmpModel({ slug: "claude-opus-5-6" }, context)?.cost).toMatchObject({ input: 4, output: 20 });
		expect(toOmpModel({ slug: "a" }, context)?.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	});
});

describe("completeCost", () => {
	const rates = { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 0 };
	const longContext = { inputThreshold: 272000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 0 };
	const reference = { cost: { ...rates, longContext } } as Parameters<typeof completeCost>[1];

	test("adds the rates for long prompts only if both sources agree on the usual ones", () => {
		expect(completeCost(rates, reference)).toEqual({ ...rates, longContext });
		expect(completeCost({ ...rates, input: 3 }, reference)).toEqual({ ...rates, input: 3 });
		expect(completeCost(rates, undefined)).toEqual(rates);
	});
});

describe("loadMappedModels", () => {
	/** A CPA that answers all lists, or refuses those with the limits and the owners. */
	function serve(detailsStatus: number) {
		return Bun.serve({
			port: 0,
			fetch(request) {
				if (request.headers.get("authorization") !== "Bearer key") return new Response("", { status: 401 });
				const url = new URL(request.url);
				if (url.pathname === "/v1beta/models") {
					const models = [{ name: "models/gemini-3.5-flash", inputTokenLimit: 900000, outputTokenLimit: 60000 }];
					return Response.json({ models }, { status: detailsStatus });
				}
				if (!url.searchParams.has("client_version")) {
					const data = [{ id: "claude-opus-5-6", owned_by: "my-service" }, { id: "gemini-3.5-flash" }];
					return Response.json({ data }, { status: detailsStatus });
				}
				const models = [{ slug: "gemini-3.5-flash", context_window: 272000 }, { slug: "claude-opus-5-6" }];
				return Response.json({ models });
			},
		});
	}

	test("combines CPA's three model lists", async () => {
		using server = serve(200);
		const { models } = await loadMappedModels(server.url.origin, "key");
		expect(models[0]).toMatchObject({ contextWindow: 900000, maxTokens: 60000 });
		expect(models[1]).toMatchObject({ api: "openai-completions", baseUrl: `${server.url.origin}/v1` });
	});

	test("still lists the models if CPA refuses the lists with the limits and the owners", async () => {
		using server = serve(404);
		const { models } = await loadMappedModels(server.url.origin, "key");
		expect(models[0]).toMatchObject({ contextWindow: 1048576, maxTokens: 65536 });
		expect(models[1]).toMatchObject({ api: "anthropic-messages" });
	});
});

describe("codexModelId", () => {
	test("prefers slug over id and trims", () => {
		expect(codexModelId({ slug: " s ", id: "i" })).toBe("s");
		expect(codexModelId({ id: "i" })).toBe("i");
		expect(codexModelId({})).toBe("");
	});
});

describe("supportsFastServiceTier", () => {
	test("is true only for a non-empty service_tiers array", () => {
		expect(supportsFastServiceTier({ service_tiers: [{ id: "priority" }] })).toBe(true);
		expect(supportsFastServiceTier({ service_tiers: [] })).toBe(false);
		expect(supportsFastServiceTier({ additional_speed_tiers: ["fast"] })).toBe(false);
	});
});

describe("refresh metadata", () => {
	test("round-trips the baseUrl and rejects junk", () => {
		expect(decodeRefreshMeta(encodeRefreshMeta("http://127.0.0.1:8317"))).toEqual({
			baseUrl: "http://127.0.0.1:8317",
		});
		expect(decodeRefreshMeta("not json")).toBeNull();
		expect(decodeRefreshMeta(JSON.stringify({ baseUrl: "  " }))).toBeNull();
		expect(decodeRefreshMeta(undefined)).toBeNull();
	});
});

describe("config file", () => {
	test("merges partial writes instead of dropping unspecified keys", () => {
		saveConfigFile(dir, { baseUrl: "http://127.0.0.1:8317", apiKey: "k" });
		saveConfigFile(dir, { fast: true });
		const written: unknown = JSON.parse(readFileSync(join(dir, CONFIG_FILE_NAME), "utf8"));
		expect(written).toEqual({ baseUrl: "http://127.0.0.1:8317", apiKey: "k", fast: true });
	});

	test("resolves fast and pause preferences from the config file", () => {
		expect(resolveFastDefault(dir)).toBe(false);
		expect(resolvePauseDefault(dir)).toBe(false);
		saveConfigFile(dir, { fast: true, pause: true });
		expect(resolveFastDefault(dir)).toBe(true);
		expect(resolvePauseDefault(dir)).toBe(true);
	});

	test("rejects a non-boolean preference rather than silently defaulting", () => {
		saveConfigFile(dir, { fast: "yes" as unknown as boolean });
		expect(() => resolveFastDefault(dir)).toThrow('field "fast" must be a boolean');
	});

	test("lets CLIPROXYAPI_FAST override the file", () => {
		saveConfigFile(dir, { fast: true });
		process.env.CLIPROXYAPI_FAST = "off";
		expect(resolveFastDefault(dir)).toBe(false);
		process.env.CLIPROXYAPI_FAST = "maybe";
		expect(() => resolveFastDefault(dir)).toThrow("CLIPROXYAPI_FAST must be one of");
	});

	test("resolves provider identity from the file, else the defaults", () => {
		expect(resolveIdentity(dir)).toEqual({ providerId: "cliproxyapi", providerName: "CLIProxyAPI" });
		saveConfigFile(dir, { providerId: "cpa", providerName: "CPA" });
		expect(resolveIdentity(dir)).toEqual({ providerId: "cpa", providerName: "CPA" });
	});
});

describe("models cache", () => {
	const loaded = {
		models: [],
		fastModelIds: ["gpt-5.5"],
		inferenceBaseUrl: "https://cpa.example.com/backend-api/",
		modelsUrl: "https://cpa.example.com/v1/models?client_version=omp",
		fastMode: false,
	};

	test("round-trips a matching catalog", () => {
		saveModelsCache(dir, loaded, 1234);
		expect(loadModelsCache(dir, "https://cpa.example.com/v1")).toEqual({
			...loaded,
			version: MODELS_CACHE_VERSION,
			fetchedAt: 1234,
		});
	});

	test("invalidates when the baseUrl changes", () => {
		saveModelsCache(dir, loaded);
		expect(loadModelsCache(dir, "https://other.example.com/v1")).toBeNull();
	});

	test("ignores a cache of an older version, whose models lack their protocol", () => {
		writeFileSync(join(dir, MODELS_CACHE_FILE_NAME), JSON.stringify({ ...loaded, fetchedAt: 1234 }));
		expect(loadModelsCache(dir, "https://cpa.example.com/v1")).toBeNull();
	});

	test("returns null for a malformed cache file instead of throwing", () => {
		writeFileSync(join(dir, MODELS_CACHE_FILE_NAME), "{not json");
		expect(loadModelsCache(dir, "https://cpa.example.com/v1")).toBeNull();
	});
});

describe("parseBooleanSetting", () => {
	test("accepts the documented spellings and rejects anything else", () => {
		for (const value of ["1", "true", "yes", "on", " TRUE "]) expect(parseBooleanSetting(value)).toBe(true);
		for (const value of ["0", "false", "no", "off"]) expect(parseBooleanSetting(value)).toBe(false);
		expect(parseBooleanSetting("maybe")).toBeUndefined();
	});
});
