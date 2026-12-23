import { url } from "@/utils/url-utils";

/** 主图床（Cloudflare R2）前缀 */
export const R2_COVER_PREFIX = "https://img.aloha4537.top/article_cover/";

/** 本地兜底静态目录前缀（对应 public/images/covers/） */
export const LOCAL_COVER_PREFIX = "/images/covers/";

/** 会话级 R2 熔断标记键名 */
export const R2_UNAVAILABLE_SESSION_KEY = "r2_unavailable";

/** 会话级按文件名锁定最终可用 src 的缓存键名 */
export const R2_LOCKED_SRCS_SESSION_KEY = "r2_locked_srcs";

/** 默认超时回退阈值（毫秒） */
export const DEFAULT_IMAGE_FALLBACK_TIMEOUT_MS = 2000;

/** 与 R2 封面一一对应的本地公共壁纸文件名 */
const R2_MAPPED_ASSET_FILENAMES = new Set([
	"layout_cover.webp",
	"mobile_layout_cover.webp",
]);

/** 模块级内存决议缓存：filename -> 最终锁定可用地址（优先复用，禁止算回 R2） */
const resolvedSrcMap = new Map<string, string>();
let r2CircuitOpenCache: boolean | null = null;
let sessionHydrated = false;

export interface ResolvedImageFallback {
	/** 优先加载地址（已熔断或已锁定本地时直接返回本地地址，否则为 R2 URL） */
	primary: string;
	/** 本地兜底地址（/images/covers/<filename>，非 R2 资源为空字符串） */
	fallback: string;
	/** 提取出的规范文件名 */
	filename: string;
	/** 是否受 R2 优先 + 本地回退机制托管 */
	isR2: boolean;
}

function hydrateSessionCache(): void {
	if (sessionHydrated || typeof window === "undefined") return;
	sessionHydrated = true;
	try {
		r2CircuitOpenCache =
			sessionStorage.getItem(R2_UNAVAILABLE_SESSION_KEY) === "1";
		const raw = sessionStorage.getItem(R2_LOCKED_SRCS_SESSION_KEY);
		if (raw) {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object") {
				for (const [k, v] of Object.entries(parsed)) {
					if (typeof v === "string" && v) {
						resolvedSrcMap.set(k, v);
					}
				}
			}
		}
	} catch {
		r2CircuitOpenCache = false;
	}
}

function persistLockedSrcs(): void {
	if (typeof window === "undefined") return;
	try {
		const obj: Record<string, string> = {};
		resolvedSrcMap.forEach((v, k) => {
			obj[k] = v;
		});
		sessionStorage.setItem(R2_LOCKED_SRCS_SESSION_KEY, JSON.stringify(obj));
	} catch {
		// 隐私模式或存储受限时静默忽略
	}
}

/** 读取某个 filename 已锁定的最终可用 src（先查模块级 Map，再查 sessionStorage） */
export function getLockedImageSrc(filename: string): string | null {
	if (!filename) return null;
	hydrateSessionCache();
	return resolvedSrcMap.get(filename) ?? null;
}

/** 锁定某个 filename 的最终可用 src（写入模块级 Map + sessionStorage） */
export function lockImageSrc(filename: string, finalSrc: string): void {
	if (!filename || !finalSrc) return;
	hydrateSessionCache();
	if (resolvedSrcMap.get(filename) === finalSrc) return;
	resolvedSrcMap.set(filename, finalSrc);
	persistLockedSrcs();
}

/** 判断当前会话是否已触发 R2 熔断 */
export function isR2MarkedUnavailable(): boolean {
	if (typeof window === "undefined") return false;
	hydrateSessionCache();
	if (r2CircuitOpenCache === true) return true;
	try {
		if (sessionStorage.getItem(R2_UNAVAILABLE_SESSION_KEY) === "1") {
			r2CircuitOpenCache = true;
			return true;
		}
	} catch {
		// ignore
	}
	return false;
}

/** 触发当前会话 R2 熔断，后续请求直接跳过 R2 走本地 */
export function markR2Unavailable(): void {
	r2CircuitOpenCache = true;
	if (typeof window === "undefined") return;
	try {
		sessionStorage.setItem(R2_UNAVAILABLE_SESSION_KEY, "1");
	} catch {
		// 隐私模式或禁用 storage 时静默忽略
	}
	const ensureObserver = (
		window as unknown as { __fireflyEnsureR2Observer?: () => void }
	).__fireflyEnsureR2Observer;
	if (typeof ensureObserver === "function") {
		ensureObserver();
	}
}

/**
 * 统一解析图片路径为「主图床（R2）优先 + 本地 public/images/covers/ 兜底」
 *
 * 在客户端调用时会自动尊重会话级熔断与已锁定地址缓存，避免重新算回 R2。
 */
export function resolveImageFallback(src?: string | null): ResolvedImageFallback {
	if (!src || typeof src !== "string") {
		return { primary: "", fallback: "", filename: "", isR2: false };
	}

	const trimmed = src.trim();
	if (!trimmed) {
		return { primary: "", fallback: "", filename: "", isR2: false };
	}

	let filename = "";
	let r2Url = "";

	// 1. 直接配置为 R2 前缀 URL
	if (trimmed.startsWith(R2_COVER_PREFIX)) {
		filename = trimmed.slice(R2_COVER_PREFIX.length).split("?")[0].split("#")[0];
		r2Url = trimmed;
	} else {
		// 2. 配置为本地 /assets/images/<mapped> 壁纸路径
		const assetMatch = trimmed.match(/^\/assets\/images\/([^/?#]+)$/);
		if (assetMatch && R2_MAPPED_ASSET_FILENAMES.has(assetMatch[1])) {
			filename = assetMatch[1];
			r2Url = `${R2_COVER_PREFIX}${filename}`;
		} else {
			// 3. 配置为文章本地 ./images/article_cover_<filename> 路径
			const postCoverMatch = trimmed.match(
				/^(?:\.\/|\/)?images\/article_cover_([^/?#]+)$/,
			);
			if (postCoverMatch && postCoverMatch[1]) {
				filename = postCoverMatch[1];
				r2Url = `${R2_COVER_PREFIX}${filename}`;
			}
		}
	}

	if (filename && r2Url) {
		const fallback = url(`${LOCAL_COVER_PREFIX}${filename}`);
		// 客户端若已熔断或该文件名已锁定本地路径，直接复用锁定地址，禁止重新算回 R2
		if (typeof window !== "undefined") {
			const locked = getLockedImageSrc(filename);
			if (locked) {
				return { primary: locked, fallback, filename, isR2: true };
			}
			if (isR2MarkedUnavailable()) {
				lockImageSrc(filename, fallback);
				return { primary: fallback, fallback, filename, isR2: true };
			}
		}
		return { primary: r2Url, fallback, filename, isR2: true };
	}

	return {
		primary: trimmed,
		fallback: "",
		filename: "",
		isR2: false,
	};
}

function extractFilenameFromUrl(rawUrl: string): string {
	if (!rawUrl) return "";
	const clean = rawUrl.split("?")[0].split("#")[0];
	const parts = clean.split("/");
	return parts[parts.length - 1] || clean;
}

function getImageFilename(img: HTMLImageElement): string {
	return extractFilenameFromUrl(
		img.dataset.fallbackSrc || img.getAttribute("src") || "",
	);
}

function markImageReady(img: HTMLImageElement): void {
	img.dataset.r2Loaded = "true";
	img.style.opacity = "1";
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

/**
 * 将单张 <img>（以及其所在的 <picture> 内所有 <source>）无缝切换到本地兜底资源，
 * 并将最终可用地址锁定到模块级 Map + sessionStorage。
 * 触发熔断时会级联切换当前页其余所有待加载的 R2 图片，杜绝滑动时的连带超时重试。
 */
export function applyImageFallback(
	img: HTMLImageElement | null,
	triggerCircuitBreak = true,
): boolean {
	if (!img) return false;
	if (img.dataset.fallbackApplied === "true") return false;

	const fallbackSrc = img.dataset.fallbackSrc || "";
	if (!fallbackSrc) return false;

	clearImageTimer(img);
	lazyObserver?.unobserve(img);

	img.dataset.fallbackApplied = "true";
	img.onerror = null;

	const filename = getImageFilename(img);
	lockImageSrc(filename, fallbackSrc);

	// 若位于 <picture> 内，同步替换所有带 data-fallback-srcset 的 <source> 并锁定其文件名
	const picture = img.closest("picture");
	if (picture) {
		const sources = picture.querySelectorAll<HTMLSourceElement>(
			"source[data-fallback-srcset]",
		);
		sources.forEach((source) => {
			const fallbackSrcset = source.dataset.fallbackSrcset;
			if (fallbackSrcset) {
				lockImageSrc(extractFilenameFromUrl(fallbackSrcset), fallbackSrcset);
				if (source.srcset !== fallbackSrcset) {
					source.srcset = fallbackSrcset;
				}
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

	// 触发会话级熔断，并级联切换页面上所有尚未加载成功的 R2 图片（含屏外 lazy 图片），
	// 防止继续向下滑动时浏览器原生懒加载再次发起 R2 请求
	if (triggerCircuitBreak) {
		markR2Unavailable();
		fallbackAllPendingR2Images(document);
	}

	return true;
}

/** 将容器内所有尚未加载完成的 R2 图片直接切换为本地兜底，彻底消除连带重试 */
export function fallbackAllPendingR2Images(root: ParentNode = document): void {
	if (typeof window === "undefined") return;
	const pendingImages = root.querySelectorAll<HTMLImageElement>(
		'img[data-r2-image="true"][data-fallback-src]',
	);
	pendingImages.forEach((img) => {
		if (img.dataset.fallbackApplied === "true") return;
		if (img.dataset.r2Loaded === "true" && img.complete && img.naturalWidth > 0) {
			return;
		}
		applyImageFallback(img, false);
	});
}

function startTimeoutWatch(img: HTMLImageElement): void {
	if (img.dataset.fallbackApplied === "true") return;
	if (img.dataset.r2Loaded === "true") return;
	if (img.dataset.r2TimerStarted === "true") return;

	const filename = getImageFilename(img);
	const fallbackSrc = img.dataset.fallbackSrc || "";
	const lockedSrc = getLockedImageSrc(filename);

	// 已成功加载完成，锁定当前可用地址与 opacity: 1
	if (img.complete && img.naturalWidth > 0) {
		const finalSrc = img.currentSrc || img.getAttribute("src") || "";
		if (finalSrc) {
			lockImageSrc(filename, finalSrc);
		}
		markImageReady(img);
		return;
	}

	// 已加载完成但 naturalWidth === 0，说明已失败，立即回退并熔断
	if (img.complete && img.naturalWidth === 0) {
		applyImageFallback(img, true);
		return;
	}

	// 已熔断或该文件名已锁定为本地路径，直接切本地，零等待
	if (
		isR2MarkedUnavailable() ||
		(lockedSrc && fallbackSrc && lockedSrc === fallbackSrc)
	) {
		applyImageFallback(img, false);
		return;
	}

	img.dataset.r2TimerStarted = "true";
	const timeoutMs =
		Number(img.dataset.fallbackTimeout) || DEFAULT_IMAGE_FALLBACK_TIMEOUT_MS;

	const onLoad = () => {
		if (img.naturalWidth > 0) {
			clearImageTimer(img);
			const finalSrc = img.currentSrc || img.getAttribute("src") || "";
			if (finalSrc) {
				lockImageSrc(filename, finalSrc);
			}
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
		if (
			img.dataset.fallbackApplied === "true" ||
			img.dataset.r2Loaded === "true"
		) {
			return;
		}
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
					// 命中一次即 unobserve，离开视口绝不卸载、不清空 src、不重置回退状态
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
	hydrateSessionCache();

	const r2Images = root.querySelectorAll<HTMLImageElement>(
		'img[data-r2-image="true"][data-fallback-src]',
	);
	if (r2Images.length === 0) return;

	const circuitOpen = isR2MarkedUnavailable();
	const observer = getLazyObserver();

	r2Images.forEach((img) => {
		if (
			img.dataset.fallbackApplied === "true" ||
			img.dataset.r2Loaded === "true"
		) {
			return;
		}

		const filename = getImageFilename(img);
		const fallbackSrc = img.dataset.fallbackSrc || "";
		const lockedSrc = getLockedImageSrc(filename);

		// 会话内已熔断或该文件名已锁定本地路径：直接复用本地地址，无需等待
		if (
			circuitOpen ||
			(lockedSrc && fallbackSrc && lockedSrc === fallbackSrc)
		) {
			applyImageFallback(img, false);
			return;
		}

		// 若已失败，立即回退并触发熔断
		if (img.complete && img.naturalWidth === 0) {
			applyImageFallback(img, true);
			return;
		}

		// 若已成功加载，锁定地址与 opacity: 1，跳过后续观测
		if (img.complete && img.naturalWidth > 0) {
			const finalSrc = img.currentSrc || img.getAttribute("src") || "";
			if (finalSrc) {
				lockImageSrc(filename, finalSrc);
			}
			markImageReady(img);
			return;
		}

		// 幂等保护：同一节点只观察一次，进入视口即 unobserve，离开视口绝不重置状态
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
