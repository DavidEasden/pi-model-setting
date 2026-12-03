import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ContextWindowOverride, modelKey, validateContextWindow } from "./context-window.ts";
import { applyServiceTier, supportsServiceTier } from "./service-tier.ts";
import { contextChoices, showSelector, tierChoices } from "./selector.ts";
import {
	ENTRY_TYPE, SettingsStore, effectiveSettings, emptySettings, isServiceTier,
	parseContextWindow, restoreSettings, settingsFor, updateSettings,
	type ModelSettings,
} from "./settings.ts";

export function createSettingsExtension(options: { settingsPath?: string } = {}) {
	return (pi: ExtensionAPI): void => {
		const store = new SettingsStore(options.settingsPath ?? join(getAgentDir(), "pi-openai-setting.json"));
		const override = new ContextWindowOverride();
		let defaults = emptySettings();
		let session = emptySettings();

		const reserveTokens = (ctx: ExtensionContext) => {
			const compaction = pi.getSettings().compaction;
			const ordinary = compaction?.reserveTokens;
			const perModel = ctx.model ? compaction?.modelOverrides?.[modelKey(ctx.model)]?.reserveTokens : undefined;
			for (const value of [ordinary, perModel]) {
				if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
					throw new Error("Compaction reserveTokens must be a non-negative safe integer.");
				}
			}
			return perModel ?? ordinary ?? 16384;
		};
		const reportError = (ctx: ExtensionContext, error: unknown) => {
			ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
		};
		const currentSettings = (ctx: ExtensionContext) => ctx.model
			? effectiveSettings(defaults, session, modelKey(ctx.model)) : {};

		function sync(ctx: ExtensionContext): number | undefined {
			const model = ctx.model;
			let value = currentSettings(ctx).contextWindow;
			try {
				if (value !== undefined) validateContextWindow(value, reserveTokens(ctx));
			} catch (error) {
				reportError(ctx, error);
				value = undefined;
			}
			return override.apply(model, model && ctx.modelRegistry.find(model.provider, model.id), value);
		}

		function restore(ctx: ExtensionContext): void {
			override.restore();
			try { defaults = store.read(); }
			catch (error) { defaults = emptySettings(); reportError(ctx, error); }
			session = restoreSettings(ctx.sessionManager.getBranch());
			sync(ctx);
		}

		async function command(kind: "tier" | "context", args: string, ctx: ExtensionCommandContext): Promise<void> {
			try {
				if (!ctx.isIdle()) throw new Error("Wait for the current operation to finish before changing model settings.");
				const model = ctx.model;
				if (!model) throw new Error("No model is selected.");
				if (kind === "tier" && !supportsServiceTier(model)) {
					throw new Error("/service_tier requires provider openai with the Responses or Chat Completions API.");
				}
				if (kind === "context" && model.api === "pi-virtual") {
					throw new Error("Select a physical model to change its context window; virtual models use routed model limits.");
				}
				defaults = store.read();
				const baseline = sync(ctx) ?? model.contextWindow;
				const key = modelKey(model);
				const current = currentSettings(ctx);
				const saved = settingsFor(defaults, key);
				let value: string | number | null = args.trim();
				let save = false;
				if (!value) {
					if (ctx.mode !== "tui") throw new Error("The selector requires TUI mode. Supply a value as a command argument.");
					const tier = current.service_tier ?? "default";
					const window = current.contextWindow ?? null;
					const selection = await showSelector(ctx, kind === "tier" ? {
						title: "Service Tier", model: key, items: tierChoices(tier, saved.service_tier), current: tier,
					} : {
						title: "Context Window", model: key, items: contextChoices(window, baseline, saved.contextWindow),
						current: window === null ? "auto" : window === 512_000 ? "512k" : window === 1_000_000 ? "1m" : "custom",
						customValue: window ?? undefined,
						validateCustom: (value) => validateContextWindow(value, reserveTokens(ctx)),
					});
					if (!selection) return;
					value = selection.value;
					save = selection.save;
				}
				if (!ctx.isIdle() || !ctx.model || modelKey(ctx.model) !== key) {
					throw new Error("The active model or operation changed. Run the command again.");
				}
				let patch: ModelSettings;
				let label: string;
				if (kind === "tier") {
					if (!isServiceTier(value)) throw new Error("Service tier must be default, fast or ultrafast.");
					patch = { service_tier: value };
					label = `service_tier=${value}`;
				} else {
					const window = typeof value === "string" ? parseContextWindow(value) : value;
					validateContextWindow(window, reserveTokens(ctx));
					patch = { contextWindow: window };
					const liveBaseline = sync(ctx) ?? baseline;
					label = window === null ? `contextWindow=Model default (${liveBaseline.toLocaleString("en-US")})`
						: `contextWindow=${window.toLocaleString("en-US")}`;
				}
				// 先保存，再应用；文件写入失败时不把本次选择误报为已生效。
				if (save) defaults = store.save(key, patch);
				const next = updateSettings(session, key, patch);
				pi.appendEntry(ENTRY_TYPE, next);
				session = next;
				sync(ctx);
				ctx.ui.notify(`${save ? "Saved default" : "Applied"}: ${key} · ${label} (${save ? "This model" : "This session"})`, "info");
			} catch (error) {
				reportError(ctx, error);
			}
		}

		function completions(values: string[], prefix: string) {
			const items = values.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value }));
			return items.length ? items : null;
		}
		pi.registerCommand("service_tier", {
			description: "Set the OpenAI service tier",
			getArgumentCompletions: (prefix) => completions(["default", "fast", "ultrafast"], prefix),
			handler: (args, ctx) => command("tier", args, ctx),
		});
		pi.registerCommand("context_window", {
			description: "Set the current model context window",
			getArgumentCompletions: (prefix) => completions(["auto", "512k", "1m"], prefix),
			handler: (args, ctx) => command("context", args, ctx),
		});
		pi.on("session_start", (_event, ctx) => restore(ctx));
		pi.on("session_tree", (_event, ctx) => restore(ctx));
		pi.on("model_select", (_event, ctx) => { sync(ctx); });
		// input 早于发送前的压缩检查；其余边界兼顾扩展发起的请求和模型刷新。
		pi.on("input", (_event, ctx) => { sync(ctx); });
		pi.on("before_agent_start", (_event, ctx) => { sync(ctx); });
		pi.on("turn_start", (_event, ctx) => { sync(ctx); });
		pi.on("before_provider_request", (event, ctx) =>
			applyServiceTier(event.payload, ctx.model, currentSettings(ctx).service_tier ?? "default"));
		pi.on("session_shutdown", () => { override.restore(); });
	};
}
