import assert from "node:assert/strict";
import test from "node:test";
import { ContextWindowOverride, validateContextWindow } from "../src/context-window.ts";
import { applyServiceTier } from "../src/service-tier.ts";
import { model } from "./helpers.ts";

test("上下文覆盖作用于活动对象，恢复时不修改 maxTokens", () => {
	const active = model(), override = new ContextWindowOverride();
	const max = active.maxTokens;
	assert.equal(override.apply(active, active, 1000000), 272000);
	assert.equal(active.contextWindow, 1000000);
	assert.equal(override.original(active), 272000);
	assert.equal(active.maxTokens, max);
	override.apply(active, active, null);
	assert.equal(active.contextWindow, 272000);
});

test("切换模型撤销旧覆盖，provider 同名模型互不污染", () => {
	const first = model(), second = model("anthropic"), override = new ContextWindowOverride();
	override.apply(first, first, 512000);
	override.apply(second, second, 1000000);
	assert.equal(first.contextWindow, 272000);
	assert.equal(second.contextWindow, 1000000);
	override.restore();
	assert.equal(second.contextWindow, 272000);
});

test("注册表刷新为新对象时 Model default 跟随新配置", () => {
	const old = model(), refreshed = model("openai", "test", 400000), override = new ContextWindowOverride();
	override.apply(old, old, 512000);
	assert.equal(override.apply(old, refreshed, 1000000), 400000);
	override.apply(old, refreshed, null);
	assert.equal(old.contextWindow, 400000);
	assert.equal(refreshed.contextWindow, 400000);
});

test("其他扩展改写字段时不恢复为过时值", () => {
	const active = model(), override = new ContextWindowOverride();
	override.apply(active, active, 1000000);
	active.contextWindow = 600000;
	override.restore();
	assert.equal(active.contextWindow, 600000);
});

test("上下文不能小于压缩预留，但 auto 始终允许", () => {
	for (const value of [1, 16384, NaN, Infinity]) assert.throws(() => validateContextWindow(value, 16384));
	validateContextWindow(16385, 16384);
	validateContextWindow(null, 16384);
});

test("仅向 OpenAI 支持的 API 注入原始档位，保留其他请求字段", () => {
	for (const api of ["openai-responses", "openai-completions"]) {
		const active = { ...model(), api };
		for (const tier of ["default", "fast", "ultrafast"] as const) {
			const payload = { model: active.id, service_tier: "priority", max_tokens: 1234, input: [] };
			assert.deepEqual(applyServiceTier(payload, active, tier), { ...payload, service_tier: tier });
			assert.equal(payload.service_tier, "priority");
		}
	}
});

test("其他 provider、虚拟模型、未知 API 和不匹配 payload 不改写", () => {
	for (const active of [model("openai-codex"), model("anthropic"), model("google"), { ...model(), api: "pi-virtual" }, { ...model(), api: "custom" }]) {
		assert.equal(applyServiceTier({ model: active.id }, active, "fast"), undefined);
	}
	for (const payload of [null, [], "text", { model: "other" }, {}]) assert.equal(applyServiceTier(payload, model(), "fast"), undefined);
	assert.equal(applyServiceTier({ model: "test" }, model(), undefined), undefined);
});
