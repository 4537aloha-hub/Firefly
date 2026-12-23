import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";

/**
 * 移除文件扩展名（.md, .mdx, .markdown）
 * 用于将 Astro v5 Content Layer API 的 id 转换为 URL 友好的 slug
 */
export function removeFileExtension(id: string): string {
	return id.replace(/\.(md|mdx|markdown)$/i, "");
}

export function pathsEqual(path1: string, path2: string) {
	const normalizedPath1 = path1.replace(/^\/|\/$/g, "").toLowerCase();
	const normalizedPath2 = path2.replace(/^\/|\/$/g, "").toLowerCase();
	return normalizedPath1 === normalizedPath2;
}

function joinUrl(...parts: string[]): string {
	const joined = parts.join("/");
	return joined.replace(/\/+/g, "/");
}

export function getPostUrlBySlug(slug: string): string {
	// 移除文件扩展名（如 .md, .mdx 等）
	const slugWithoutExt = removeFileExtension(slug);
	return url(`/posts/${slugWithoutExt}/`);
}

export function getTagUrl(tag: string): string {
	if (!tag) return url("/archive/");
	return url(`/archive/?tag=${encodeURIComponent(tag.trim())}`);
}

export function getCategoryUrl(category: string | null): string {
	if (
		!category ||
		category.trim() === "" ||
		category.trim().toLowerCase() === i18n(I18nKey.uncategorized).toLowerCase()
	)
		return url("/archive/?uncategorized=true");
	return url(`/archive/?category=${encodeURIComponent(category.trim())}`);
}

export function getDir(path: string): string {
	// 移除文件扩展名
	const pathWithoutExt = removeFileExtension(path);
	const lastSlashIndex = pathWithoutExt.lastIndexOf("/");
	if (lastSlashIndex < 0) {
		return "/";
	}
	return pathWithoutExt.substring(0, lastSlashIndex + 1);
}

export function getFileDirFromPath(filePath: string): string {
	return filePath.replace(/^src\//, "").replace(/\/[^/]+$/, "");
}

export function getSearchUrl(query: string): string {
	return url(`/search/?q=${encodeURIComponent(query.trim())}`);
}

export function url(path: string) {
	return joinUrl("", import.meta.env.BASE_URL, path);
}

/**
 * 静态资源 URL 解析（支持通过 PUBLIC_ASSET_BASE_URL 切换到外部 CDN / 图床 / 双线分发）
 * - 未配置时默认走站点自身 BASE_URL，保持零改动兼容
 * - 已是完整 URL 或 data URI 时原样返回
 */
export function assetUrl(path: string) {
	if (!path) return path;
	if (
		path.startsWith("http://") ||
		path.startsWith("https://") ||
		path.startsWith("//") ||
		path.startsWith("data:")
	) {
		return path;
	}
	const assetBase = (import.meta.env.PUBLIC_ASSET_BASE_URL || "").trim();
	if (assetBase) {
		const normalizedBase = assetBase.replace(/\/+$/, "");
		const normalizedPath = path.startsWith("/") ? path : `/${path}`;
		return `${normalizedBase}${normalizedPath}`;
	}
	return url(path);
}

/**
 * 为本地 .webp / .jpg / .jpeg / .png 资源推导同名 .avif 路径
 */
export function toAvifPath(path: string): string | null {
	if (
		!path ||
		path.startsWith("data:") ||
		path.startsWith("http://") ||
		path.startsWith("https://") ||
		path.startsWith("//")
	) {
		return null;
	}
	if (/\.(webp|jpe?g|png)$/i.test(path)) {
		return path.replace(/\.(webp|jpe?g|png)$/i, ".avif");
	}
	return null;
}
