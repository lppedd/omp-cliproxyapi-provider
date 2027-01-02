/**
 * Which wire protocol a CLIProxyAPI model is best served over, and what omp's
 * own catalog knows about it.
 *
 * CPA translates between protocols, so every model is reachable over OpenAI's
 * Responses protocol. For Claude and Gemini that translation is lossy: of two
 * Claude thinking blocks in a row, only the second one survives into the next
 * request. CPA serves both vendors' native protocols too, which need no
 * translation. The Claude models of GitHub Copilot and the Gemini models of Devin
 * are exceptions, see `RESPONSES_API`.
 *
 * All other models stay on the Responses protocol. CPA passes it on to Grok, Muse
 * and Kimi, and translates it to Chat Completions for services that are added as
 * OpenAI-compatible, with all thinking. Over Chat Completions, Grok and Muse would
 * lose theirs, because it has no field for encrypted thinking.
 */

import type { Api, ThinkingConfig } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { getBundledModelReferenceIndex, resolveModelReference } from "@oh-my-pi/pi-catalog/identity";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import type { Model, ModelCost } from "@oh-my-pi/pi-catalog/types";

/** For GPT: the Responses protocol as the Codex app uses it. */
export const CODEX_API = "openai-codex-responses" as const;

/**
 * For every vendor without an entry below: the usual Responses protocol.
 *
 * CPA handles both in the same way, but omp fills them in differently. In a codex
 * request, the system prompt has the role `developer`, which CPA passes on to
 * OpenAI-compatible services, although some of them refuse it, such as Z.AI's.
 * Such a request also has data that is only meant for Codex. And for Grok, the
 * key of the prompt cache changes whenever omp restarts.
 *
 * GitHub Copilot's GPT and Claude models use it too, because CPA would pass on to
 * Copilot what omp only adds for Codex or Claude Code, such as Claude Code's identity
 * in the system prompt. For Copilot, CPA's translation keeps Claude's thinking, if it
 * gets ids with the reasoning items, see `numberReasoning`. For Devin and
 * Antigravity it loses all of Claude's thinking, so their Claude models stay on
 * Anthropic's protocol.
 *
 * Devin's Gemini models use it because the text of their thinking gets lost over
 * Gemini's protocol. Only its signatures would reach the next request.
 */
export const RESPONSES_API = "openai-responses" as const;

interface NativeProtocol {
	/** Matches an upstream model id, without a CPA credential prefix. */
	pattern: RegExp;
	api: Api;
	/** Path below the CPA root that omp's client for this protocol starts from. */
	path: string;
	/** The provider that lists these models in omp's catalog. */
	catalogProvider: string;
}

const NATIVE_PROTOCOLS: readonly NativeProtocol[] = [
	{ pattern: /^claude-/i, api: "anthropic-messages", path: "", catalogProvider: "anthropic" },
	{ pattern: /^gemini-/i, api: "google-generative-ai", path: "/v1beta", catalogProvider: "google" },
];

/** The open gpt-oss models aren't served by Codex, but by other vendors. */
const GPT_PATTERN = /^(?:gpt-(?!oss)|chatgpt-|codex-|o\d)/i;

/** Whether the reseller serves the model. CPA lists those of GitHub Copilot as `copilot/gpt-6.2-sol`. */
function isServedBy(reseller: "copilot" | "devin", id: string): boolean {
	return id.split("/").slice(0, -1).includes(reseller);
}

export interface ModelRoute {
	api: Api;
	baseUrl: string;
	/** Whether the model uses the protocol of its vendor, Claude's or Gemini's. */
	isNative: boolean;
	/**
	 * Whether CPA's codex catalog describes this model itself, instead of filling in a
	 * template. For GitHub Copilot's GPT models, it has the limits of a ChatGPT login.
	 */
	isGpt: boolean;
	/**
	 * Whether a request on `RESPONSES_API` needs an output limit. Copilot gets Claude's
	 * requests in Anthropic's protocol, which requires one. If omp sends none, CPA adds
	 * its own, which is often much lower than what Copilot allows: 48,000 instead of
	 * 128,000 tokens for Claude Opus 5.6.
	 */
	needsOutputLimit: boolean;
	/** The entry of omp's catalog for the same model at its vendor. */
	vendorModel?: Model<Api>;
	/** `vendorModel`, or else the best match among all providers of omp's catalog. */
	reference?: Model<Api>;
	/** The id by which omp's catalog rules recognize the model. */
	upstreamId: string;
}

/**
 * CPA keeps the upstream id of an aliased model only as its display name:
 * `team/my-opus` is displayed as `claude-opus-5-6`.
 */
function upstreamIdCandidates(id: string, displayName: string | undefined): string[] {
	const bareId = id.slice(id.lastIndexOf("/") + 1);
	return isModelId(displayName) && displayName !== bareId ? [bareId, displayName] : [bareId];
}

/** Whether a display name is really an id, such as `claude-opus-5-6`, and not `Claude Opus 5.6`. */
export function isModelId(displayName: string | undefined): displayName is string {
	return displayName !== undefined && /^[a-z0-9]+(?:[-._:][a-z0-9]+)+$/.test(displayName);
}

/** Whether the model is a Claude model of GitHub Copilot. */
export function isCopilotClaude(id: string): boolean {
	return isServedBy("copilot", id) && /\/claude-[^/]*$/i.test(id);
}

export function routeModel(id: string, displayName: string | undefined, inferenceBaseUrl: string): ModelRoute {
	const candidates = upstreamIdCandidates(id, displayName);
	const root = inferenceBaseUrl.replace(/\/backend-api\/$/, "");

	for (const protocol of NATIVE_PROTOCOLS) {
		const upstreamId = candidates.find((candidate) => protocol.pattern.test(candidate));
		if (!upstreamId) continue;
		const vendorModel = findVendorModel([protocol.catalogProvider], upstreamId);
		const isCopilotClaude = protocol.api === "anthropic-messages" && isServedBy("copilot", id);
		const isDevinGemini = protocol.api === "google-generative-ai" && isServedBy("devin", id);
		const isTranslated = isCopilotClaude || isDevinGemini;
		return {
			...(isTranslated
				? { api: RESPONSES_API, baseUrl: `${root}/v1` }
				: { api: protocol.api, baseUrl: `${root}${protocol.path}` }),
			isNative: !isTranslated,
			isGpt: false,
			needsOutputLimit: isCopilotClaude,
			vendorModel,
			reference: vendorModel ?? resolveModelReference(upstreamId, getBundledModelReferenceIndex()),
			upstreamId,
		};
	}

	const gptId = candidates.find((candidate) => GPT_PATTERN.test(candidate));
	const upstreamId = gptId ?? candidates[candidates.length - 1]!;
	const vendorModel = gptId ? findVendorModel(["openai-codex", "openai"], gptId) : undefined;
	const isGpt = gptId !== undefined && !isServedBy("copilot", id);
	return {
		...(isGpt ? { api: CODEX_API, baseUrl: inferenceBaseUrl } : { api: RESPONSES_API, baseUrl: `${root}/v1` }),
		isNative: false,
		isGpt,
		needsOutputLimit: false,
		vendorModel,
		reference: vendorModel ?? resolveModelReference(upstreamId, getBundledModelReferenceIndex()),
		upstreamId,
	};
}

function findVendorModel(providers: readonly string[], id: string): Model<Api> | undefined {
	for (const provider of providers) {
		const model: Model<Api> | undefined = getBundledModel(provider, id.toLowerCase());
		if (model) return model;
	}
	return undefined;
}

/**
 * The thinking controls of a model on its native protocol.
 *
 * How an effort is written differs between generations of Claude and Gemini:
 * as a level, as a token budget, or both. CPA's list only has the names of the
 * levels, and none for models with budgets, so omp's catalog decides. For a
 * model that is newer than the catalog, omp's rules still know the notation of
 * its family, and CPA's list has the efforts.
 */
export function nativeThinking(route: ModelRoute, cpaEfforts: ThinkingConfig["efforts"]): ThinkingConfig | undefined {
	if (route.vendorModel) return route.vendorModel.thinking;

	const thinking = buildModel({
		id: route.upstreamId,
		name: route.upstreamId,
		api: route.api,
		provider: "cliproxyapi",
		baseUrl: route.baseUrl,
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: null,
		maxTokens: null,
	}).thinking;
	if (!thinking || cpaEfforts.length === 0) return thinking;

	const { defaultLevel, ...rest } = thinking;
	return {
		...rest,
		efforts: cpaEfforts,
		...(defaultLevel && cpaEfforts.includes(defaultLevel) ? { defaultLevel } : {}),
	};
}

/** Rates that omp accepts on a provider model, with the higher ones for long prompts. */
export type ProviderCost = Pick<ModelCost, "input" | "output" | "cacheRead" | "cacheWrite" | "longContext">;

/**
 * Completes the price from models.dev with omp's catalog, which also knows the
 * higher rates for long prompts. They are only added if both agree on the usual
 * rates, because otherwise one of the two is out of date.
 */
export function completeCost(
	cost: ProviderCost | undefined,
	reference: Model<Api> | undefined,
): ProviderCost | undefined {
	const known = reference?.cost;
	if (!known) return cost;
	if (cost && (cost.input !== known.input || cost.output !== known.output)) return cost;
	const { input, output, cacheRead, cacheWrite } = cost ?? known;
	return { input, output, cacheRead, cacheWrite, ...(known.longContext ? { longContext: known.longContext } : {}) };
}
