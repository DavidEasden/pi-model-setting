import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ENTRY_TYPE, SettingsStore, decodeSettings, effectiveSettings, emptySettings, parseContextWindow, restoreSettings, updateSettings } from "../src/settings.ts";
import { temporary } from "./helpers.ts";

test("上下文解析使用十进制单位且保留精确整数", () => {
	for (const [text, expected] of [["512k", 512000], ["1m", 1000000], [" 1.5M ", 1500000], ["200000", 200000], ["0.001k", 1], ["AUTO", null]] as const) {
		assert.equal(parseContextWindow(text), expected);
	}
	for (const value of ["", "0", "-1", "1e6", "NaN", "Infinity", "1.5", "1.0001k", "1k extra", "9".repeat(25), "512kb"]) {
		assert.throws(() => parseContextWindow(value));
	}
});

test("设置校验拒绝无效版本、档位和上下文", () => {
	for (const value of [null, [], { version: 2, models: {} }, { version: 1, models: [] },
		{ version: 1, models: { a: { service_tier: "priority" } } },
		{ version: 1, models: { a: { contextWindow: 0 } } },
		{ version: 1, models: { a: { contextWindow: 1.5 } } }]) assert.throws(() => decodeSettings(value));
	assert.deepEqual(decodeSettings({ version: 1, models: { a: { contextWindow: null } } }).models.a, { contextWindow: null });
});

test("按模型和字段合并；auto 显式遮盖保存的数字", () => {
	const defaults = updateSettings(emptySettings(), "openai/test", { service_tier: "fast", contextWindow: 512000 });
	const session = updateSettings(emptySettings(), "openai/test", { contextWindow: null });
	assert.deepEqual(effectiveSettings(defaults, session, "openai/test"), { service_tier: "fast", contextWindow: null });
	assert.deepEqual(effectiveSettings(defaults, session, "other/test"), {});
	assert.deepEqual(effectiveSettings(emptySettings(), emptySettings(), "__proto__"), {});
});

test("仅从所传分支恢复最后一个有效插件快照", () => {
	const valid = updateSettings(emptySettings(), "a/b", { contextWindow: 1000000 });
	assert.deepEqual(restoreSettings([
		{ type: "custom", customType: ENTRY_TYPE, data: valid },
		{ type: "custom", customType: ENTRY_TYPE, data: { version: 2 } },
		{ type: "custom", customType: "other", data: emptySettings() },
	]), valid);
	assert.deepEqual(restoreSettings([]), emptySettings());
});

test("原子保存重读合并其他实例的字段，auto 保留 null", (t) => {
	const path = join(temporary(t), "settings.json");
	const first = new SettingsStore(path), second = new SettingsStore(path);
	assert.deepEqual(first.read(), emptySettings());
	first.save("openai/test", { service_tier: "fast" });
	second.save("other/test", { contextWindow: 512000 });
	first.save("openai/test", { contextWindow: null });
	assert.deepEqual(second.read().models, {
		"openai/test": { service_tier: "fast", contextWindow: null },
		"other/test": { contextWindow: 512000 },
	});
	assert.deepEqual(readdirSync(join(path, "..")), ["settings.json"]);
});

test("损坏配置、未知版本和锁竞争都不会覆盖已有文件", (t) => {
	const path = join(temporary(t), "settings.json");
	const store = new SettingsStore(path);
	for (const content of ["{bad", '{"version":2,"models":{}}']) {
		writeFileSync(path, content);
		assert.throws(() => store.save("openai/test", { service_tier: "fast" }));
		assert.equal(readFileSync(path, "utf8"), content);
		assert.equal(existsSync(path + ".lock"), false);
	}
	writeFileSync(path + ".lock", "");
	assert.throws(() => store.save("openai/test", { service_tier: "fast" }), /another process/);
});
