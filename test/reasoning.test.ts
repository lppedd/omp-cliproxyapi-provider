import { describe, expect, test } from "bun:test";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { registerReasoningIds } from "../extensions/reasoning.ts";

describe("registerReasoningIds", () => {
	const reasoning = { type: "reasoning", encrypted_content: "signature" };
	const text = { type: "message", role: "assistant", content: [] };

	/** What the handler makes of a request, or `undefined` if it leaves it alone. */
	function send(payload: unknown, id = "copilot/claude-opus-5.6", provider = "cliproxyapi"): unknown {
		let handler: ((event: unknown, ctx: unknown) => unknown) | undefined;
		const pi = { on: (_event: string, added: typeof handler) => (handler = added) };
		registerReasoningIds(pi as unknown as ExtensionAPI, "cliproxyapi");
		return handler!({ payload }, { model: { id, provider } });
	}

	test("numbers the reasoning items of each reply", () => {
		expect(send({ stream: true, input: [text, reasoning, reasoning, text, reasoning, text] })).toEqual({
			stream: true,
			input: [
				text,
				{ ...reasoning, id: "rs_1_0" },
				{ ...reasoning, id: "rs_1_1" },
				text,
				{ ...reasoning, id: "rs_4_0" },
				text,
			],
		});
	});

	test("leaves the requests of other models alone", () => {
		const payload = { input: [reasoning, reasoning, text] };
		expect(send(payload, "copilot/gpt-6.2-sol")).toBeUndefined();
		expect(send(payload, "claude-opus-5-6")).toBeUndefined();
		expect(send(payload, "copilot/claude-opus-5.6", "other")).toBeUndefined();
		expect(send({ messages: [] })).toBeUndefined();
	});
});
