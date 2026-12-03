/**
 * 原生组件的分发形态。
 *
 * 两种情况要区分：
 *   dev     —— 仓库/源码目录：有 native/*.swift，可以自己 `npm run build:camera`
 *   release —— 社区安装的版本：只有 main.js / manifest.json / styles.css，没有源码，
 *              必须让用户从 GitHub 下载预编译好的 LookAwayCamera.app 放到 bin/
 *
 * 摄像头涉及权限，故意保留这一步"手动安装"的门槛：会认真读说明的人才会开，
 * 顺手点一下的人不会莫名其妙被要摄像头权限。
 */

export const HELPER_DOWNLOAD_URL = "https://github.com/ivaneye/look-away/releases/latest";

export interface InstallTargets {
	/** 插件目录（绝对路径） */
	pluginDir: string;
	/** 需要放 helper 的目录 */
	binDir: string;
	/** 可执行文件路径 */
	binary: string;
	/** .app bundle 路径 */
	bundle: string;
}

export type InstallState = "installed" | "dev" | "release-missing";

export const HELPER_STEPS = [
	"打开 GitHub 下载页，下载 LookAwayCamera.zip",
	"解压得到 LookAwayCamera.app，整个放进下面显示的 bin 目录",
	"回到这里点「已安装，重新检测」",
];

export function installTargets(pluginDir: string): InstallTargets {
	const base = pluginDir.replace(/\/+$/, "");
	return {
		pluginDir: base,
		binDir: `${base}/bin`,
		binary: `${base}/bin/lookaway-camera`,
		bundle: `${base}/bin/LookAwayCamera.app`,
	};
}

/** 目录里有没有原生源码（用来区分 dev / release） */
export function hasNativeSource(pluginDir: string, exists: (path: string) => boolean): boolean {
	return exists(`${pluginDir.replace(/\/+$/, "")}/native/lookaway-camera.swift`);
}

export function describeInstallState(state: InstallState): string {
	switch (state) {
		case "installed":
			return "原生组件已安装";
		case "dev":
			return "源码目录：可以用 npm run build:camera 自行编译";
		default:
			return "还没安装原生组件";
	}
}
