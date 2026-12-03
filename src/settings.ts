import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export const SERVICE_TIERS = ["default", "fast", "ultrafast"] as const;
export type ServiceTier = (typeof SERVICE_TIERS)[number];
export type ContextWindow = number | null;
export interface ModelSettings {
	service_tier?: ServiceTier;
	contextWindow?: ContextWindow;
}
export interface SettingsData {
	version: 1;
	models: Record<string, ModelSettings>;
}
export const ENTRY_TYPE = "pi-openai-setting";

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isServiceTier(value: unknown): value is ServiceTier {
	return SERVICE_TIERS.some((tier) => tier === value);
}

export function isContextWindow(value: unknown): value is ContextWindow {
	return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
}

export function parseContextWindow(input: string): ContextWindow {
	const value = input.trim().toLowerCase();
	if (value === "auto") return null;
	const match = /^(\d+)(?:\.(\d+))?([km])?$/.exec(value);
	if (!match || value.length > 100) {
		throw new Error("Enter a positive token count, such as 512000, 512k or 1m, or auto.");
	}
	const fraction = match[2] ?? "";
	const denominator = 10n ** BigInt(fraction.length);
	const scale = match[3] === "m" ? 1_000_000n : match[3] === "k" ? 1_000n : 1n;
	const numerator = BigInt(match[1] + fraction) * scale;
	const tokens = numerator / denominator;
	if (numerator % denominator !== 0n || tokens <= 0n || tokens > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new Error("Context window must be a positive safe integer number of tokens.");
	}
	return Number(tokens);
}

export function decodeSettings(value: unknown): SettingsData {
	if (!isRecord(value) || value.version !== 1 || !isRecord(value.models)) {
		throw new Error("Invalid settings file: expected version 1 and a models object.");
	}
	for (const [key, settings] of Object.entries(value.models)) {
		if (!isRecord(settings) ||
			(settings.service_tier !== undefined && !isServiceTier(settings.service_tier)) ||
			(settings.contextWindow !== undefined && !isContextWindow(settings.contextWindow))) {
			throw new Error(`Invalid model settings: ${key}`);
		}
	}
	return value as unknown as SettingsData;
}

export function emptySettings(): SettingsData {
	return { version: 1, models: {} };
}

export function settingsFor(data: SettingsData, key: string): ModelSettings {
	return Object.hasOwn(data.models, key) ? data.models[key] : {};
}

export function effectiveSettings(defaults: SettingsData, session: SettingsData, key: string): ModelSettings {
	return { ...settingsFor(defaults, key), ...settingsFor(session, key) };
}

export function updateSettings(data: SettingsData, key: string, patch: ModelSettings): SettingsData {
	return { ...data, models: { ...data.models, [key]: { ...settingsFor(data, key), ...patch } } };
}

export function restoreSettings(entries: readonly { type: string; customType?: string; data?: unknown }[]): SettingsData {
	let settings = emptySettings();
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
		try {
			settings = decodeSettings(entry.data);
		} catch {
			// 损坏或未来版本的条目不能覆盖当前分支最后一个有效快照。
		}
	}
	return settings;
}

export class SettingsStore {
	constructor(readonly path: string) {}

	read(): SettingsData {
		try {
			return decodeSettings(JSON.parse(readFileSync(this.path, "utf8")));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptySettings();
			throw error;
		}
	}

	save(key: string, patch: ModelSettings): SettingsData {
		mkdirSync(dirname(this.path), { recursive: true });
		const lockPath = `${this.path}.lock`;
		let lock: number;
		try {
			lock = openSync(lockPath, "wx", 0o600);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") {
				throw new Error("Settings are being saved by another process. Try again.");
			}
			throw error;
		}
		const temporary = `${this.path}.${randomUUID()}.tmp`;
		try {
			// 持锁后重读，合并其他进程写入的不同模型或字段。
			const next = updateSettings(this.read(), key, patch);
			decodeSettings(next);
			writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { mode: 0o600, flag: "wx" });
			renameSync(temporary, this.path);
			return next;
		} finally {
			try {
				unlinkSync(temporary);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			} finally {
				closeSync(lock);
				unlinkSync(lockPath);
			}
		}
	}
}
