/**
 * Keeps all thinking of GitHub Copilot's Claude models in omp's own chats.
 *
 * CPA translates each thinking block of Claude to a reasoning item, with the id of the
 * reply and the number of the block in the item's id, as in `rs_<reply>_<number>`. omp
 * sends these items back without their ids. CPA then can't tell that several blocks in
 * a row come from the same reply, and only passes on the last one.
 *
 * omp's gateway runs no such handlers. Chats that VS Code has through the gateway don't
 * need them, because their items still have the ids.
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { isCopilotClaude } from "./protocol.ts";

function isReasoning(item: unknown): item is { type: "reasoning"; id?: string } {
	return typeof item === "object" && item !== null && "type" in item && item.type === "reasoning";
}

/**
 * Gives reasoning items that follow each other ids in CPA's form, with the same reply
 * and rising numbers.
 *
 * These aren't the original ids, which omp only has in its saved replies. CPA only
 * compares them with each other. It doesn't pass them on to Copilot, unless it has to use
 * the Responses protocol there too, which it normally doesn't for Claude.
 *
 * Items in a row are from the same reply: omp leaves out replies that only have thinking,
 * so an answer, a tool call or a message of the user is between the thinking of two
 * replies.
 */
export function numberReasoning(input: readonly unknown[]): unknown[] {
	let start = 0;
	return input.map((item, index) => {
		if (!isReasoning(item)) return item;
		if (!isReasoning(input[index - 1])) start = index;
		return { ...item, id: `rs_${start}_${index - start}` };
	});
}

export function registerReasoningIds(pi: ExtensionAPI, providerId: string): void {
	pi.on("before_provider_request", (event, ctx) => {
		const { model } = ctx;
		if (!model || model.provider !== providerId || !isCopilotClaude(model.id)) return;
		const payload = event.payload as { input?: unknown } | undefined;
		if (!Array.isArray(payload?.input)) return;
		return { ...payload, input: numberReasoning(payload.input) };
	});
}
