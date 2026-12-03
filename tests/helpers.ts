import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Model } from "@earendil-works/pi-ai";
import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, type Component } from "@earendil-works/pi-tui";

export function temporary(t: TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-openai-setting-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

export function model(provider = "openai", id = "test", contextWindow = 272_000): Model<string> {
	return {
		provider, id, contextWindow, name: id, api: "openai-completions",
		baseUrl: "http://127.0.0.1:1", reasoning: true, input: ["text"],
		maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

export const theme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

export function makeUI() {
	const notifications: { message: string; type: string }[] = [];
	const inputs: string[][] = [];
	const screens: string[] = [];
	const ui = {
		theme,
		notify(message: string, type: string) { notifications.push({ message, type }); },
		async custom(factory: (tui: unknown, theme: Theme, keys: KeybindingsManager, done: (value: unknown) => void) => Component) {
			let result: unknown;
			let finished = false;
			const component = factory({ requestRender() {} }, theme, new KeybindingsManager(TUI_KEYBINDINGS), (value) => {
				result = value;
				finished = true;
			});
			screens.push(component.render(100).join("\n"));
			for (const input of inputs.shift() ?? ["\x1b"]) {
				component.handleInput?.(input);
				screens.push(component.render(100).join("\n"));
			}
			if (!finished) throw new Error("测试选择器未完成");
			return result;
		},
	} as unknown as ExtensionUIContext;
	return { ui, notifications, inputs, screens };
}
