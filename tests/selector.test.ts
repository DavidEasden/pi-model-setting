import assert from "node:assert/strict";
import test from "node:test";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { contextChoices, SettingsSelector, tierChoices, type Selection } from "../src/selector.ts";
import { validateContextWindow } from "../src/context-window.ts";
import { theme } from "./helpers.ts";

function picker(kind: "tier" | "context" = "tier", bindings = {}) {
	const results: (Selection | undefined)[] = [];
	const component = new SettingsSelector(kind === "tier" ? {
		title: "Service Tier", model: "openai/test", items: tierChoices("default", "fast"), current: "default",
	} : {
		title: "Context Window", model: "anthropic/test", items: contextChoices(null, 200000),
		current: "auto", validateCustom: (value) => validateContextWindow(value, 16384),
	}, theme, new KeybindingsManager(TUI_KEYBINDINGS, bindings), (value) => results.push(value), () => {});
	return { component, results };
}

test("固定列表严格为三个档位和四个上下文选项", () => {
	assert.deepEqual(tierChoices("default").map((item) => item.value), ["default", "fast", "ultrafast"]);
	assert.deepEqual(contextChoices(700000, 400000).map((item) => item.value), ["auto", "512k", "1m", "custom"]);
	assert.match(contextChoices(null, 400000)[0].description!, /400,000 tokens/);
	assert.match(contextChoices(700000, 400000)[3].description!, /700,000 tokens/);
});

test("Enter 应用，Ctrl+S 保存，Esc 不应用", () => {
	const first = picker();
	first.component.handleInput("\x1b[B");
	first.component.handleInput("\r");
	assert.deepEqual(first.results, [{ value: "fast", save: false }]);
	const second = picker();
	second.component.handleInput("\x1b[A");
	second.component.handleInput("\x13");
	assert.deepEqual(second.results, [{ value: "ultrafast", save: true }]);
	const third = picker();
	third.component.handleInput("\x1b");
	assert.deepEqual(third.results, [undefined]);
});

test("过滤无结果时不能提交，搜索支持显示标签", () => {
	const { component, results } = picker("context");
	component.handleInput("Model");
	assert.match(component.render(100).join("\n"), /Model default/);
	component.handleInput("z");
	component.handleInput("\r");
	assert.deepEqual(results, []);
	assert.match(component.render(100).join("\n"), /No matching options/);
});

test("自定义输入非法时保持界面，修改后可保存", () => {
	const { component, results } = picker("context");
	component.handleInput("custom");
	component.handleInput("\x13");
	component.handleInput("0");
	component.handleInput("\r");
	assert.deepEqual(results, []);
	assert.match(component.render(100).join("\n"), /positive/);
	component.handleInput("\x7f");
	component.handleInput("750k");
	component.handleInput("\r");
	assert.deepEqual(results, [{ value: 750000, save: true }]);
});

test("尊重注入的导航键位，输入焦点与窄屏宽度正确", () => {
	const { component, results } = picker("tier", { "tui.select.down": "ctrl+n" });
	component.focused = true;
	assert.equal(component.focused, true);
	for (const width of [1, 8, 30, 80, 120]) {
		for (const line of component.render(width)) assert.ok(visibleWidth(line) <= width);
	}
	component.invalidate();
	component.handleInput("\x0e");
	component.handleInput("\r");
	assert.deepEqual(results, [{ value: "fast", save: false }]);
});
