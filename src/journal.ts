import { App, normalizePath, TFile } from "obsidian";

/**
 * 把休息记录写进日记。
 *
 * 路径解析优先级：
 *   1. 用户填的格式（如 `YYYY-MM-DD` 或 `日记/YYYY-MM-DD`）
 *   2. 核心 Daily Notes 插件的配置（folder + format）
 *   3. 兜底：vault 根目录的 YYYY-MM-DD.md
 *
 * 日期格式化自己实现（只支持用得到的 token），省得依赖 moment 的类型/polyfill。
 */

export interface RestRecord {
	at: Date;
	seconds: number;
	completed: boolean;
	/** 来自哪个计时，写进记录里做上下文 */
	detail?: string;
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

/** 支持 YYYY/YY/MM/M/DD/D/HH/mm/ss，其余字符原样保留 */
export function formatDatePattern(pattern: string, date: Date): string {
	const tokens: Record<string, string> = {
		YYYY: String(date.getFullYear()),
		YY: String(date.getFullYear()).slice(-2),
		MM: pad2(date.getMonth() + 1),
		M: String(date.getMonth() + 1),
		DD: pad2(date.getDate()),
		D: String(date.getDate()),
		HH: pad2(date.getHours()),
		mm: pad2(date.getMinutes()),
		ss: pad2(date.getSeconds()),
	};

	// 先匹配长 token，避免 MM 被 M 抢走
	return pattern.replace(/YYYY|YY|MM|M|DD|D|HH|mm|ss/g, (token) => tokens[token] ?? token);
}

export function formatRestLine(record: RestRecord): string {
	const time = `${pad2(record.at.getHours())}:${pad2(record.at.getMinutes())}`;
	const mark = record.completed ? "✅" : "⏭ 跳过";
	const tail = record.detail ? `（${record.detail}）` : "";
	return `- ${time} 远眺 ${record.seconds}s ${mark}${tail}\n`;
}

/** 结果是一份 vault 内的 .md 路径 */
export function resolveJournalPath(app: App | null, pattern: string, now = new Date()): string {
	const trimmed = pattern.trim();
	if (trimmed) {
		const name = formatDatePattern(trimmed, now);
		return normalizePath(/\.md$/i.test(name) ? name : `${name}.md`);
	}

	const options = (app as any)?.internalPlugins?.getPluginById?.("daily-notes")?.instance?.options;
	if (options && typeof options.format === "string" && options.format.trim()) {
		const folder = typeof options.folder === "string" ? options.folder.trim().replace(/\/+$/, "") : "";
		const name = formatDatePattern(options.format.trim(), now);
		const withExt = /\.md$/i.test(name) ? name : `${name}.md`;
		return normalizePath(folder ? `${folder}/${withExt}` : withExt);
	}

	return normalizePath(`${formatDatePattern("YYYY-MM-DD", now)}.md`);
}

async function ensureFolder(app: App, folderPath: string): Promise<void> {
	let current = "";
	for (const segment of folderPath.split("/").filter(Boolean)) {
		current = current ? `${current}/${segment}` : segment;
		if (app.vault.getAbstractFileByPath(current)) continue;
		try {
			await app.vault.createFolder(current);
		} catch {
			// 并发创建 / 已存在，忽略
		}
	}
}

/** 追加一行；文件或目录不存在就建。返回写入的路径。 */
export async function appendRestRecord(app: App, pattern: string, record: RestRecord): Promise<string> {
	const path = resolveJournalPath(app, pattern, record.at);
	const line = formatRestLine(record);

	const existing = app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFile) {
		await app.vault.append(existing, line);
		return path;
	}

	const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
	if (folder) await ensureFolder(app, folder);
	await app.vault.create(path, line);
	return path;
}
