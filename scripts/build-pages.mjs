#!/usr/bin/env node
/**
 * 生成可发布到 GitHub Pages 的纯静态站点（输出到 dist/）。
 *
 * GitHub Pages 不能运行 Node.js 后端，因此构建时会：
 *   1. 复制 public/ 里的页面与脚本；
 *   2. 把 data/ 题库、课程元数据与 OpenAPI 描述内嵌为 assets/quiz-data.js；
 *   3. 在 index.html 中先加载 quiz-data.js 与 quiz-local-api.js，再加载 app.js；
 *   4. 输出 openapi.json 与 .nojekyll。
 *
 * Node.js 服务（server.mjs）仍然从 public/ 与 data/ 读取原始文件，不受构建产物影响。
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createQuizApp } from "../server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT_DIR = path.join(ROOT, "dist");
const APP_SCRIPT_TAG = '<script src="assets/app.js" defer></script>';
const LOCAL_SCRIPT_TAGS = [
  '<script src="assets/quiz-data.js" defer></script>',
  '<script src="assets/quiz-local-api.js" defer></script>',
  APP_SCRIPT_TAG
].join("\n  ");

/**
 * @param {{ outDir?: string }} [options]
 * @returns {Promise<{ outDir: string, files: number, dataBytes: number }>}
 */
export async function buildPages(options = {}) {
  const outDir = path.resolve(options.outDir || DEFAULT_OUT_DIR);
  if (outDir === ROOT || ROOT.startsWith(`${outDir}${path.sep}`) || outDir === path.dirname(ROOT)) {
    throw new Error(`拒绝把 ${outDir} 当作构建输出目录，请使用项目内的 dist/ 或独立的临时目录`);
  }

  const { bank, meta } = await createQuizApp();
  const openapi = JSON.parse(await readFile(path.join(ROOT, "docs", "openapi.json"), "utf8"));

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await cp(path.join(ROOT, "public"), outDir, { recursive: true });
  await cp(path.join(ROOT, "docs", "openapi.json"), path.join(outDir, "openapi.json"));

  const bundle = {
    meta,
    course: bank.course,
    review: bank.review,
    questions: bank.questions,
    openapi
  };
  const serialized = JSON.stringify(bundle)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
    .replace(/<\//g, "<\\/");
  const dataScript = [
    "/* 由 scripts/build-pages.mjs 自动生成，请勿手工编辑。 */",
    "/* GitHub Pages 在线版把题库内嵌到浏览器，不需要 Node.js 后端。 */",
    `window.__XINGHUO_QUIZ_DATA__ = ${serialized};`,
    ""
  ].join("\n");
  await writeFile(path.join(outDir, "assets", "quiz-data.js"), dataScript, "utf8");

  const indexPath = path.join(outDir, "index.html");
  const indexHtml = await readFile(indexPath, "utf8");
  if (!indexHtml.includes(APP_SCRIPT_TAG)) {
    throw new Error("public/index.html 中找不到 app.js 的脚本标签，无法注入本地题库脚本");
  }
  if (!indexHtml.includes("assets/quiz-data.js")) {
    await writeFile(indexPath, indexHtml.replace(APP_SCRIPT_TAG, LOCAL_SCRIPT_TAGS), "utf8");
  }
  await writeFile(path.join(outDir, ".nojekyll"), "", "utf8");

  return { outDir, files: bank.questions.length, dataBytes: Buffer.byteLength(dataScript, "utf8") };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const result = await buildPages();
    console.log(`✅ GitHub Pages 静态站点已生成：${result.outDir}`);
    console.log(`   已内嵌 ${result.files} 道习题（题库脚本 ${(result.dataBytes / 1024).toFixed(1)} KB）。`);
    console.log("   将 dist/ 交给 GitHub Actions 的 upload-pages-artifact 即可发布。");
  } catch (error) {
    console.error("GitHub Pages 构建失败：", error.message || error);
    process.exitCode = 1;
  }
}
