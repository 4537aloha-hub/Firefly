import { url } from "@/utils/url-utils";

/** 主图床（Cloudflare R2）前缀 */
export const R2_COVER_PREFIX = "https://img.aloha4537.top/article_cover/";

/** 本地兜底静态目录前缀（对应 public/images/covers/） */
export const LOCAL_COVER_PREFIX = "/images/covers/";

/** 会话级 R2 不可用标记键名 */
export const R2_UNAVAILABLE_SESSION_KEY = "r2_unavailable";

/** 会话级按文件名/URL 记忆的图片决策表（r2 | local） */
export const R2_IMAGE_DECISIONS_SESSION_KEY = "r2_image_decisions";

/** 默认超时回退阈值（毫秒） */
export const DEFAULT_IMAGE_FALLBACK_TIMEOUT_MS = 2000;

type ImageDecision = "r2" | "local";

/** 与 R2 封面一一对应的本地公共壁纸文件名 */
const R2_MAPPED_ASSET_FILENAMES = new Set([
	"layout_cover.webp",
	"mobile_layout_cover.webp",
]);

export interface ResolvedImageFallback {
	/** 优先加载地址（R2 命中时为 R2 URL，否则为原始路径） */
	primary: string;
	/** 本地兜底地址（/images/covers/<filename>，非 R2 资源为空字符串） */
	fallback: string;
	/** 是否受 R2 优先 + 本地回退机制托管 */
	isR2: boolean;
}

/**
 * 统一解析图片路径为「主图床（R2）优先 + 本地 public/images/covers/ 兜底」
 *
 * 支持三种输入形式：
 * 1. R2 完整地址：`https://img.aloha4537.top/article_cover/<filename>`
 * 2. 背景壁纸本地路径：`/assets/images/layout_cover.webp`、`/assets/images/mobile_layout_cover.webp`
 * 3. 文章封面本地约定路径：`./images/article_cover_<filename>`
 */
export function resolveImageFallback(src?: string | null): ResolvedImageFallback {
	if (!src || typeof src !== "string") {
		return { primary: "", fallback: "", isR2: false };
	}

	const trimmed = src.trim();
	if (!trimmed) {
		return { primary: "", fallback: "", isR2: false };
	}

	// 1. 直接配置为 R2 前缀 URL
	if (trimmed.startsWith(R2_COVER_PREFIX)) {
		const filename = trimmed.slice(R2_COVER_PREFIX.length).split("?")[0];
		if (filename) {
			return {
				primary: trimmed,
				fallback: url(`${LOCAL_COVER_PREFIX}${filename}`),
				isR2: true,
			};
		}
	}

	// 2. 配置为本地 /assets/images/<mapped> 壁纸路径
	const assetMatch = trimmed.match(/^\/assets\/images\/([^/?#]+)$/);
	if (assetMatch && R2_MAPPED_ASSET_FILENAMES.has(assetMatch[1])) {
		const filename = assetMatch[1];
		return {
			primary: `${R2_COVER_PREFIX}${filename}`,
			fallback: url(`${LOCAL_COVER_PREFIX}${filename}`),
			isR2: true,
		};
	}

	// 3. 配置为文章本地 ./images/article_cover_<filename> 路径
	const postCoverMatch = trimmed.match(/^(?:\.\/|\/)?images\/article_cover_([^/?#]+)$/);
	if (postCoverMatch && postCoverMatch[1]) {
		const filename = postCoverMatch[1];
		return {
			primary: `${R2_COVER_PREFIX}${filename}`,
			fallback: url(`${LOCAL_COVER_PREFIX}${filename}`),
			isR2: true,
		};
	}

	return {
		primary: trimmed,
		fallback: "",
		isR2: false,
	};
}

/** 判断当前会话是否已标记 R2 不可用 */
export function isR2MarkedUnavailable(): boolean {
	try {
		return sessionStorage.getItem(R2_UNAVAILABLE_SESSION_KEY) === "1";
	} catch {
		return false;
	}
}

/** 在当前会话标记 R2 不可用，避免后续图片重复白等 2 秒 */
export function markR2Unavailable(): void {
	try {
		sessionStorage.setItem(R2_UNAVAILABLE_SESSION_KEY, "1");
	} catch {
		// 隐私模式或禁用 storage 时静默忽略
	}
}

function getDecisionKey(img: HTMLImageElement): string {
	const fallbackSrc = img.dataset.fallbackSrc || "";
	const raw = fallbackSrc || img.getAttribute("src") || "";
	const clean = raw.split("?")[0].split("#")[0];
	const parts = clean.split("/");
	return parts[parts.length - 1] || clean;
}

function readDecisionMap(): Record<string, ImageDecision> {
	try {
		const raw = sessionStorage.getItem(R2_IMAGE_DECISIONS_SESSION_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function getImageDecision(key: string): ImageDecision | null {
	if (!key) return null;
	const map = readDecisionMap();
	const val = map[key];
	return val === "r2" || val === "local" ? val : null;
}

function setImageDecision(key: string, decision: ImageDecision): void {
	if (!key) return;
	try {
		const map = readDecisionMap();
		if (map[key] === decision) return;
		map[key] = decision;
		sessionStorage.setItem(R2_IMAGE_DECISIONS_SESSION_KEY, JSON.stringify(map));
	} catch {
		// 隐私模式或存储配额异常时静默忽略
	}
}

function markImageReady(img: HTMLImageElement): void {
	img.dataset.r2Loaded = "true";
	img.style.opacity = "1";
}

/**
 * 将单张 <img>（以及其所在的 <picture> 内所有 <source>）无缝切换到本地兜底资源。
 * 内置防死循环保护：同一元素只回退一次并置空 onerror。
 */
export function applyImageFallback(
	img: HTMLImageElement | null,
	markSessionUnavailable = true,
): boolean {
	if (!img) return false;
	if (img.dataset.fallbackApplied === "true") return false;

	const fallbackSrc = img.dataset.fallbackSrc || "";
	if (!fallbackSrc) return false;

	img.dataset.fallbackApplied = "true";
	img.onerror = null;

	const decisionKey = getDecisionKey(img);
	setImageDecision(decisionKey, "local");

	if (markSessionUnavailable) {
		markR2Unavailable();
	}

	// 若位于 <picture> 内，同步替换所有带 data-fallback-srcset 的 <source>
	const picture = img.closest("picture");
	if (picture) {
		const sources = picture.querySelectorAll<HTMLSourceElement>(
			"source[data-fallback-srcset]",
		);
		sources.forEach((source) => {
			const fallbackSrcset = source.dataset.fallbackSrcset;
			if (fallbackSrcset && source.srcset !== fallbackSrcset) {
				source.srcset = fallbackSrcset;
			}
		});
	}

	// 兜底图加载完成后锁定已加载状态，避免回滑闪烁
	img.addEventListener(
		"load",
		() => {
			if (img.naturalWidth > 0) {
				markImageReady(img);
			}
		},
		{ once: true },
	);

	// 切换 img.src 到本地兜底路径
	if (img.getAttribute("src") !== fallbackSrc) {
		img.src = fallbackSrc;
	}

	return true;
}

const activeTimers = new WeakMap<HTMLImageElement, number>();
let lazyObserver: IntersectionObserver | null = null;

function clearImageTimer(img: HTMLImageElement): void {
	const timerId = activeTimers.get(img);
	if (timerId !== undefined) {
		window.clearTimeout(timerId);
		activeTimers.delete(img);
	}
}

function startTimeoutWatch(img: HTMLImageElement): void {
	if (img.dataset.fallbackApplied === "true") return;
	if (img.dataset.r2Loaded === "true") return;
	if (img.dataset.r2TimerStarted === "true") return;

	const decisionKey = getDecisionKey(img);

	// 已成功加载完成，直接记录决策并锁定 opacity: 1
	if (img.complete && img.naturalWidth > 0) {
		setImageDecision(decisionKey, "r2");
		markImageReady(img);
		return;
	}

	// 已加载完成但 naturalWidth === 0，说明已失败，立即回退
	if (img.complete && img.naturalWidth === 0) {
		applyImageFallback(img, true);
		return;
	}

	// 如果当前会话已标记 R2 不可用，或该文件名已回退过，直接切本地不再等待
	if (isR2MarkedUnavailable() || getImageDecision(decisionKey) === "local") {
		applyImageFallback(img, false);
		return;
	}

	img.dataset.r2TimerStarted = "true";
	const timeoutMs = Number(img.dataset.fallbackTimeout) || DEFAULT_IMAGE_FALLBACK_TIMEOUT_MS;

	const onLoad = () => {
		if (img.naturalWidth > 0) {
			clearImageTimer(img);
			setImageDecision(decisionKey, "r2");
			markImageReady(img);
		}
	};

	const onError = () => {
		clearImageTimer(img);
		applyImageFallback(img, true);
	};

	img.addEventListener("load", onLoad, { once: true });
	img.addEventListener("error", onError, { once: true });

	const timerId = window.setTimeout(() => {
		activeTimers.delete(img);
		if (img.dataset.fallbackApplied === "true" || img.dataset.r2Loaded === "true") return;
		if (!img.complete || img.naturalWidth === 0) {
			applyImageFallback(img, true);
		}
	}, timeoutMs);

	activeTimers.set(img, timerId);
}

function getLazyObserver(): IntersectionObserver | null {
	if (typeof window === "undefined" || !("IntersectionObserver" in window)) {
		return null;
	}
	if (!lazyObserver) {
		lazyObserver = new IntersectionObserver(
			(entries) => {
				entries.forEach((entry) => {
					if (!entry.isIntersecting) return;
					const img = entry.target as HTMLImageElement;
					lazyObserver?.unobserve(img);
					startTimeoutWatch(img);
				});
			},
			{ rootMargin: "200px 0px" },
		);
	}
	return lazyObserver;
}

/**
 * 扫描并初始化容器内所有受 R2 托管的图片（幂等，支持 Swup 切页后重跑）
 */
export function initImageFallbacks(root: ParentNode = document): void {
	if (typeof window === "undefined") return;

	const r2Images = root.querySelectorAll<HTMLImageElement>(
		'img[data-r2-image="true"][data-fallback-src]',
	);
	if (r2Images.length === 0) return;

	const unavailable = isR2MarkedUnavailable();
	const observer = getLazyObserver();

	r2Images.forEach((img) => {
		if (img.dataset.fallbackApplied === "true" || img.dataset.r2Loaded === "true") {
			return;
		}

		const decisionKey = getDecisionKey(img);

		// 会话内已标记 R2 不可用或该资源已记住走本地：直接切换本地，无需等待 2 秒
		if (unavailable || getImageDecision(decisionKey) === "local") {
			applyImageFallback(img, false);
			return;
		}

		// 若已失败，立即回退
		if (img.complete && img.naturalWidth === 0) {
			applyImageFallback(img, true);
			return;
		}

		// 若已成功加载，记录决策并锁定 opacity: 1，跳过后续观测
		if (img.complete && img.naturalWidth > 0) {
			setImageDecision(decisionKey, "r2");
			markImageReady(img);
			return;
		}

		// 幂等保护：同一节点只观察一次，进入视口即 unobserve，绝不在离开视口时重置状态
		const isLazy = img.getAttribute("loading") === "lazy";
		if (isLazy && observer) {
			if (img.dataset.r2Observed === "true") return;
			img.dataset.r2Observed = "true";
			observer.observe(img);
		} else {
			startTimeoutWatch(img);
		}
	});
}
