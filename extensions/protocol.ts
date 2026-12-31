/**
 * Which wire protocol a CLIProxyAPI model is best served over, and what omp's
 * own catalog knows about it.
 *
 * CPA translates between protocols, so every model is reachable over the codex
 * Responses one. For Claude and Gemini that translation is lossy: of two Claude
 * thinking blocks in a row, only the second one survives into the next request.
 * CPA serves both vendors' native protocols too, which need no translation.
 */

import type { Api, ThinkingConfig } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { getBundledModelReferenceIndex, resolveModelReference } from "@oh-my-pi/pi-catalog/identity";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import type { Model, ModelCost } from "@oh-my-pi/pi-catalog/types";

/** CPA's default protocol, for GPT and every vendor without an entry below. */
export const CODEX_API = "openai-codex-responses" as const;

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

const GPT_PATTERN = /^(?:gpt-|chatgpt-|codex-|o\d)/i;

export interface ModelRoute {
	api: Api;
	baseUrl: string;
	/** Whether CPA's codex catalog describes this model itself, instead of filling in a template. */
	isGpt: boolean;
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

export function routeModel(id: string, displayName: string | undefined, inferenceBaseUrl: string): ModelRoute {
	const candidates = upstreamIdCandidates(id, displayName);
	const root = inferenceBaseUrl.replace(/\/backend-api\/$/, "");

	for (const protocol of NATIVE_PROTOCOLS) {
		const upstreamId = candidates.find((candidate) => protocol.pattern.test(candidate));
		if (!upstreamId) continue;
		const vendorModel = findVendorModel([protocol.catalogProvider], upstreamId);
		return {
			api: protocol.api,
			baseUrl: `${root}${protocol.path}`,
			isGpt: false,
			vendorModel,
			reference: vendorModel ?? resolveModelReference(upstreamId, getBundledModelReferenceIndex()),
			upstreamId,
		};
	}

	const gptId = candidates.find((candidate) => GPT_PATTERN.test(candidate));
	const upstreamId = gptId ?? candidates[candidates.length - 1]!;
	const vendorModel = gptId ? findVendorModel(["openai-codex", "openai"], gptId) : undefined;
	return {
		api: CODEX_API,
		baseUrl: inferenceBaseUrl,
		isGpt: gptId !== undefined,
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
export function completeCost(cost: ProviderCost | undefined, reference: Model<Api> | undefined): ProviderCost | undefined {
	const known = reference?.cost;
	if (!known) return cost;
	if (cost && (cost.input !== known.input || cost.output !== known.output)) return cost;
	const { input, output, cacheRead, cacheWrite } = cost ?? known;
	return { input, output, cacheRead, cacheWrite, ...(known.longContext ? { longContext: known.longContext } : {}) };
}
