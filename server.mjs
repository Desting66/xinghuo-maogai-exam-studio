#!/usr/bin/env node
/**
 * 星火研习室 · 毛泽东思想和中国特色社会主义理论体系概论习题 API
 * 零依赖 Node.js 服务：静态站点 + REST 习题接口 + 随机组卷 + 服务端判分
 */
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.join(ROOT, "public");
const DEFAULT_DATA_DIR = path.join(ROOT, "data");
const DEFAULT_OPENAPI = path.join(ROOT, "docs", "openapi.json");
const DEFAULT_PORT = Number(process.env.PORT || 4173);
const API_VERSION = "1.0.0";
const EXAM_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EXAMS = 600;
const MAX_BODY_BYTES = 1024 * 1024;

const TYPE_ORDER = { single: 0, multi: 1, judge: 2 };
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/* ------------------------------ 通用工具 ------------------------------ */

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clampInteger(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function parseCsv(value) {
  if (!value) return [];
  return [...new Set(String(value).split(",").map((item) => item.trim()).filter(Boolean))];
}

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function hashSeed(input) {
  const text = String(input);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, rng = Math.random) {
  const array = items.slice();
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function sample(items, count, rng = Math.random) {
  if (count > items.length) {
    throw new Error(`题库数量不足：需要 ${count} 道，现有 ${items.length} 道`);
  }
  return shuffle(items, rng).slice(0, count);
}

/**
 * 将接口传入的作答统一为升序下标数组。
 * 支持 [0,2]、["A","C"]、"A,C"、"1,3" 等学习工具中常见写法。
 */
function normalizeSelection(raw, optionCount) {
  const parts = [];
  const pushValue = (value) => {
    if (value === null || value === undefined || value === "") return;
    if (Array.isArray(value)) {
      value.forEach(pushValue);
      return;
    }
    if (typeof value === "string") {
      const tokens = value.split(/[\s,，;；]+/).filter(Boolean);
      tokens.forEach((token) => {
        if (/^[A-Za-z]$/.test(token)) {
          parts.push(token.toUpperCase().charCodeAt(0) - 65);
        } else if (/^\d+$/.test(token)) {
          // 数字统一视为 0 起始的选项下标；选项字母才是 1 起始的自然写法。
          parts.push(Number(token));
        }
      });
      return;
    }
    if (typeof value === "number" && Number.isInteger(value)) {
      parts.push(value);
    }
  };
  pushValue(raw);
  return [...new Set(parts)]
    .filter((value) => Number.isInteger(value) && value >= 0 && value < optionCount)
    .sort((a, b) => a - b);
}

function isExactAnswer(selected, answer) {
  if (!selected.length || selected.length !== answer.length) return false;
  return selected.every((value, index) => value === answer[index]);
}

function typeById(course, typeId) {
  return course.types.find((type) => type.id === typeId);
}

function toPublicQuestion(question, includeAnswer = true) {
  const base = {
    id: question.id,
    chapter: question.chapter,
    type: question.type,
    stem: question.stem,
    options: question.options.slice(),
    source: question.source,
    tag: question.tag
  };
  if (includeAnswer) {
    base.answer = question.answer.slice();
    base.explanation = question.explanation;
  }
  return base;
}

function buildQuestionResult(question, rawSelected) {
  const selected = normalizeSelection(rawSelected, question.options.length);
  return {
    questionId: question.id,
    chapter: question.chapter,
    type: question.type,
    stem: question.stem,
    options: question.options.slice(),
    selected,
    answer: question.answer.slice(),
    correct: isExactAnswer(selected, question.answer),
    explanation: question.explanation,
    source: question.source,
    tag: question.tag
  };
}

/* ------------------------------ 数据加载与校验 ------------------------------ */

export async function loadBank(dataDir = DEFAULT_DATA_DIR) {
  const course = JSON.parse(await readFile(path.join(dataDir, "course.json"), "utf8"));
  const review = JSON.parse(await readFile(path.join(dataDir, "review.json"), "utf8"));
  const questionDir = path.join(dataDir, "questions");
  const files = (await readdir(questionDir)).filter((name) => name.endsWith(".json")).sort();
  const questions = [];
  for (const fileName of files) {
    const group = JSON.parse(await readFile(path.join(questionDir, fileName), "utf8"));
    if (!Array.isArray(group)) throw new Error(`${fileName} 必须是题目数组`);
    questions.push(...group);
  }

  const errors = [];
  const chapterIds = new Set(course.chapters.map((chapter) => chapter.id));
  const typeIds = new Set(course.types.map((type) => type.id));
  const seenIds = new Set();

  for (const question of questions) {
    const where = question?.id || "(缺少 id)";
    if (!question?.id || seenIds.has(question.id)) errors.push(`${where}: id 缺失或重复`);
    seenIds.add(question?.id);
    if (!chapterIds.has(question.chapter)) errors.push(`${where}: 未知章节 ${question.chapter}`);
    if (!typeIds.has(question.type)) errors.push(`${where}: 未知题型 ${question.type}`);
    if (!Array.isArray(question.options) || question.options.length < 2 || question.options.length > 6) {
      errors.push(`${where}: options 必须为 2–6 项`);
    }
    if (!Array.isArray(question.answer) || question.answer.length === 0) {
      errors.push(`${where}: answer 不能为空`);
    } else {
      if (question.answer.some((index) => !Number.isInteger(index) || index < 0 || index >= question.options.length)) {
        errors.push(`${where}: answer 下标越界`);
      }
      if (new Set(question.answer).size !== question.answer.length) errors.push(`${where}: answer 有重复下标`);
      if (question.type === "single" && question.answer.length !== 1) errors.push(`${where}: 单选题必须恰有一个答案`);
      if (question.type === "multi" && question.answer.length < 2) errors.push(`${where}: 多选题至少需要两个答案`);
      if (question.type === "judge" && question.answer.length !== 1) errors.push(`${where}: 判断题必须恰有一个答案`);
    }
    for (const field of ["stem", "explanation", "source", "tag"]) {
      if (!question[field] || typeof question[field] !== "string") errors.push(`${where}: 缺少 ${field}`);
    }
  }

  const chapterOrder = new Map(course.chapters.map((chapter, index) => [chapter.id, index]));
  questions.sort((a, b) => {
    const chapterDiff = (chapterOrder.get(a.chapter) ?? 99) - (chapterOrder.get(b.chapter) ?? 99);
    if (chapterDiff) return chapterDiff;
    const typeDiff = (TYPE_ORDER[a.type] ?? 99) - (TYPE_ORDER[b.type] ?? 99);
    if (typeDiff) return typeDiff;
    return a.id.localeCompare(b.id);
  });

  const bankByChapter = new Map();
  const bankByChapterType = new Map();
  for (const chapter of course.chapters) {
    const chapterQuestions = questions.filter((question) => question.chapter === chapter.id);
    bankByChapter.set(chapter.id, chapterQuestions);
    for (const type of course.types) {
      bankByChapterType.set(
        `${chapter.id}:${type.id}`,
        chapterQuestions.filter((question) => question.type === type.id)
      );
    }
  }

  let blueprintTotal = 0;
  let blueprintScore = 0;
  let weightTotal = 0;
  for (const chapter of course.chapters) {
    weightTotal += Number(chapter.weight) || 0;
    for (const type of course.types) {
      const need = Number(chapter.blueprint?.[type.id] || 0);
      blueprintTotal += need;
      blueprintScore += need * type.points;
      const available = bankByChapterType.get(`${chapter.id}:${type.id}`).length;
      if (available < need) {
        errors.push(`${chapter.label} ${type.name}: 题库只有 ${available} 道，蓝图需要 ${need} 道`);
      }
    }
  }
  if (blueprintTotal !== course.exam.questionCount) {
    errors.push(`蓝图题量 ${blueprintTotal} 与考试题量 ${course.exam.questionCount} 不一致`);
  }
  if (blueprintScore !== course.exam.totalScore) {
    errors.push(`蓝图分值 ${blueprintScore} 与考试总分 ${course.exam.totalScore} 不一致`);
  }
  if (weightTotal !== 100) errors.push(`章节权重合计应为 100，目前为 ${weightTotal}`);
  if (!Array.isArray(review.modules) || review.modules.length !== course.chapters.length) {
    errors.push("考点速览的模块数与课程章节数不一致");
  }
  if (errors.length) throw new Error(`题库数据校验失败：\n- ${errors.join("\n- ")}`);

  return {
    course,
    review,
    questions,
    byId: new Map(questions.map((question) => [question.id, question])),
    byChapter: bankByChapter,
    byChapterType: bankByChapterType
  };
}

/* ------------------------------ 组卷与判分 ------------------------------ */

function buildExam(bank, seed) {
  const rng = seed !== undefined && seed !== null && seed !== "" ? mulberry32(hashSeed(seed)) : Math.random;
  const chosen = [];
  const byType = new Map();

  for (const type of bank.course.types) {
    const typeQuestions = [];
    for (const chapter of bank.course.chapters) {
      const need = Number(chapter.blueprint?.[type.id] || 0);
      if (!need) continue;
      const pool = bank.byChapterType.get(`${chapter.id}:${type.id}`) || [];
      typeQuestions.push(...sample(pool, need, rng));
    }
    const ordered = shuffle(typeQuestions, rng);
    byType.set(type.id, ordered);
    chosen.push(...ordered);
  }

  let number = 0;
  const questions = [];
  const sections = [];
  for (const type of bank.course.types) {
    const startNumber = number + 1;
    const items = byType.get(type.id) || [];
    for (const question of items) {
      number += 1;
      questions.push({
        number,
        points: type.points,
        ...toPublicQuestion(question, false)
      });
    }
    if (items.length) {
      sections.push({
        id: type.id,
        name: type.name,
        short: type.short,
        rule: type.rule,
        points: type.points,
        count: items.length,
        from: startNumber,
        to: number
      });
    }
  }

  const now = Date.now();
  return {
    id: `exam_${now.toString(36)}_${crypto.randomBytes(5).toString("hex")}`,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + EXAM_TTL_MS).toISOString(),
    settings: {
      name: bank.course.exam.name,
      questionCount: bank.course.exam.questionCount,
      totalScore: bank.course.exam.totalScore,
      suggestedMinutes: bank.course.exam.suggestedMinutes,
      passScore: bank.course.exam.passScore
    },
    sections,
    questions
  };
}

function gradeExam(bank, examRecord, body) {
  const answers = body && typeof body.answers === "object" && body.answers !== null ? body.answers : {};
  const results = [];
  const typeStats = new Map();
  const chapterStats = new Map();
  let score = 0;
  let totalScore = 0;
  let correctCount = 0;
  let answeredCount = 0;

  for (const questionId of examRecord.questionIds) {
    const question = bank.byId.get(questionId);
    const raw = Object.prototype.hasOwnProperty.call(answers, questionId) ? answers[questionId] : [];
    const selected = normalizeSelection(raw, question.options.length);
    const correct = isExactAnswer(selected, question.answer);
    const points = typeById(bank.course, question.type).points;
    const awarded = correct ? points : 0;
    totalScore += points;
    score += awarded;
    if (selected.length) answeredCount += 1;
    if (correct) correctCount += 1;
    results.push({
      questionId,
      chapter: question.chapter,
      type: question.type,
      number: examRecord.numberByQuestion.get(questionId),
      stem: question.stem,
      options: question.options.slice(),
      selected,
      answer: question.answer.slice(),
      correct,
      points,
      awarded,
      explanation: question.explanation,
      source: question.source,
      tag: question.tag
    });

    if (!typeStats.has(question.type)) {
      typeStats.set(question.type, { id: question.type, total: 0, correct: 0, score: 0, maxScore: 0 });
    }
    const ts = typeStats.get(question.type);
    ts.total += 1;
    ts.correct += correct ? 1 : 0;
    ts.score += awarded;
    ts.maxScore += points;

    if (!chapterStats.has(question.chapter)) {
      chapterStats.set(question.chapter, { id: question.chapter, total: 0, correct: 0, score: 0, maxScore: 0 });
    }
    const cs = chapterStats.get(question.chapter);
    cs.total += 1;
    cs.correct += correct ? 1 : 0;
    cs.score += awarded;
    cs.maxScore += points;
  }

  results.sort((a, b) => a.number - b.number);
  const typeOrder = new Map(bank.course.types.map((type, index) => [type.id, index]));
  const chapterOrder = new Map(bank.course.chapters.map((chapter, index) => [chapter.id, index]));
  const now = Date.now();

  let durationSeconds = Number(body?.durationSeconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) {
    durationSeconds = Math.round((now - Date.parse(examRecord.createdAt)) / 1000);
  }
  durationSeconds = Math.round(Math.min(24 * 60 * 60, Math.max(0, durationSeconds)));

  return {
    examId: examRecord.id,
    submittedAt: new Date(now).toISOString(),
    durationSeconds,
    score,
    totalScore,
    questionCount: results.length,
    answeredCount,
    blankCount: results.length - answeredCount,
    correctCount,
    accuracy: results.length ? round((correctCount / results.length) * 100, 1) : 0,
    passed: score >= Number(bank.course.exam.passScore || 60),
    typeStats: [...typeStats.values()].sort((a, b) => typeOrder.get(a.id) - typeOrder.get(b.id)),
    chapterStats: [...chapterStats.values()].sort((a, b) => chapterOrder.get(a.id) - chapterOrder.get(b.id)),
    results
  };
}

/* ------------------------------ 响应与请求工具 ------------------------------ */

function commonHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin"
  };
}

function sendJson(res, status, payload) {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.writeHead(status, {
    ...commonHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function sendText(res, status, text, extraHeaders = {}) {
  res.writeHead(status, {
    ...commonHeaders(),
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    ...extraHeaders
  });
  res.end(text);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "PAYLOAD_TOO_LARGE", "请求体不能超过 1MB");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "INVALID_JSON", "请求体不是合法的 JSON");
  }
}

/* ------------------------------ 主应用 ------------------------------ */

export async function createQuizApp(options = {}) {
  const publicDir = options.publicDir || DEFAULT_PUBLIC_DIR;
  const dataDir = options.dataDir || DEFAULT_DATA_DIR;
  const openapiPath = options.openapiPath || DEFAULT_OPENAPI;
  const bank = await loadBank(dataDir);
  const startedAt = Date.now();
  const exams = new Map();
  const results = new Map();

  const meta = (() => {
    const chapters = bank.course.chapters.map((chapter) => {
      const bankCounts = {};
      for (const type of bank.course.types) {
        bankCounts[type.id] = bank.questions.filter(
          (question) => question.chapter === chapter.id && question.type === type.id
        ).length;
      }
      return {
        id: chapter.id,
        label: chapter.label,
        short: chapter.short,
        title: chapter.title,
        summary: chapter.summary,
        weight: chapter.weight,
        accent: chapter.accent,
        blueprint: { ...chapter.blueprint },
        blueprintTotal: Object.values(chapter.blueprint).reduce((sum, value) => sum + Number(value), 0),
        bankCounts,
        bankTotal: Object.values(bankCounts).reduce((sum, value) => sum + value, 0)
      };
    });
    return {
      name: "星火研习室习题 API",
      version: API_VERSION,
      storageKey: bank.course.storageKey,
      course: bank.course.course,
      types: bank.course.types,
      exam: bank.course.exam,
      chapters,
      stats: {
        questionCount: bank.questions.length,
        chapterCount: chapters.length,
        examQuestionCount: bank.course.exam.questionCount,
        totalScore: bank.course.exam.totalScore,
        byType: Object.fromEntries(
          bank.course.types.map((type) => [type.id, bank.questions.filter((q) => q.type === type.id).length])
        ),
        byChapter: Object.fromEntries(chapters.map((chapter) => [chapter.id, chapter.bankTotal]))
      }
    };
  })();

  function cleanupExams() {
    const now = Date.now();
    for (const [id, record] of exams) {
      if (record.expiresAtMs <= now) {
        exams.delete(id);
        results.delete(id);
      }
    }
    while (exams.size > MAX_EXAMS) {
      const oldest = exams.keys().next().value;
      exams.delete(oldest);
      results.delete(oldest);
    }
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      sendText(res, 405, "Method Not Allowed");
      return;
    }
    let relativePath;
    if (pathname === "/" || pathname === "/index.html") {
      relativePath = "index.html";
    } else if (pathname === "/favicon.svg") {
      relativePath = "favicon.svg";
    } else if (pathname.startsWith("/assets/")) {
      relativePath = pathname.slice(1);
    } else {
      sendText(res, 404, "Not Found");
      return;
    }

    const filePath = path.resolve(publicDir, relativePath);
    const resolvedRoot = path.resolve(publicDir);
    if (filePath !== resolvedRoot && !filePath.startsWith(`${resolvedRoot}${path.sep}`)) {
      sendText(res, 403, "Forbidden");
      return;
    }

    try {
      const info = await stat(filePath);
      if (!info.isFile()) throw new Error("not a file");
      const data = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Content-Length": data.length,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      if (req.method === "HEAD") res.end();
      else res.end(data);
    } catch {
      sendText(res, 404, "Not Found");
    }
  }

  async function handleApi(req, res, url) {
    const pathname = url.pathname;
    const method = req.method || "GET";

    if (pathname === "/api" && method === "GET") {
      sendJson(res, 200, {
        data: {
          name: "星火研习室习题 API",
          version: API_VERSION,
          course: bank.course.course.title,
          documentation: "/#/api",
          openapi: "/openapi.json",
          endpoints: [
            "GET /api/health",
            "GET /api/meta",
            "GET /api/questions",
            "GET /api/questions/:id",
            "POST /api/grade",
            "POST /api/exams",
            "GET /api/exams/:id",
            "POST /api/exams/:id/submit"
          ]
        }
      });
      return;
    }

    if (pathname === "/api/health" && method === "GET") {
      sendJson(res, 200, {
        data: {
          status: "ok",
          service: "xinghuo-maogai-api",
          version: API_VERSION,
          course: bank.course.course.title,
          questionCount: bank.questions.length,
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
          time: new Date().toISOString()
        }
      });
      return;
    }

    if (pathname === "/api/meta" && method === "GET") {
      sendJson(res, 200, { data: meta });
      return;
    }

    if (pathname === "/api/chapters" && method === "GET") {
      sendJson(res, 200, { data: meta.chapters });
      return;
    }

    if (pathname === "/api/review" && method === "GET") {
      sendJson(res, 200, { data: bank.review });
      return;
    }

    if (pathname === "/api/openapi.json" && method === "GET") {
      try {
        const spec = JSON.parse(await readFile(openapiPath, "utf8"));
        sendJson(res, 200, spec);
      } catch {
        throw new HttpError(404, "OPENAPI_NOT_FOUND", "OpenAPI 描述文件尚未生成");
      }
      return;
    }

    if (pathname === "/openapi.json" && method === "GET") {
      try {
        const spec = JSON.parse(await readFile(openapiPath, "utf8"));
        sendJson(res, 200, spec);
      } catch {
        throw new HttpError(404, "OPENAPI_NOT_FOUND", "OpenAPI 描述文件尚未生成");
      }
      return;
    }

    if (pathname === "/api/questions") {
      if (method !== "GET") {
        res.setHeader("Allow", "GET");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
      }
      const typeIds = new Set(bank.course.types.map((type) => type.id));
      const chapterIds = new Set(bank.course.chapters.map((chapter) => chapter.id));
      const requestedTypes = parseCsv(url.searchParams.get("type") || url.searchParams.get("types"));
      const requestedChapters = parseCsv(url.searchParams.get("chapter") || url.searchParams.get("chapters"));
      const requestedIds = parseCsv(url.searchParams.get("ids"));
      const badTypes = requestedTypes.filter((type) => !typeIds.has(type));
      const badChapters = requestedChapters.filter((chapter) => !chapterIds.has(chapter));
      const badIds = requestedIds.filter((id) => !bank.byId.has(id));
      if (badTypes.length) throw new HttpError(400, "UNKNOWN_TYPE", `未知题型：${badTypes.join("、")}`);
      if (badChapters.length) throw new HttpError(400, "UNKNOWN_CHAPTER", `未知章节：${badChapters.join("、")}`);
      if (badIds.length) throw new HttpError(400, "UNKNOWN_QUESTION", `未知题目：${badIds.join("、")}`);

      const keyword = (url.searchParams.get("q") || "").trim().toLowerCase();
      let list = bank.questions.filter((question) => {
        if (requestedIds.length && !requestedIds.includes(question.id)) return false;
        if (requestedTypes.length && !requestedTypes.includes(question.type)) return false;
        if (requestedChapters.length && !requestedChapters.includes(question.chapter)) return false;
        if (keyword) {
          const haystack = `${question.stem} ${question.options.join(" ")} ${question.tag} ${question.source}`.toLowerCase();
          if (!haystack.includes(keyword)) return false;
        }
        return true;
      });

      const totalBefore = list.length;
      const offset = clampInteger(url.searchParams.get("offset"), 0, 100000, 0);
      const limit = clampInteger(url.searchParams.get("limit"), 1, 200, 20);
      const random = parseBoolean(url.searchParams.get("random"), false);
      const seedParam = url.searchParams.get("seed");
      if (random) list = shuffle(list, seedParam !== null && seedParam !== "" ? mulberry32(hashSeed(seedParam)) : Math.random);

      const slice = list.slice(offset, offset + limit);
      const includeAnswer = parseBoolean(url.searchParams.get("includeAnswer"), true);
      const data = slice.map((question) => toPublicQuestion(question, includeAnswer));
      sendJson(res, 200, {
        data,
        pagination: {
          total: totalBefore,
          limit,
          offset,
          returned: data.length,
          remaining: Math.max(0, totalBefore - offset - data.length),
          random,
          includeAnswer
        }
      });
      return;
    }

    const questionMatch = pathname.match(/^\/api\/questions\/([^/]+)$/);
    if (questionMatch) {
      if (method !== "GET") {
        res.setHeader("Allow", "GET");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
      }
      const id = decodeURIComponent(questionMatch[1]);
      const question = bank.byId.get(id);
      if (!question) throw new HttpError(404, "QUESTION_NOT_FOUND", `未找到题目 ${id}`);
      const includeAnswer = parseBoolean(url.searchParams.get("includeAnswer"), true);
      sendJson(res, 200, { data: toPublicQuestion(question, includeAnswer) });
      return;
    }

    if (pathname === "/api/grade") {
      if (method !== "POST") {
        res.setHeader("Allow", "POST");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "该接口只支持 POST 请求");
      }
      const body = await readJsonBody(req);
      let rawItems = Array.isArray(body.items) ? body.items : [];
      if (!rawItems.length && body.questionId) rawItems = [{ questionId: body.questionId, selected: body.selected }];
      if (!rawItems.length) throw new HttpError(400, "EMPTY_ITEMS", "请通过 items 提交至少一道题的作答");
      if (rawItems.length > 200) throw new HttpError(400, "TOO_MANY_ITEMS", "一次最多判定 200 道题");

      const items = [];
      let score = 0;
      let maxScore = 0;
      let correctCount = 0;
      let answeredCount = 0;
      for (const rawItem of rawItems) {
        const questionId = rawItem?.questionId ?? rawItem?.id;
        if (!questionId) throw new HttpError(400, "MISSING_QUESTION_ID", "items 中的每一项都必须包含 questionId");
        const question = bank.byId.get(String(questionId));
        if (!question) throw new HttpError(404, "QUESTION_NOT_FOUND", `未找到题目 ${questionId}`);
        const result = buildQuestionResult(question, rawItem.selected);
        const points = typeById(bank.course, question.type).points;
        items.push({
          ...result,
          points,
          awarded: result.correct ? points : 0
        });
        score += result.correct ? points : 0;
        maxScore += points;
        correctCount += result.correct ? 1 : 0;
        answeredCount += result.selected.length ? 1 : 0;
      }

      sendJson(res, 200, {
        data: {
          total: items.length,
          answeredCount,
          correctCount,
          accuracy: items.length ? round((correctCount / items.length) * 100, 1) : 0,
          score,
          maxScore,
          items
        }
      });
      return;
    }

    if (pathname === "/api/exams") {
      if (method !== "POST") {
        res.setHeader("Allow", "POST");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "该接口只支持 POST 请求");
      }
      const body = await readJsonBody(req);
      cleanupExams();
      const exam = buildExam(bank, body?.seed);
      const record = {
        id: exam.id,
        createdAt: exam.createdAt,
        expiresAtMs: Date.parse(exam.expiresAt),
        questionIds: exam.questions.map((question) => question.id),
        numberByQuestion: new Map(exam.questions.map((question) => [question.id, question.number]))
      };
      exams.set(exam.id, record);
      sendJson(res, 201, { data: exam });
      return;
    }

    const examResultMatch = pathname.match(/^\/api\/exams\/([^/]+)\/result$/);
    if (examResultMatch) {
      if (method !== "GET") {
        res.setHeader("Allow", "GET");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
      }
      cleanupExams();
      const id = decodeURIComponent(examResultMatch[1]);
      const result = results.get(id);
      if (!result) throw new HttpError(404, "RESULT_NOT_FOUND", "该试卷尚未提交或结果已过期");
      sendJson(res, 200, { data: result });
      return;
    }

    const examSubmitMatch = pathname.match(/^\/api\/exams\/([^/]+)\/submit$/);
    if (examSubmitMatch) {
      if (method !== "POST") {
        res.setHeader("Allow", "POST");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "该接口只支持 POST 请求");
      }
      const id = decodeURIComponent(examSubmitMatch[1]);
      cleanupExams();
      const record = exams.get(id);
      if (!record) throw new HttpError(404, "EXAM_NOT_FOUND", "试卷不存在或已过期，请重新组卷");
      const body = await readJsonBody(req);
      const result = gradeExam(bank, record, body);
      results.set(id, result);
      sendJson(res, 200, { data: result });
      return;
    }

    const examMatch = pathname.match(/^\/api\/exams\/([^/]+)$/);
    if (examMatch) {
      if (method !== "GET") {
        res.setHeader("Allow", "GET");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
      }
      cleanupExams();
      const id = decodeURIComponent(examMatch[1]);
      const record = exams.get(id);
      if (!record) throw new HttpError(404, "EXAM_NOT_FOUND", "试卷不存在或已过期，请重新组卷");
      // 重新构造与创建时完全一致的公开试卷视图
      const questionById = new Map(bank.questions.map((question) => [question.id, question]));
      const types = bank.course.types;
      const questions = [];
      const sectionCounts = new Map();
      let number = 0;
      for (const type of types) {
        const ids = record.questionIds.filter((questionId) => questionById.get(questionId)?.type === type.id);
        const start = number + 1;
        for (const questionId of ids) {
          number += 1;
          questions.push({ number, points: type.points, ...toPublicQuestion(questionById.get(questionId), false) });
        }
        if (ids.length) sectionCounts.set(type.id, { start, end: number, count: ids.length });
      }
      const sections = types
        .filter((type) => sectionCounts.has(type.id))
        .map((type) => {
          const info = sectionCounts.get(type.id);
          return {
            id: type.id,
            name: type.name,
            short: type.short,
            rule: type.rule,
            points: type.points,
            count: info.count,
            from: info.start,
            to: info.end
          };
        });
      sendJson(res, 200, {
        data: {
          id,
          createdAt: record.createdAt,
          expiresAt: new Date(record.expiresAtMs).toISOString(),
          settings: {
            name: bank.course.exam.name,
            questionCount: bank.course.exam.questionCount,
            totalScore: bank.course.exam.totalScore,
            suggestedMinutes: bank.course.exam.suggestedMinutes,
            passScore: bank.course.exam.passScore
          },
          sections,
          questions
        }
      });
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "接口不存在");
  }

  async function handler(req, res) {
    try {
      const host = req.headers.host || "localhost";
      const url = new URL(req.url || "/", `http://${host}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw new HttpError(400, "BAD_URL", "URL 编码不合法");
      }

      if (pathname === "/api" || pathname.startsWith("/api/") || pathname === "/openapi.json") {
        if (req.method === "OPTIONS") {
          res.writeHead(204, commonHeaders());
          res.end();
          return;
        }
        await handleApi(req, res, url, pathname);
        return;
      }
      await serveStatic(req, res, pathname);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof HttpError) {
        const payload = { error: { code: error.code, message: error.message } };
        if (error.details) payload.error.details = error.details;
        sendJson(res, error.status, payload);
      } else {
        console.error("[server] 未处理的错误：", error);
        sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } });
      }
    }
  }

  return { bank, meta, handler, exams, results };
}

export async function startServer(options = {}) {
  const host = options.host || process.env.HOST || "127.0.0.1";
  const port = options.port === undefined ? DEFAULT_PORT : Number(options.port);
  const app = await createQuizApp(options);
  const server = http.createServer(app.handler);
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return {
    server,
    app,
    port: actualPort,
    url: `http://${displayHost}:${actualPort}`
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const { url } = await startServer();
    console.log(`\n  星火研习室 · 毛泽东思想和中国特色社会主义理论体系概论习题网站`);
    console.log(`  ➜ 本地访问：${url}`);
    console.log(`  ➜ 习题接口：${url}/api`);
    console.log(`  ➜ 接口文档：${url}/#/api\n`);
    console.log("  按 Ctrl+C 停止服务。\n");
  } catch (error) {
    console.error("启动失败：", error.message || error);
    if (error?.code === "EADDRINUSE") console.error("端口已被占用，请设置环境变量 PORT 后重试。");
    process.exitCode = 1;
  }
}
