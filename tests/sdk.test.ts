import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { createSettingsExtension } from "../src/extension.ts";
import { ENTRY_TYPE, SettingsStore } from "../src/settings.ts";
import { makeUI, temporary } from "./helpers.ts";

async function setup(t: TestContext, options: { settingsPath?: string; settings?: Parameters<typeof SettingsManager.inMemory>[0]; usageTokens?: number } = {}) {
	const dir = temporary(t);
	const requests: { url: string; body: Record<string, unknown> }[] = [];
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const parsed = JSON.parse(body) as Record<string, unknown>;
		requests.push({ url: req.url!, body: parsed });
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const data = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
		if (req.url?.endsWith("/responses")) {
			res.end([
				{ type: "response.output_item.added", item: { type: "message", id: "msg_1", role: "assistant", content: [] } },
				{ type: "response.content_part.added", part: { type: "output_text", text: "" } },
				{ type: "response.output_text.delta", delta: "OK" },
				{ type: "response.output_item.done", item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "OK" }] } },
				{ type: "response.completed", response: { status: "completed", usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_tokens_details: { cached_tokens: 0 } } } },
			].map(data).join(""));
		} else {
			res.end(data({ id: "chat_1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] }) +
				data({ id: "chat_1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: options.usageTokens ?? 10, completion_tokens: 2, total_tokens: (options.usageTokens ?? 10) + 2 } }) + "data: [DONE]\n\n");
		}
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
	const address = server.address() as { port: number };
	const baseUrl = `http://127.0.0.1:${address.port}/v1`;
	const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
	const definition = (id: string, api = "openai-completions", contextWindow = 272000) => ({
		id, name: id, api, contextWindow, maxTokens: 4096, reasoning: true, input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	});
	const register = (contextWindow = 272000) => {
		runtime.registerProvider("openai", {
			apiKey: "local-test", baseUrl, api: "openai-completions",
			models: [definition("test", "openai-completions", contextWindow), definition("test-responses", "openai-responses")],
		});
		runtime.registerProvider("test-other", { apiKey: "local-test", baseUrl, api: "openai-completions", models: [definition("test")] });
	};
	register();
	let api: ExtensionAPI;
	const path = options.settingsPath ?? join(dir, "pi-openai-setting.json");
	const extension = createSettingsExtension({ settingsPath: path });
	const loader = new DefaultResourceLoader({
		cwd: dir, agentDir: dir, noExtensions: true, noSkills: true, noPromptTemplates: true,
		noThemes: true, noContextFiles: true, systemPrompt: "测试助手。",
		extensionFactories: [extension, (pi) => { api = pi; }],
	});
	await loader.reload();
	const manager = SessionManager.inMemory(dir);
	const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, ...options.settings });
	const { session } = await createAgentSession({
		cwd: dir, agentDir: dir, modelRuntime: runtime, model: runtime.getModel("openai", "test")!,
		resourceLoader: loader, settingsManager: settings, sessionManager: manager, noTools: "all",
	});
	t.after(() => session.dispose());
	const ui = makeUI();
	const errors: string[] = [];
	await session.bindExtensions({ mode: "tui", uiContext: ui.ui, onError: (error) => errors.push(error.error) });
	t.after(() => assert.deepEqual(errors, []));
	return { session, manager, settings, runtime, register, path, requests, ...ui, getAPI: () => api! };
}

test("SDK：命令即时修改上下文且不重设模型、thinking 或 maxTokens；reload 保留会话覆盖", async (t) => {
	const h = await setup(t);
	h.session.setThinkingLevel("high");
	const model = h.session.model!;
	const max = model.maxTokens;
	await h.session.prompt("/context_window 512k");
	assert.equal(h.session.model, model);
	assert.equal(h.session.getContextUsage()?.contextWindow, 512000, JSON.stringify(h.notifications));
	assert.equal(h.session.thinkingLevel, "high");
	assert.equal(model.maxTokens, max);
	assert.equal(existsSync(h.path), false);
	assert.equal(h.manager.getBranch().filter((e) => e.type === "custom" && e.customType === ENTRY_TYPE).length, 1);
	await h.session.reload();
	assert.equal(h.session.model!.contextWindow, 512000);
	await h.session.prompt("/context_window auto");
	assert.equal(h.session.getContextUsage()?.contextWindow, 272000);
});

test("SDK：每个 provider/model 独立，模型切换与树导航恢复正确", async (t) => {
	const h = await setup(t);
	await h.session.prompt("/context_window 512k");
	const first = h.manager.getLeafId()!;
	await h.session.prompt("/context_window 1m");
	assert.equal(h.session.model!.contextWindow, 1000000);
	await h.session.navigateTree(first);
	assert.equal(h.session.model!.contextWindow, 512000);
	const openai = h.session.model!;
	await h.session.setModel(h.runtime.getModel("test-other", "test")!);
	assert.equal(openai.contextWindow, 272000);
	await h.session.prompt("/context_window 700k");
	assert.equal(h.session.model!.contextWindow, 700000);
	await h.session.prompt("/service_tier fast");
	assert.match(h.notifications.at(-1)!.message, /requires provider openai/);
	await h.session.setModel(openai);
	assert.equal(h.session.model!.contextWindow, 512000);
});

test("SDK：Ctrl+S 保存默认，Esc 不保存，auto 存 null；刷新采用新基准", async (t) => {
	const h = await setup(t);
	h.inputs.push(["512", "\x1b"]);
	await h.session.prompt("/context_window");
	assert.equal(h.session.model!.contextWindow, 272000);
	assert.equal(existsSync(h.path), false);
	h.inputs.push(["1m", "\x13"]);
	await h.session.prompt("/context_window");
	assert.equal(new SettingsStore(h.path).read().models["openai/test"].contextWindow, 1000000);
	h.inputs.push(["Model", "\x13"]);
	await h.session.prompt("/context_window");
	assert.equal(new SettingsStore(h.path).read().models["openai/test"].contextWindow, null);
	h.register(400000);
	await h.session.prompt("/context_window auto");
	assert.equal(h.session.getContextUsage()?.contextWindow, 400000);
	assert.ok(h.screens.every((screen) => !/[\u4e00-\u9fff]/.test(screen)));
});

test("SDK：保存失败、错误参数不增加条目或修改活动值", async (t) => {
	const h = await setup(t);
	const count = h.manager.getBranch().length;
	await h.session.prompt("/context_window 16k");
	await h.session.prompt("/service_tier priority");
	assert.equal(h.session.model!.contextWindow, 272000);
	assert.equal(h.manager.getBranch().length, count);
	writeFileSync(h.path + ".lock", "");
	h.inputs.push(["1m", "\x13"]);
	await h.session.prompt("/context_window");
	assert.equal(h.session.model!.contextWindow, 272000);
	assert.equal(h.manager.getBranch().length, count);
	assert.match(h.notifications.at(-1)!.message, /another process/);
});

test("SDK：真实本地 HTTP 请求按原值发送三档，不污染其他 provider 或 maxTokens", async (t) => {
	const h = await setup(t);
	for (const id of ["test", "test-responses"]) {
		await h.session.setModel(h.runtime.getModel("openai", id)!);
		await h.session.prompt("/context_window 1m");
		for (const tier of ["default", "fast", "ultrafast"]) {
			await h.session.prompt(`/service_tier ${tier}`);
			await h.session.prompt("测试");
			assert.equal(h.session.getLastAssistantText(), "OK");
			assert.equal(h.requests.at(-1)!.body.service_tier, tier);
			assert.equal(h.requests.at(-1)!.body.contextWindow, undefined);
			assert.equal(h.session.model!.maxTokens, 4096);
		}
	}
	await h.session.setModel(h.runtime.getModel("test-other", "test")!);
	await h.session.prompt("测试");
	assert.equal(h.requests.at(-1)!.body.service_tier, undefined);
	assert.equal(h.requests.length, 7);
});

test("SDK：新会话采用保存默认；恢复已有会话的显式值优先", async (t) => {
	const first = await setup(t);
	first.inputs.push(["fast", "\x13"]);
	await first.session.prompt("/service_tier");
	first.inputs.push(["512", "\x13"]);
	await first.session.prompt("/context_window");
	await first.session.prompt("/context_window auto");
	const second = await setup(t, { settingsPath: first.path });
	assert.equal(second.session.model!.contextWindow, 512000);
	await second.session.prompt("测试");
	assert.equal(second.requests.at(-1)!.body.service_tier, "fast");
	await first.session.reload();
	assert.equal(first.session.model!.contextWindow, 272000);
});

test("SDK：按模型压缩预留优先于全局值", async (t) => {
	const h = await setup(t, { settings: { compaction: {
		enabled: false, reserveTokens: 1000, modelOverrides: { "openai/test": { reserveTokens: 600000 } },
	} } });
	await h.session.prompt("/context_window 512k");
	assert.equal(h.session.model!.contextWindow, 272000);
	assert.match(h.notifications.at(-1)!.message, /600,000/);
	await h.session.prompt("/context_window 1m");
	assert.equal(h.session.model!.contextWindow, 1000000);
});

test("SDK：覆盖值实际改变自动压缩阈值", async (t) => {
	const h = await setup(t, { usageTokens: 30000, settings: { compaction: { enabled: false, keepRecentTokens: 8 } } });
	await h.session.prompt("建立上下文".repeat(500));
	await h.session.prompt("保留最近一轮".repeat(10));
	await h.session.prompt("/context_window 40k");
	let compactions = 0;
	h.getAPI().on("session_before_compact", () => { compactions++; return { cancel: true }; });
	h.settings.setCompactionEnabled(true);
	await h.session.prompt("触发低阈值检查");
	assert.ok(compactions > 0, JSON.stringify({ usage: h.session.getContextUsage(), settings: h.settings.getCompactionSettings(h.session.model), notifications: h.notifications }));
	compactions = 0;
	await h.session.prompt("/context_window 1m");
	await h.session.prompt("高阈值不压缩");
	assert.equal(compactions, 0);
});

test("SDK：非 TUI 模式拒绝空参选择器，快捷参数仍生效", async (t) => {
	const h = await setup(t);
	await h.session.bindExtensions({ mode: "rpc" });
	await h.session.prompt("/context_window");
	assert.match(h.notifications.at(-1)!.message, /requires TUI/);
	await h.session.prompt("/context_window 1m");
	assert.equal(h.session.model!.contextWindow, 1000000);
});

test("SDK：删除插件后 reload 撤销上下文覆盖", async (t) => {
	const h = await setup(t);
	await h.session.prompt("/context_window 1m");
	assert.equal(h.session.model!.contextWindow, 1000000);
	const original = h.session.resourceLoader.reload.bind(h.session.resourceLoader);
	h.session.resourceLoader.reload = async () => {
		await original();
		h.session.resourceLoader.getExtensions().extensions.splice(0);
	};
	await h.session.reload();
	assert.equal(h.session.model!.contextWindow, 272000);
});
