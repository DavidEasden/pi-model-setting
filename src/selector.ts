import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, SelectList, truncateToWidth, type Component, type Focusable, type KeybindingsManager, type SelectItem } from "@earendil-works/pi-tui";
import { parseContextWindow, SERVICE_TIERS, type ContextWindow, type ServiceTier } from "./settings.ts";

export interface Choice extends SelectItem {}
export interface Selection {
	value: string | ContextWindow;
	save: boolean;
}
export interface SelectorOptions {
	title: string;
	model: string;
	items: Choice[];
	current: string;
	customValue?: number;
	validateCustom?: (value: ContextWindow) => void;
}

const tokens = (value: number) => `${value.toLocaleString("en-US")} tokens`;

export function tierChoices(current: ServiceTier, saved?: ServiceTier): Choice[] {
	return SERVICE_TIERS.map((value) => ({
		value,
		label: `${current === value ? "✓ " : "  "}${value}`,
		description: saved === value ? "Saved default" : undefined,
	}));
}

export function contextChoices(current: ContextWindow, baseline: number, saved?: ContextWindow): Choice[] {
	const custom = current !== null && current !== 512_000 && current !== 1_000_000;
	return [
		{ value: "auto", label: `${current === null ? "✓ " : "  "}Model default`, description: tokens(baseline) },
		{ value: "512k", label: `${current === 512_000 ? "✓ " : "  "}512k`, description: tokens(512_000) },
		{ value: "1m", label: `${current === 1_000_000 ? "✓ " : "  "}1m`, description: tokens(1_000_000) },
		{ value: "custom", label: `${custom ? "✓ " : "  "}Custom…`, description: custom ? tokens(current) : undefined },
	].map((item) => {
		const isSaved = saved !== undefined && (item.value === "custom"
			? saved !== null && saved !== 512_000 && saved !== 1_000_000
			: parseContextWindow(item.value) === saved);
		return { ...item, description: [item.description, isSaved ? `Saved default${item.value === "custom" ? ` (${tokens(saved as number)})` : ""}` : undefined].filter(Boolean).join(" · ") };
	});
}

export class SettingsSelector implements Component, Focusable {
	readonly capturesViewportInput = true;
	private input: Input;
	private list: SelectList;
	private filtered: Choice[];
	private custom = false;
	private saveOnSubmit = false;
	private error?: string;

	constructor(
		private options: SelectorOptions,
		private theme: Theme,
		private keys: KeybindingsManager,
		private done: (value: Selection | undefined) => void,
		private requestRender: () => void,
	) {
		this.input = this.createInput("Filter options");
		this.filtered = options.items;
		this.list = this.createList();
		this.list.setSelectedIndex(Math.max(0, this.filtered.findIndex((item) => item.value === options.current)));
	}

	get focused(): boolean { return this.input.focused; }
	set focused(value: boolean) { this.input.focused = value; }

	private createInput(placeholder: string): Input {
		return new Input({ prompt: "› ", placeholder, placeholderStyle: (text) => this.theme.fg("dim", text) });
	}

	private createList(): SelectList {
		return new SelectList(this.filtered, 4, {
			selectedPrefix: (text) => this.theme.fg("accent", text),
			selectedText: (text) => this.theme.fg("accent", text),
			description: (text) => this.theme.fg("muted", text),
			scrollInfo: (text) => this.theme.fg("dim", text),
			noMatch: (text) => this.theme.fg("warning", text),
		}, { minPrimaryColumnWidth: 20, maxPrimaryColumnWidth: 24 });
	}

	private submit(save: boolean): void {
		if (this.custom) {
			try {
				const value = parseContextWindow(this.input.getValue());
				this.options.validateCustom?.(value);
				this.done({ value, save: save || this.saveOnSubmit });
			} catch (error) {
				this.error = error instanceof Error ? error.message : String(error);
			}
			return;
		}
		const item = this.list.getSelectedItem();
		if (!item) return;
		if (item.value !== "custom") {
			this.done({ value: item.value, save });
			return;
		}
		this.custom = true;
		this.saveOnSubmit = save;
		const focused = this.focused;
		this.input = this.createInput("512000, 512k, 1m or auto");
		this.input.focused = focused;
		if (this.options.customValue !== undefined) {
			this.input.setValue(String(this.options.customValue));
			this.input.handleInput("\x05");
		}
	}

	handleInput(data: string): void {
		if (this.keys.matches(data, "tui.select.cancel")) {
			this.done(undefined);
			return;
		}
		if (matchesKey(data, "ctrl+s")) this.submit(true);
		else if (this.keys.matches(data, "tui.select.confirm")) this.submit(false);
		else if (!this.custom && (
			this.keys.matches(data, "tui.select.up") || this.keys.matches(data, "tui.select.down") ||
			this.keys.matches(data, "tui.select.pageUp") || this.keys.matches(data, "tui.select.pageDown")
		)) {
			const index = this.filtered.findIndex((item) => item.value === this.list.getSelectedItem()?.value);
			const direction = this.keys.matches(data, "tui.select.up") || this.keys.matches(data, "tui.select.pageUp") ? -1 : 1;
			if (this.filtered.length) this.list.setSelectedIndex((index + direction + this.filtered.length) % this.filtered.length);
		} else {
			const previous = this.input.getValue();
			this.input.handleInput(data);
			if (previous !== this.input.getValue()) {
				this.error = undefined;
				if (!this.custom) {
					const filter = this.input.getValue().trim().toLowerCase();
					this.filtered = this.options.items.filter((item) =>
						`${item.value} ${item.label} ${item.description ?? ""}`.toLowerCase().includes(filter));
					this.list = this.createList();
				}
			}
		}
		this.requestRender();
	}

	render(width: number): string[] {
		const keys = (id: Parameters<KeybindingsManager["getKeys"]>[0]) => this.keys.getKeys(id).join("/");
		const hint = [
			!this.custom ? `${keys("tui.select.up")}/${keys("tui.select.down")} Navigate` : undefined,
			`${keys("tui.select.confirm")} ${this.saveOnSubmit ? "Save default" : "Apply"}`,
			"Ctrl+S Save default",
			`${keys("tui.select.cancel")} Cancel`,
		].filter(Boolean).join(" · ");
		return [
			this.theme.fg("accent", this.theme.bold(this.custom ? "Custom Context Window" : this.options.title)),
			this.theme.fg("muted", this.options.model),
			"",
			...this.input.render(Math.max(4, width)),
			"",
			...(!this.custom ? this.filtered.length ? this.list.render(Math.max(4, width)) : [this.theme.fg("warning", "No matching options")] : []),
			...(this.error ? [this.theme.fg("error", this.error)] : []),
			"",
			this.theme.fg("dim", hint),
		].map((line) => truncateToWidth(line, Math.max(1, width)));
	}

	invalidate(): void {
		this.input.invalidate();
		this.list.invalidate();
	}
}

export function showSelector(ctx: ExtensionCommandContext, options: SelectorOptions): Promise<Selection | undefined> {
	return ctx.ui.custom<Selection | undefined>((tui, theme, keys, done) =>
		new SettingsSelector(options, theme, keys, done, () => tui.requestRender()),
		{ blocked: { kind: "question", message: options.title } });
}
