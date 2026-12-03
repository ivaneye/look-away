import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
	resolve: {
		alias: {
			// obsidian 只有类型定义，单测里换成假模块
			obsidian: `${here}tests/obsidian-mock.ts`,
		},
	},
	test: {
		environment: "node",
	},
});
