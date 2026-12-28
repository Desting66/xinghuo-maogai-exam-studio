/* ============================================================
   星火研习室 · GitHub Pages 在线版的浏览器内本地题库引擎
   ------------------------------------------------------------
   GitHub Pages 只能托管静态文件，不能运行 Node.js 的 server.mjs。
   这个文件在浏览器里实现了与 Node 版 REST API 相同的数据结构：
   抽题、判分、按蓝图组卷、交卷与结果回查都在本机完成，
   试卷会话写入 localStorage，不会向任何服务器提交作答。
   Node 版 server.mjs 仍然是完整的 REST 服务，两者互不影响。
   ============================================================ */
(function initQuizLocalApi(global) {
  "use strict";

  const API_VERSION = "1.0.0";
  const EXAM_TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_EXAMS = 600;
  const MAX_STORED_RESULTS = 24;
  const TYPE_ORDER = { single: 0, multi: 1, judge: 2 };
  const STORAGE_KEY = "xinghuo-maogai-local-api-v1";

  class LocalHttpError extends Error {
    constructor(status, code, message, details) {
      super(message);
      this.name = "LocalHttpError";
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }

  /* ------------------------------ 通用工具（与 server.mjs 保持一致） ------------------------------ */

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

  function randomHex(byteLength = 5) {
    const bytes = new Uint8Array(byteLength);
    if (global.crypto && typeof global.crypto.getRandomValues === "function") {
      global.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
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

  /* ------------------------------ 题库与元数据 ------------------------------ */

  function prepareBank(bundle) {
    const course = bundle.course;
    const reviewer = bundle.review;
    if (!course || !Array.isArray(course.chapters) || !Array.isArray(course.types)) {
      throw new TypeError("本地题库数据缺少课程信息");
    }
    if (!Array.isArray(bundle.questions) || !bundle.questions.length) {
      throw new TypeError("本地题库数据缺少题目");
    }

    const chapterOrder = new Map(course.chapters.map((chapter, index) => [chapter.id, index]));
    const questions = bundle.questions.slice().sort((a, b) => {
      const chapterDiff = (chapterOrder.get(a.chapter) ?? 99) - (chapterOrder.get(b.chapter) ?? 99);
      if (chapterDiff) return chapterDiff;
      const typeDiff = (TYPE_ORDER[a.type] ?? 99) - (TYPE_ORDER[b.type] ?? 99);
      if (typeDiff) return typeDiff;
      return a.id.localeCompare(b.id);
    });

    const byChapter = new Map();
    const byChapterType = new Map();
    for (const chapter of course.chapters) {
      const chapterQuestions = questions.filter((question) => question.chapter === chapter.id);
      byChapter.set(chapter.id, chapterQuestions);
      for (const type of course.types) {
        byChapterType.set(
          `${chapter.id}:${type.id}`,
          chapterQuestions.filter((question) => question.type === type.id)
        );
      }
    }

    return {
      course,
      review: reviewer,
      questions,
      byId: new Map(questions.map((question) => [question.id, question])),
      byChapter,
      byChapterType
    };
  }

  function computeMeta(bank) {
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
          bank.course.types.map((type) => [type.id, bank.questions.filter((question) => question.type === type.id).length])
        ),
        byChapter: Object.fromEntries(chapters.map((chapter) => [chapter.id, chapter.bankTotal]))
      }
    };
  }

  /* ------------------------------ 组卷与判分（与 server.mjs 保持一致） ------------------------------ */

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
      id: `exam_${now.toString(36)}_${randomHex(5)}`,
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

  /* ------------------------------ 本地会话存储 ------------------------------ */

  function detectStorage() {
    try {
      const candidate = global.localStorage;
      if (!candidate) return null;
      const probe = "__xinghuo_local_api_probe__";
      candidate.setItem(probe, "1");
      candidate.removeItem(probe);
      return candidate;
    } catch {
      return null;
    }
  }

  function emptyState() {
    return { version: 1, exams: {}, results: {} };
  }

  function loadState(storage) {
    if (!storage) return emptyState();
    try {
      const raw = JSON.parse(storage.getItem(STORAGE_KEY) || "null");
      if (!raw || typeof raw !== "object" || raw.version !== 1) return emptyState();
      const state = emptyState();
      if (raw.exams && typeof raw.exams === "object") {
        for (const [id, record] of Object.entries(raw.exams)) {
          if (
            record && typeof record === "object" &&
            Array.isArray(record.questionIds) &&
            Number.isFinite(Number(record.expiresAtMs)) &&
            record.numberByQuestion && typeof record.numberByQuestion === "object"
          ) {
            state.exams[id] = record;
          }
        }
      }
      if (raw.results && typeof raw.results === "object") {
        for (const [id, result] of Object.entries(raw.results)) {
          if (result && typeof result === "object" && Array.isArray(result.results)) state.results[id] = result;
        }
      }
      return state;
    } catch {
      return emptyState();
    }
  }

  /* ------------------------------ 本地 API ------------------------------ */

  function createLocalQuizApi(bundle, options = {}) {
    const bank = prepareBank(bundle);
    const meta = bundle.meta || computeMeta(bank);
    const openapi = bundle.openapi || null;
    const storage = options.storage !== undefined ? options.storage : detectStorage();
    const state = loadState(storage);
    const startedAt = Date.now();

    function fail(status, code, message, details) {
      throw new LocalHttpError(status, code, message, details);
    }

    function persist() {
      if (!storage) return;
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // 本地存储配额不足时，优先保留试卷会话，不因为结果归档失败影响交卷。
        try {
          storage.setItem(STORAGE_KEY, JSON.stringify({ ...state, results: {} }));
        } catch {
          /* 浏览器禁用或写满本地存储时，仅保留当前页面的内存会话 */
        }
      }
    }

    function cleanupExams() {
      const now = Date.now();
      let changed = false;
      for (const [id, record] of Object.entries(state.exams)) {
        if (Number(record.expiresAtMs) <= now) {
          delete state.exams[id];
          delete state.results[id];
          changed = true;
        }
      }
      const examIds = Object.keys(state.exams);
      if (examIds.length > MAX_EXAMS) {
        for (const id of examIds.slice(0, examIds.length - MAX_EXAMS)) {
          delete state.exams[id];
          delete state.results[id];
        }
        changed = true;
      }
      const resultIds = Object.keys(state.results);
      if (resultIds.length > MAX_STORED_RESULTS) {
        resultIds.sort(
          (a, b) => Date.parse(state.results[a]?.submittedAt || 0) - Date.parse(state.results[b]?.submittedAt || 0)
        );
        for (const id of resultIds.slice(0, resultIds.length - MAX_STORED_RESULTS)) delete state.results[id];
        changed = true;
      }
      if (changed) persist();
    }

    function parseRequest(endpoint, requestOptions) {
      const method = String(requestOptions.method || "GET").toUpperCase();
      let raw = String(endpoint || "/");
      if (!raw.startsWith("/")) raw = `/${raw}`;
      if (raw === "/api") raw = "/";
      else if (raw.startsWith("/api/") || raw.startsWith("/api?")) raw = raw.slice(4) || "/";

      let url;
      try {
        url = new URL(raw, "https://local.invalid");
      } catch {
        fail(400, "BAD_URL", "URL 编码不合法");
      }
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        fail(400, "BAD_URL", "URL 编码不合法");
      }
      return { method, url, pathname };
    }

    function handle(endpoint, requestOptions) {
      const { method, url, pathname } = parseRequest(endpoint, requestOptions);
      const body = requestOptions.body === undefined || requestOptions.body === null ? {} : requestOptions.body;

      if (pathname === "/" && method === "GET") {
        return {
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
        };
      }

      if (pathname === "/health" && method === "GET") {
        return {
          data: {
            status: "ok",
            service: "xinghuo-maogai-api",
            version: API_VERSION,
            course: bank.course.course.title,
            questionCount: bank.questions.length,
            uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
            time: new Date().toISOString()
          }
        };
      }

      if (pathname === "/meta" && method === "GET") return { data: meta };
      if (pathname === "/chapters" && method === "GET") return { data: meta.chapters };
      if (pathname === "/review" && method === "GET") return { data: bank.review };

      if (pathname === "/openapi.json") {
        if (!openapi) fail(404, "OPENAPI_NOT_FOUND", "OpenAPI 描述文件尚未生成");
        return openapi;
      }

      if (pathname === "/questions") {
        if (method !== "GET") {
          fail(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
        }
        const typeIds = new Set(bank.course.types.map((type) => type.id));
        const chapterIds = new Set(bank.course.chapters.map((chapter) => chapter.id));
        const requestedTypes = parseCsv(url.searchParams.get("type") || url.searchParams.get("types"));
        const requestedChapters = parseCsv(url.searchParams.get("chapter") || url.searchParams.get("chapters"));
        const requestedIds = parseCsv(url.searchParams.get("ids"));
        const badTypes = requestedTypes.filter((type) => !typeIds.has(type));
        const badChapters = requestedChapters.filter((chapter) => !chapterIds.has(chapter));
        const badIds = requestedIds.filter((id) => !bank.byId.has(id));
        if (badTypes.length) fail(400, "UNKNOWN_TYPE", `未知题型：${badTypes.join("、")}`);
        if (badChapters.length) fail(400, "UNKNOWN_CHAPTER", `未知章节：${badChapters.join("、")}`);
        if (badIds.length) fail(400, "UNKNOWN_QUESTION", `未知题目：${badIds.join("、")}`);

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
        return {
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
        };
      }

      const questionMatch = pathname.match(/^\/questions\/([^/]+)$/);
      if (questionMatch) {
        if (method !== "GET") {
          fail(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
        }
        const id = questionMatch[1];
        const question = bank.byId.get(id);
        if (!question) fail(404, "QUESTION_NOT_FOUND", `未找到题目 ${id}`);
        const includeAnswer = parseBoolean(url.searchParams.get("includeAnswer"), true);
        return { data: toPublicQuestion(question, includeAnswer) };
      }

      if (pathname === "/grade") {
        if (method !== "POST") {
          fail(405, "METHOD_NOT_ALLOWED", "该接口只支持 POST 请求");
        }
        let rawItems = Array.isArray(body.items) ? body.items : [];
        if (!rawItems.length && body.questionId) rawItems = [{ questionId: body.questionId, selected: body.selected }];
        if (!rawItems.length) fail(400, "EMPTY_ITEMS", "请通过 items 提交至少一道题的作答");
        if (rawItems.length > 200) fail(400, "TOO_MANY_ITEMS", "一次最多判定 200 道题");

        const items = [];
        let score = 0;
        let maxScore = 0;
        let correctCount = 0;
        let answeredCount = 0;
        for (const rawItem of rawItems) {
          const questionId = rawItem?.questionId ?? rawItem?.id;
          if (!questionId) fail(400, "MISSING_QUESTION_ID", "items 中的每一项都必须包含 questionId");
          const question = bank.byId.get(String(questionId));
          if (!question) fail(404, "QUESTION_NOT_FOUND", `未找到题目 ${questionId}`);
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

        return {
          data: {
            total: items.length,
            answeredCount,
            correctCount,
            accuracy: items.length ? round((correctCount / items.length) * 100, 1) : 0,
            score,
            maxScore,
            items
          }
        };
      }

      if (pathname === "/exams") {
        if (method !== "POST") {
          fail(405, "METHOD_NOT_ALLOWED", "该接口只支持 POST 请求");
        }
        cleanupExams();
        const exam = buildExam(bank, body?.seed);
        const record = {
          id: exam.id,
          createdAt: exam.createdAt,
          expiresAtMs: Date.parse(exam.expiresAt),
          questionIds: exam.questions.map((question) => question.id),
          numberByQuestion: Object.fromEntries(exam.questions.map((question) => [question.id, question.number]))
        };
        state.exams[exam.id] = record;
        persist();
        return { data: exam };
      }

      const examResultMatch = pathname.match(/^\/exams\/([^/]+)\/result$/);
      if (examResultMatch) {
        if (method !== "GET") {
          fail(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
        }
        cleanupExams();
        const id = examResultMatch[1];
        const result = state.results[id];
        if (!result) fail(404, "RESULT_NOT_FOUND", "该试卷尚未提交或结果已过期");
        return { data: result };
      }

      const examSubmitMatch = pathname.match(/^\/exams\/([^/]+)\/submit$/);
      if (examSubmitMatch) {
        if (method !== "POST") {
          fail(405, "METHOD_NOT_ALLOWED", "该接口只支持 POST 请求");
        }
        const id = examSubmitMatch[1];
        cleanupExams();
        const record = state.exams[id];
        if (!record) fail(404, "EXAM_NOT_FOUND", "试卷不存在或已过期，请重新组卷");
        const examRecord = {
          ...record,
          numberByQuestion: new Map(Object.entries(record.numberByQuestion || {}))
        };
        const result = gradeExam(bank, examRecord, body);
        state.results[id] = result;
        persist();
        return { data: result };
      }

      const examMatch = pathname.match(/^\/exams\/([^/]+)$/);
      if (examMatch) {
        if (method !== "GET") {
          fail(405, "METHOD_NOT_ALLOWED", "该接口只支持 GET 请求");
        }
        cleanupExams();
        const id = examMatch[1];
        const record = state.exams[id];
        if (!record) fail(404, "EXAM_NOT_FOUND", "试卷不存在或已过期，请重新组卷");
        // 重新构造与创建时完全一致的公开试卷视图
        const questionById = bank.byId;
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
        return {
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
        };
      }

      fail(404, "NOT_FOUND", "接口不存在");
    }

    function request(endpoint, requestOptions = {}) {
      try {
        const payload = handle(endpoint, requestOptions);
        return Promise.resolve(payload);
      } catch (error) {
        return Promise.reject(error);
      }
    }

    return { request, bank, meta };
  }

  const factory = { create: createLocalQuizApi, API_VERSION, STORAGE_KEY };

  if (typeof window !== "undefined" && global.__XINGHUO_QUIZ_DATA__) {
    try {
      global.__XINGHUO_LOCAL_API__ = createLocalQuizApi(global.__XINGHUO_QUIZ_DATA__);
    } catch (error) {
      console.error("[xinghuo] 本地题库初始化失败", error);
      global.__XINGHUO_LOCAL_API_ERROR__ = error;
    }
  }
  global.XinghuoLocalApi = factory;
})(typeof window !== "undefined" ? window : globalThis);
