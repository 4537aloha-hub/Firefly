import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

async function loadSharp() {
	try {
		return (await import("sharp")).default;
	} catch {
		const pnpmDir = path.join(rootDir, "node_modules", ".pnpm");
		const entries = fs.existsSync(pnpmDir) ? fs.readdirSync(pnpmDir) : [];
		const sharpDir = entries.find((name) => name.startsWith("sharp@"));
		if (!sharpDir) {
			throw new Error("未找到 sharp，请先运行 pnpm install");
		}
		const sharpEntry = path.join(
			pnpmDir,
			sharpDir,
			"node_modules",
			"sharp",
			"lib",
			"index.js",
		);
		return (await import(pathToFileURL(sharpEntry).href)).default;
	}
}

const sharp = await loadSharp();

const formatKB = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

async function atomicWrite(targetPath, buffer) {
	const tmpPath = `${targetPath}.tmp`;
	await fs.promises.writeFile(tmpPath, buffer);
	await fs.promises.rename(tmpPath, targetPath);
}

async function generateLqipDataUri(inputPath, width = 24, quality = 30) {
	const buf = await sharp(inputPath)
		.resize({ width, withoutEnlargement: true })
		.webp({ quality, effort: 6 })
		.toBuffer();
	return `data:image/webp;base64,${buf.toString("base64")}`;
}

async function optimizeTarget(spec) {
	const inputPath = path.join(rootDir, spec.file);
	if (!fs.existsSync(inputPath)) {
		console.log(`[SKIP] Missing: ${spec.file}`);
		return null;
	}

	const inputBuf = await fs.promises.readFile(inputPath);
	const beforeBytes = inputBuf.length;
	const meta = await sharp(inputBuf).metadata();

	let pipeline = sharp(inputBuf, { animated: false }).rotate();
	if (spec.resize) {
		pipeline = pipeline.resize({
			withoutEnlargement: true,
			...spec.resize,
		});
	}

	let outBuf;
	if (spec.format === "webp") {
		outBuf = await pipeline
			.webp({
				quality: spec.quality ?? 78,
				effort: spec.effort ?? 6,
				alphaQuality: spec.alphaQuality ?? 80,
			})
			.toBuffer();
	} else if (spec.format === "jpeg") {
		outBuf = await pipeline
			.jpeg({
				quality: spec.quality ?? 80,
				mozjpeg: true,
				progressive: true,
			})
			.toBuffer();
	} else if (spec.format === "png") {
		outBuf = await pipeline
			.png({
				compressionLevel: 9,
				palette: true,
				quality: spec.quality ?? 90,
			})
			.toBuffer();
	}

	const outMeta = await sharp(outBuf).metadata();
	const shouldReplace = spec.force || outBuf.length < beforeBytes;

	if (shouldReplace) {
		await atomicWrite(inputPath, outBuf);
	}

	let avifBytes = 0;
	if (spec.emitAvif) {
		const avifPath = inputPath.replace(/\.[^.]+$/, ".avif");
		let avifPipeline = sharp(inputBuf, { animated: false }).rotate();
		if (spec.resize) {
			avifPipeline = avifPipeline.resize({
				withoutEnlargement: true,
				...spec.resize,
			});
		}
		const avifBuf = await avifPipeline
			.avif({
				quality: spec.avifQuality ?? 52,
				effort: 5,
			})
			.toBuffer();
		await atomicWrite(avifPath, avifBuf);
		avifBytes = avifBuf.length;
	}

	let webpSiblingBytes = 0;
	if (spec.emitWebpSibling) {
		const webpPath = inputPath.replace(/\.[^.]+$/, ".webp");
		let webpPipeline = sharp(inputBuf, { animated: false }).rotate();
		if (spec.resize) {
			webpPipeline = webpPipeline.resize({
				withoutEnlargement: true,
				...spec.resize,
			});
		}
		const webpBuf = await webpPipeline
			.webp({
				quality: spec.webpQuality ?? 85,
				effort: 6,
				alphaQuality: 90,
			})
			.toBuffer();
		await atomicWrite(webpPath, webpBuf);
		webpSiblingBytes = webpBuf.length;
	}

	const finalBytes = shouldReplace ? outBuf.length : beforeBytes;
	const ratio = (((beforeBytes - finalBytes) / beforeBytes) * 100).toFixed(1);
	console.log(
		`[OK] ${spec.file}: ${meta.format}(${meta.width}x${meta.height}) ${formatKB(beforeBytes)} -> ${outMeta.format}(${outMeta.width}x${outMeta.height}) ${formatKB(finalBytes)} (-${ratio}%)` +
			(avifBytes ? ` | +AVIF ${formatKB(avifBytes)}` : "") +
			(webpSiblingBytes ? ` | +WebP ${formatKB(webpSiblingBytes)}` : ""),
	);

	return {
		file: spec.file,
		beforeBytes,
		afterBytes: finalBytes,
		avifBytes,
	};
}

async function main() {
	const targets = [
		// 首屏关键横幅图（桌面 + 移动）
		{
			file: "public/assets/images/d1.webp",
			format: "webp",
			resize: { width: 1920 },
			quality: 76,
			effort: 6,
			emitAvif: true,
			avifQuality: 50,
			force: true,
		},
		{
			file: "public/assets/images/m1.webp",
			format: "webp",
			resize: { width: 1080 },
			quality: 75,
			effort: 6,
			emitAvif: true,
			avifQuality: 48,
			force: true,
		},
		// 侧边栏头像
		{
			file: "public/assets/images/avatar.webp",
			format: "webp",
			resize: { width: 512, height: 512, fit: "cover", position: "center" },
			quality: 80,
			effort: 6,
			emitAvif: true,
			avifQuality: 55,
			force: true,
		},
		// 备用封面图
		{
			file: "public/assets/images/cover.webp",
			format: "webp",
			resize: { width: 1000 },
			quality: 76,
			effort: 6,
			force: true,
		},
		// 导航栏 Logo / Favicon（保留 PNG 透明通道并生成 WebP）
		{
			file: "public/assets/images/logo_shiroha.png",
			format: "png",
			resize: { height: 128 },
			quality: 90,
			emitWebpSibling: true,
			webpQuality: 85,
		},
		// 音乐播放器封面
		{
			file: "public/assets/music/cover/summerpockets.jpg",
			format: "jpeg",
			resize: { width: 256, height: 256, fit: "cover" },
			quality: 80,
		},
		// 友链头像
		{
			file: "public/assets/images/friend_avatar/fll skx博客友链头像.jpg",
			format: "jpeg",
			resize: { width: 256, height: 256, fit: "cover" },
			quality: 80,
		},
		// 文章配图与封面
		{
			file: "src/content/posts/images/2026-1-31项目截图.webp",
			format: "webp",
			resize: { width: 1600 },
			quality: 82,
			force: true,
		},
		{
			file: "src/content/posts/images/Node.js学习cover.webp",
			format: "webp",
			resize: { width: 1280 },
			quality: 80,
			force: true,
		},
		{
			file: "src/content/posts/images/HelloWorld_cover.webp",
			format: "webp",
			resize: { width: 1280 },
			quality: 78,
			force: true,
		},
		{
			file: "src/content/posts/images/Session的工作原理.webp",
			format: "webp",
			resize: { width: 1400 },
			quality: 82,
			force: true,
		},
		{
			file: "src/content/posts/images/JWT的工作原理.webp",
			format: "webp",
			resize: { width: 1400 },
			quality: 82,
			force: true,
		},
		{
			file: "src/content/posts/images/中间件的处理流程.webp",
			format: "webp",
			resize: { width: 1280 },
			quality: 82,
			force: true,
		},
		{
			file: "src/content/posts/images/前端知识点总结.webp",
			format: "webp",
			resize: { width: 1280 },
			quality: 78,
			force: true,
		},
		{
			file: "src/content/posts/images/模块系统.webp",
			format: "webp",
			resize: { width: 1280 },
			quality: 82,
			force: true,
		},
	];

	let totalBefore = 0;
	let totalAfter = 0;
	for (const spec of targets) {
		const res = await optimizeTarget(spec);
		if (res) {
			totalBefore += res.beforeBytes;
			totalAfter += res.afterBytes;
		}
	}

	console.log(
		`\nTOTAL: ${formatKB(totalBefore)} -> ${formatKB(totalAfter)} (-${(((totalBefore - totalAfter) / totalBefore) * 100).toFixed(1)}%)`,
	);

	// 生成首屏关键图像的极小 LQIP 占位图（inline Data URI，零额外网络请求）
	const lqipDesktop = await generateLqipDataUri(
		path.join(rootDir, "public/assets/images/d1.webp"),
		24,
		28,
	);
	const lqipMobile = await generateLqipDataUri(
		path.join(rootDir, "public/assets/images/m1.webp"),
		20,
		28,
	);
	const lqipAvatar = await generateLqipDataUri(
		path.join(rootDir, "public/assets/images/avatar.webp"),
		16,
		32,
	);

	const lqipFile = path.join(rootDir, "src/constants/lqip.ts");
	const lqipContent = `// 由 scripts/optimize-images.mjs 自动生成，用于首屏 LQIP 占位（零额外网络请求）
export const LQIP_PLACEHOLDERS = {
	bannerDesktop:
		"${lqipDesktop}",
	bannerMobile:
		"${lqipMobile}",
	avatar:
		"${lqipAvatar}",
} as const;
`;
	await fs.promises.writeFile(lqipFile, lqipContent, "utf8");
	console.log(
		`[OK] Generated src/constants/lqip.ts (desktop=${lqipDesktop.length}B, mobile=${lqipMobile.length}B, avatar=${lqipAvatar.length}B)`,
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
