// Obsidian 社区审核用的 lint 配置（eslint-plugin-obsidianmd）
// 提交到 community.obsidian.md 时，扫描用的就是这套 recommended 规则，
// 所以发版前先在本地跑一遍：npm run lint
import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
	// 构建产物、原生代码、测试与脚本不是插件运行时代码
	globalIgnores(["node_modules", "release", "bin", "main.js", "esbuild.config.mjs", "tests", "scripts", "native"]),
	...obsidianmd.configs.recommended,
	{
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mjs"],
				},
			},
		},
		rules: {
			// 桌面端必须通过 window.require 拿 electron / child_process / fs，
			// 这些模块的返回值天然是 any；类型感知的 unsafe-* 规则在这里只能一路转成 warn，
			// 否则每个 Electron 调用点都要包一层手写接口，收益不抵噪声。
			"@typescript-eslint/no-explicit-any": "warn",
			"@typescript-eslint/no-unsafe-argument": "warn",
			"@typescript-eslint/no-unsafe-assignment": "warn",
			"@typescript-eslint/no-unsafe-call": "warn",
			"@typescript-eslint/no-unsafe-member-access": "warn",
			"@typescript-eslint/no-unsafe-return": "warn",
		},
	},
]);
