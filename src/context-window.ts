import type { Model } from "@earendil-works/pi-ai";
import type { ContextWindow } from "./settings.ts";

export function modelKey(model: Pick<Model<string>, "provider" | "id">): string {
	return `${model.provider}/${model.id}`;
}

export function validateContextWindow(value: ContextWindow, reserveTokens: number): void {
	if (value !== null && (!Number.isSafeInteger(value) || value <= reserveTokens)) {
		throw new Error(`Context window must be greater than the compaction reserve (${reserveTokens.toLocaleString("en-US")} tokens).`);
	}
}

export class ContextWindowOverride {
	private patched = new Map<Model<string>, { original: number; applied: number }>();

	original(model: Model<string>): number {
		const patch = this.patched.get(model);
		return patch && model.contextWindow === patch.applied ? patch.original : model.contextWindow;
	}

	restore(): void {
		for (const [model, patch] of this.patched) {
			// 其他扩展已改变同一字段时，不用旧快照覆盖它的新值。
			if (model.contextWindow === patch.applied) model.contextWindow = patch.original;
		}
		this.patched.clear();
	}

	apply(model: Model<string> | undefined, registered: Model<string> | undefined, value: ContextWindow | undefined): number | undefined {
		const baseline = registered ? this.original(registered) : model ? this.original(model) : undefined;
		this.restore();
		if (!model || baseline === undefined) return;
		// 注册表刷新可能换了对象；旧活动对象也应跟随新的原始配置。
		model.contextWindow = baseline;
		if (value !== undefined && value !== null) {
			this.patched.set(model, { original: baseline, applied: value });
			model.contextWindow = value;
		}
		return baseline;
	}
}
