import type { Model } from "@earendil-works/pi-ai";
import { isRecord, type ServiceTier } from "./settings.ts";

export function supportsServiceTier(model: Model<string>): boolean {
	return model.provider === "openai" && (model.api === "openai-responses" || model.api === "openai-completions");
}

export function applyServiceTier(payload: unknown, model: Model<string> | undefined, tier: ServiceTier | undefined): unknown {
	if (!model || !tier || !supportsServiceTier(model) || !isRecord(payload)) return undefined;
	// Pi 1.7.0 的请求事件没有物理模型字段；不把当前选择的档位注入不同模型请求。
	if (payload.model !== model.id) return undefined;
	return { ...payload, service_tier: tier };
}
