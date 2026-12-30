/* ============================================================
   毛研社 · 毛泽东思想和中国特色社会主义理论体系概论习题研习
   单页应用：首页 / 章节练习 / 模拟考试 / 错题本 / 学习报告 / 考点速览 / 习题 API
   ============================================================ */
(() => {
  "use strict";

  const mainEl = document.getElementById("main-content");
  const DEFAULT_STORAGE_KEY = "xinghuo-maogai-study-v1";
  // GitHub Pages 在线版会先加载 quiz-data.js 与 quiz-local-api.js，由浏览器内引擎响应题库请求；
  // 本地 Node.js 服务（npm start）没有这个对象，仍走真实的 /api REST 接口。
  const embeddedApi = window.__XINGHUO_LOCAL_API__ || null;

  const state = { meta: null, review: null, reviewError: null, online: false };
  let store = null;
  let currentRoute = "home";
  let routeParams = {};
  let bootError = null;
  let timerInterval = 0;
  let examSubmitting = false;
  let storageWarned = false;
  const apiBusyState = new WeakMap();

  const ui = {
    practice: { chapter: "all", type: "all", count: 10 },
    wrong: { chapter: "all", type: "all", filterKey: "", expanded: new Set() },
    resultFilter: "all",
    resultExamId: null,
    reviewOpenId: null
  };

  /* ------------------------------ 基础工具 ------------------------------ */

  function esc(value) {
    const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(value ?? "").replace(/[&<>"']/g, (char) => map[char]);
  }

  function icon(name, extraClass = "") {
    return `<svg class="icon${extraClass ? ` ${extraClass}` : ""}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function letterOf(index) {
    return String.fromCharCode(65 + Number(index));
  }

  function formatAnswerList(list) {
    const array = Array.isArray(list) ? list : [];
    return array.length ? array.map((index) => letterOf(index)).join("、") : "未作答";
  }

  function optionIndexFromKey(key) {
    if (/^[1-6]$/.test(key)) return Number(key) - 1;
    if (typeof key === "string" && key.length === 1 && /[a-fA-F]/.test(key)) {
      return key.toUpperCase().charCodeAt(0) - 65;
    }
    return -1;
  }

  function roundOne(value) {
    return Math.round((Number(value) || 0) * 10) / 10;
  }

  function percentOf(part, total) {
    const p = Number(part) || 0;
    const t = Number(total) || 0;
    return t > 0 ? Math.min(100, Math.max(0, Math.round((p / t) * 100))) : 0;
  }

  function randomId(prefix = "id") {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function typeInfo(typeId) {
    const found = state.meta?.types?.find((item) => item.id === typeId);
    return found || { id: typeId, name: typeId, short: typeId, points: 0, rule: "" };
  }

  function chapterInfo(chapterId) {
    const found = state.meta?.chapters?.find((item) => item.id === chapterId);
    return found || {
      id: chapterId, label: chapterId, short: chapterId, title: chapterId,
      accent: "#9b2e23", weight: 0, blueprint: {}, blueprintTotal: 0, bankCounts: {}, bankTotal: 0
    };
  }

  function blueprintCount(typeId) {
    return (state.meta?.chapters || []).reduce((sum, chapter) => sum + (Number(chapter.blueprint?.[typeId]) || 0), 0);
  }

  function formatClock(totalSeconds) {
    const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
  }

  function formatLongDuration(totalSeconds) {
    const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h} 小时 ${m} 分`;
    if (m > 0) return `${m} 分 ${s} 秒`;
    return `${s} 秒`;
  }

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "时间未知";
    const now = new Date();
    const options = { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false };
    if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
    try {
      return new Intl.DateTimeFormat("zh-CN", options).format(date).replaceAll("/", "-");
    } catch {
      return date.toLocaleString();
    }
  }

  function formatShortDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" }).format(date);
    } catch {
      return `${date.getMonth() + 1}/${date.getDate()}`;
    }
  }

  function pageHeading(eyebrow, title, description = "", badge = "") {
    return `<header class="page-heading">
      <div>
        <span class="eyebrow">${esc(eyebrow)}</span>
        <h1>${esc(title)}</h1>
        ${description ? `<p>${description}</p>` : ""}
      </div>
      ${badge ? `<span class="heading-badge">${badge}</span>` : ""}
    </header>`;
  }

  /* ------------------------------ API 请求 ------------------------------ */

  function setApiStatus(mode) {
    const node = document.getElementById("apiStatus");
    const text = document.getElementById("apiStatusText");
    if (!node || !text) return;
    const local = Boolean(embeddedApi);
    node.classList.toggle("is-offline", mode === "offline");
    node.classList.toggle("is-loading", mode === "loading");
    node.title = local ? "本地题库加载状态" : "题库接口连接状态";
    text.textContent = mode === "online"
      ? (local ? "本地题库已就绪" : "题库 API 已连接")
      : mode === "loading"
        ? (local ? "正在加载题库" : "连接中")
        : (local ? "本地题库未加载" : "题库 API 未连接");
  }

  async function apiRequest(endpoint, options = {}) {
    const method = options.method || "GET";
    const hasBody = options.body !== undefined;
    if (embeddedApi) {
      try {
        const payload = await embeddedApi.request(endpoint, { method, body: hasBody ? options.body : undefined });
        setApiStatus("online");
        state.online = true;
        return payload;
      } catch (error) {
        if (!error.status || error.status >= 500) setApiStatus("offline");
        throw error;
      }
    }
    let response;
    try {
      response = await fetch(`/api${endpoint}`, {
        method,
        headers: hasBody ? { "Content-Type": "application/json" } : undefined,
        body: hasBody ? JSON.stringify(options.body) : undefined
      });
    } catch (error) {
      setApiStatus("offline");
      const wrapped = new Error("无法连接题库 API，请确认服务已经启动");
      wrapped.cause = error;
      throw wrapped;
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const error = new Error(payload?.error?.message || `请求失败（${response.status}）`);
      error.status = response.status;
      error.code = payload?.error?.code;
      if (response.status >= 500) setApiStatus("offline");
      throw error;
    }

    setApiStatus("online");
    state.online = true;
    return payload;
  }

  async function loadRemoteData() {
    bootError = null;
    state.reviewError = null;
    setApiStatus("loading");
    const results = await Promise.allSettled([
      apiRequest("/meta"),
      apiRequest("/review"),
      apiRequest("/health")
    ]);
    const [metaResult, reviewResult, healthResult] = results;

    if (metaResult.status === "fulfilled" && metaResult.value?.data) {
      state.meta = metaResult.value.data;
    } else {
      state.meta = null;
      bootError = metaResult.reason?.message || "课程数据加载失败";
    }
    if (reviewResult.status === "fulfilled" && reviewResult.value?.data) {
      state.review = reviewResult.value.data;
    } else {
      state.review = null;
      state.reviewError = reviewResult.reason?.message || "考点速览加载失败";
    }
    state.online = healthResult.status === "fulfilled" || Boolean(state.meta);
    setApiStatus(state.online ? "online" : "offline");
  }

  /* ------------------------------ 本地学习记录 ------------------------------ */

  function emptyCounter() {
    return { answered: 0, correct: 0 };
  }

  function freshStore() {
    const record = {
      version: 1,
      stats: { answered: 0, correct: 0, byType: {}, byChapter: {} },
      wrong: {},
      practice: null,
      activeExam: null,
      archive: [],
      history: [],
      lastResultId: null
    };
    for (const type of state.meta?.types || []) record.stats.byType[type.id] = emptyCounter();
    for (const chapter of state.meta?.chapters || []) record.stats.byChapter[chapter.id] = emptyCounter();
    return record;
  }

  function storageKey() {
    return state.meta?.storageKey || DEFAULT_STORAGE_KEY;
  }

  function toCount(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
  }

  function snapshotFromAttempt(item) {
    const id = item.questionId || item.id;
    return {
      id,
      chapter: item.chapter,
      type: item.type,
      stem: item.stem,
      options: Array.isArray(item.options) ? item.options.slice() : [],
      answer: Array.isArray(item.answer) ? item.answer.slice().sort((a, b) => a - b) : [],
      explanation: item.explanation || "",
      source: item.source || "",
      tag: item.tag || ""
    };
  }

  function isValidSnapshot(question) {
    return Boolean(
      question && typeof question === "object" &&
      typeof question.id === "string" &&
      Array.isArray(question.options) && question.options.length >= 2 &&
      Array.isArray(question.answer) && question.answer.length > 0
    );
  }

  function practiceIsValid(practice) {
    return Boolean(
      practice && typeof practice === "object" &&
      Array.isArray(practice.questions) && practice.questions.length > 0 &&
      practice.questions.every((question) => question && typeof question.id === "string" && Array.isArray(question.options)) &&
      practice.outcomes && typeof practice.outcomes === "object"
    );
  }

  function activeExamIsValid(active) {
    return Boolean(
      active && typeof active === "object" &&
      active.exam && Array.isArray(active.exam.questions) && active.exam.questions.length > 0 &&
      active.answers && typeof active.answers === "object" &&
      typeof active.examId === "string"
    );
  }

  function loadStore() {
    const base = freshStore();
    let raw = null;
    try {
      raw = JSON.parse(localStorage.getItem(storageKey()) || "null");
    } catch {
      raw = null;
    }

    if (raw && typeof raw === "object" && raw.version === 1) {
      const rawStats = raw.stats && typeof raw.stats === "object" ? raw.stats : {};
      base.stats.answered = toCount(rawStats.answered);
      base.stats.correct = toCount(rawStats.correct);
      for (const type of state.meta?.types || []) {
        const value = rawStats.byType?.[type.id] || {};
        base.stats.byType[type.id] = { answered: toCount(value.answered), correct: toCount(value.correct) };
      }
      for (const chapter of state.meta?.chapters || []) {
        const value = rawStats.byChapter?.[chapter.id] || {};
        base.stats.byChapter[chapter.id] = { answered: toCount(value.answered), correct: toCount(value.correct) };
      }

      if (raw.wrong && typeof raw.wrong === "object") {
        for (const [id, entry] of Object.entries(raw.wrong)) {
          if (!entry || typeof entry !== "object") continue;
          if (!isValidSnapshot(entry.question)) continue;
          base.wrong[id] = {
            id,
            wrongCount: Math.max(1, toCount(entry.wrongCount) || 1),
            lastSelected: Array.isArray(entry.lastSelected) ? entry.lastSelected.filter(Number.isInteger) : [],
            addedAt: entry.addedAt || new Date().toISOString(),
            lastWrongAt: entry.lastWrongAt || entry.addedAt || new Date().toISOString(),
            lastAttemptAt: entry.lastAttemptAt || entry.lastWrongAt || entry.addedAt || new Date().toISOString(),
            lastCorrectAt: entry.lastCorrectAt || null,
            question: entry.question
          };
        }
      }

      if (Array.isArray(raw.history)) base.history = raw.history.slice(0, 30);
      if (Array.isArray(raw.archive)) {
        base.archive = raw.archive.filter((result) => result && typeof result === "object" && result.examId && Array.isArray(result.results)).slice(0, 6);
      }
      if (raw.lastResultId) base.lastResultId = raw.lastResultId;

      if (activeExamIsValid(raw.activeExam)) {
        const active = raw.activeExam;
        active.answers = active.answers && typeof active.answers === "object" ? active.answers : {};
        active.marked = Array.isArray(active.marked) ? active.marked : [];
        active.current = Math.min(Math.max(0, toCount(active.current)), active.exam.questions.length - 1);
        active.startedAt = Number(active.startedAt) || Date.now();
        base.activeExam = active;
      }

      if (practiceIsValid(raw.practice)) {
        const practice = raw.practice;
        practice.index = Math.min(Math.max(0, toCount(practice.index)), practice.questions.length - 1);
        practice.selected = Array.isArray(practice.selected) ? practice.selected.filter(Number.isInteger) : [];
        practice.outcomes = practice.outcomes && typeof practice.outcomes === "object" ? practice.outcomes : {};
        practice.startedAt = Number(practice.startedAt) || Date.now();
        practice.finished = Boolean(practice.finished);
        practice.historyRecorded = Boolean(practice.historyRecorded);
        base.practice = practice;
      }
    }
    store = base;
  }

  function saveStore() {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(store));
    } catch (error) {
      console.warn("[store] 本地存储写入失败", error);
      if (!storageWarned) {
        storageWarned = true;
        showToast("本地存储空间不足，部分记录可能无法保存", "error");
      }
    }
  }

  function wrongCount() {
    return store ? Object.keys(store.wrong).length : 0;
  }

  function updateWrongBadge() {
    const count = wrongCount();
    document.querySelectorAll("[data-wrong-badge]").forEach((badge) => {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    });
  }

  function recordAttempt(item) {
    if (!item || !item.type || !item.chapter) return;
    const id = item.questionId || item.id;
    if (!id) return;
    const isCorrect = Boolean(item.correct);
    store.stats.answered += 1;
    if (isCorrect) store.stats.correct += 1;

    if (!store.stats.byType[item.type]) store.stats.byType[item.type] = emptyCounter();
    store.stats.byType[item.type].answered += 1;
    if (isCorrect) store.stats.byType[item.type].correct += 1;

    if (!store.stats.byChapter[item.chapter]) store.stats.byChapter[item.chapter] = emptyCounter();
    store.stats.byChapter[item.chapter].answered += 1;
    if (isCorrect) store.stats.byChapter[item.chapter].correct += 1;

    const now = new Date().toISOString();
    const selected = Array.isArray(item.selected) ? item.selected.slice().sort((a, b) => a - b) : [];
    const existing = store.wrong[id];
    const snapshot = snapshotFromAttempt(item);

    if (!isCorrect) {
      if (existing) {
        existing.wrongCount += 1;
        existing.lastSelected = selected;
        existing.lastWrongAt = now;
        existing.lastAttemptAt = now;
        existing.question = snapshot;
      } else {
        store.wrong[id] = {
          id,
          wrongCount: 1,
          lastSelected: selected,
          addedAt: now,
          lastWrongAt: now,
          lastAttemptAt: now,
          lastCorrectAt: null,
          question: snapshot
        };
      }
    } else if (existing) {
      existing.lastCorrectAt = now;
      existing.lastAttemptAt = now;
      existing.lastSelected = selected;
      existing.question = snapshot;
    }
  }

  function addHistory(entry) {
    store.history.unshift(entry);
    if (store.history.length > 30) store.history.length = 30;
  }

  function getExamHistory() {
    return (store?.history || []).filter((entry) => entry && entry.kind === "exam");
  }

  function getWrongEntries() {
    return Object.values(store?.wrong || {})
      .filter((entry) => entry && isValidSnapshot(entry.question))
      .sort((a, b) => Date.parse(b.lastAttemptAt || b.lastWrongAt || b.addedAt || 0) - Date.parse(a.lastAttemptAt || a.lastWrongAt || a.addedAt || 0));
  }

  function isMasteredEntry(entry) {
    if (!entry || !entry.lastCorrectAt) return false;
    return !entry.lastWrongAt || Date.parse(entry.lastCorrectAt) > Date.parse(entry.lastWrongAt);
  }

  function exportData() {
    const payload = {
      app: "毛研社",
      exportedAt: new Date().toISOString(),
      storageKey: storageKey(),
      data: store
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    anchor.href = url;
    anchor.download = `毛研社-学习数据-${stamp}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("学习数据已导出为 JSON", "success");
  }

  /* ------------------------------ 练习会话 ------------------------------ */

  function makePracticeSession(questions, config) {
    return {
      id: randomId("practice"),
      config,
      questions,
      index: 0,
      selected: [],
      outcomes: {},
      startedAt: Date.now(),
      finished: false,
      historyRecorded: false
    };
  }

  function practiceCounts(practice) {
    const outcomes = Object.values(practice.outcomes || {});
    const correct = outcomes.filter((item) => item && item.correct).length;
    return { total: practice.questions.length, answered: outcomes.length, correct, wrong: outcomes.length - correct };
  }

  function practiceAllAnswered(practice) {
    return practice.questions.every((question) => Boolean(practice.outcomes[question.id]));
  }

  function practiceTitle(chapterId, typeId) {
    const chapter = chapterId !== "all" ? chapterInfo(chapterId) : null;
    const type = typeId !== "all" ? typeInfo(typeId) : null;
    if (chapter && type) return `${chapter.label} · ${type.short}专项`;
    if (chapter) return `${chapter.label} · 随机练习`;
    if (type) return `全模块 · ${type.short}专项`;
    return "综合随机练习";
  }

  async function fetchFilteredQuestions(filters) {
    const params = new URLSearchParams({ limit: String(filters.count), random: "true", includeAnswer: "false" });
    if (filters.chapter !== "all") params.set("chapter", filters.chapter);
    if (filters.type !== "all") params.set("type", filters.type);
    const payload = await apiRequest(`/questions?${params.toString()}`);
    return payload.data || [];
  }

  async function startPracticeFromFilters(button) {
    const filters = ui.practice;
    const available = availableCount(filters.chapter, filters.type);
    const count = Math.min(Number(filters.count) || 10, available);
    if (!count) {
      showToast("当前范围内没有可抽取的题目", "info");
      return;
    }
    setBusy(button, true, "正在抽题…");
    try {
      const raw = await fetchFilteredQuestions({ ...filters, count });
      if (!raw.length) throw new Error("没有抽到题目，请调整筛选条件");
      const questions = raw.map((question) => ({
        id: question.id,
        chapter: question.chapter,
        type: question.type,
        stem: question.stem,
        options: question.options.slice(),
        source: question.source,
        tag: question.tag
      }));
      store.practice = makePracticeSession(questions, {
        kind: "random",
        chapter: filters.chapter,
        type: filters.type,
        count: questions.length,
        title: practiceTitle(filters.chapter, filters.type)
      });
      saveStore();
      go("#/practice");
    } catch (error) {
      setBusy(button, false);
      showToast(error.message || "抽题失败，请稍后重试", "error");
    }
  }

  async function startWrongPractice(entries, triggerButton = null) {
    if (!entries.length) {
      showToast("当前筛选下没有可重练的错题", "info");
      return;
    }
    if (store.practice) {
      if (!store.practice.finished) {
        const ok = await confirmDialog({
          title: "开始错题重练？",
          message: "当前有一次练习尚未完成，开始重练将清除本次练习进度。已计入的学习统计和错题本会保留。",
          confirmText: "开始重练"
        });
        if (!ok) return;
      }
      store.practice = null;
    }
    const questions = entries.map(({ question }) => ({
      id: question.id,
      chapter: question.chapter,
      type: question.type,
      stem: question.stem,
      options: question.options.slice(),
      source: question.source,
      tag: question.tag
    }));
    store.practice = makePracticeSession(questions, {
      kind: "wrong",
      chapter: "all",
      type: "all",
      count: questions.length,
      title: questions.length === 1 ? "错题重练 · 单题" : "错题重练"
    });
    saveStore();
    go("#/practice");
  }

  function finishPractice() {
    const practice = store.practice;
    if (!practice || practice.finished) return;
    if (!practiceAllAnswered(practice)) {
      showToast("还有未作答的题目，先把它们完成吧", "info");
      return;
    }
    const counts = practiceCounts(practice);
    practice.finished = true;
    practice.finishedAt = Date.now();
    practice.selected = [];
    if (!practice.historyRecorded) {
      practice.historyRecorded = true;
      addHistory({
        id: randomId("practice_history"),
        kind: "practice",
        title: practice.config.title,
        refId: practice.id,
        at: new Date(practice.finishedAt).toISOString(),
        durationSeconds: Math.max(0, Math.round((practice.finishedAt - practice.startedAt) / 1000)),
        correctCount: counts.correct,
        questionCount: counts.total,
        accuracy: roundOne((counts.correct / counts.total) * 100)
      });
    }
    saveStore();
    renderRoute();
  }

  /* ------------------------------ 选项与反馈片段 ------------------------------ */

  function renderOptionButtons(question, selected, options = {}) {
    const action = options.action || "";
    const reveal = Boolean(options.reveal);
    const disabled = Boolean(options.disabled) || reveal;
    const isMulti = question.type === "multi";
    const selectedSet = new Set(Array.isArray(selected) ? selected : []);
    const answerSet = new Set(Array.isArray(question.answer) ? question.answer : []);
    return `<div class="options">${question.options.map((text, index) => {
      const isSelected = selectedSet.has(index);
      const isAnswer = reveal && answerSet.has(index);
      let cls = "";
      if (reveal) {
        if (isAnswer) cls = " is-correct";
        else if (isSelected) cls = " is-wrong";
        else if (options.dimOthers) cls = " is-dimmed";
      } else if (isSelected) {
        cls = " is-selected";
      }
      let mark = "";
      if (reveal) mark = isAnswer ? icon("check") : isSelected ? icon("x") : "";
      else if (isSelected) mark = icon("check");
      return `<button type="button" class="option${cls}" ${action ? `data-action="${action}" data-index="${index}"` : ""} aria-pressed="${isSelected}" ${disabled ? "disabled" : ""}>
        <span class="option-letter">${letterOf(index)}</span>
        <span class="option-text">${esc(text)}</span>
        <span class="option-indicator${isMulti ? " is-square" : ""}">${mark}</span>
      </button>`;
    }).join("")}</div>`;
  }

  function explanationHtml(item) {
    return `<div class="explanation-box">
      <div class="explanation-label">${icon("sparkle")} 考点解析 <span class="source-chip">${esc(item.source || "")}</span></div>
      <p>${esc(item.explanation || "")}</p>
    </div>`;
  }

  function feedbackHtml(item) {
    const isCorrect = Boolean(item.correct);
    const selectedText = formatAnswerList(item.selected);
    const answerText = formatAnswerList(item.answer);
    return `<div class="feedback ${isCorrect ? "is-correct" : "is-wrong"}">
      <div class="feedback-top">
        <span class="feedback-title"><span class="feedback-icon">${icon(isCorrect ? "check" : "x")}</span>${isCorrect ? "回答正确" : "回答有误"}</span>
        <span class="answer-compare">你的答案 <b class="${isCorrect ? "answer-right" : "answer-wrong"}">${esc(selectedText)}</b> · 正确答案 <b class="answer-right">${esc(answerText)}</b></span>
      </div>
      ${explanationHtml(item)}
    </div>`;
  }

  function reviewOptionsHtml(item) {
    const answerSet = new Set(item.answer || []);
    const selectedSet = new Set(item.selected || []);
    return `<div class="review-options">${item.options.map((text, index) => {
      const isAnswer = answerSet.has(index);
      const isSelected = selectedSet.has(index);
      let cls = "";
      if (isAnswer) cls = " is-correct";
      else if (isSelected) cls = " is-wrong";
      else if (!item.correct) cls = " is-dimmed";
      return `<div class="review-option${cls}">
        <span class="ro-letter">${letterOf(index)}</span>
        <span>${esc(text)}</span>
      </div>`;
    }).join("")}</div>`;
  }

  function reviewQuestionHtml(item, open = false) {
    const type = typeInfo(item.type);
    const points = item.points ?? type.points;
    const awarded = item.awarded;
    return `<details class="review-question" ${open ? "open" : ""}>
      <summary>
        <span class="q-number">${pad2(item.number || 0)}</span>
        <span class="type-pill type-${esc(item.type)}">${esc(type.short)}</span>
        <span class="summary-stem">${esc(item.stem)}</span>
        <span class="result-mark ${item.correct ? "is-correct" : "is-wrong"}">${item.correct ? "答对" : "答错"}</span>
        <span class="review-chevron">${icon("chevron-down")}</span>
      </summary>
      <div class="review-body">
        ${reviewOptionsHtml(item)}
        <div class="review-answers">
          <span>你的答案 <b class="${item.correct ? "right-answer" : "wrong-answer"}">${esc(formatAnswerList(item.selected))}</b></span>
          <span>正确答案 <b class="right-answer">${esc(formatAnswerList(item.answer))}</b></span>
          <span>${awarded !== undefined ? `得分 <b>${esc(String(awarded))}</b> / ${esc(String(points))} 分` : `${esc(String(points))} 分`}</span>
        </div>
        ${explanationHtml(item)}
      </div>
    </details>`;
  }

  /* ------------------------------ 首页 ------------------------------ */

  function renderHome() {
    const meta = state.meta;
    const stats = meta.stats;
    const chapters = meta.chapters;
    const exam = meta.exam;
    const active = store.activeExam;
    const lastResult = store.archive.find((result) => result.examId === store.lastResultId) || store.archive[0] || null;
    const activeAnswered = active ? active.exam.questions.filter((q) => (active.answers?.[q.id] || []).length > 0).length : 0;

    let resumeBanner = "";
    if (active) {
      resumeBanner = `<div class="resume-banner">
        <div class="resume-copy">${icon("clock")}<strong>模拟考试进行中</strong><span>已完成 <b>${activeAnswered}</b> / ${esc(String(active.exam.questions.length))} 题</span><span>已暂存在本机，可随时继续</span></div>
        <button type="button" class="btn btn-primary btn-sm" data-action="resume-exam">继续作答 ${icon("arrow-right")}</button>
      </div>`;
    } else if (lastResult) {
      resumeBanner = `<div class="resume-banner">
        <div class="resume-copy">${icon("award")}<strong>上次模考 ${esc(String(lastResult.score))} 分</strong><span>正确率 ${esc(String(lastResult.accuracy))}%</span><span>${esc(formatDateTime(lastResult.submittedAt))}</span></div>
        <div class="footer-button-group">
          <a class="text-link" href="#/result?id=${encodeURIComponent(lastResult.examId)}">查看解析</a>
          <button type="button" class="btn btn-outline btn-sm" data-action="start-exam">再练一套</button>
        </div>
      </div>`;
    }

    const typeDots = ["", " gold", " green"];
    return `<div class="container home-page">
      <section class="hero">
        <div class="hero-copy">
          <p class="hero-kicker"><span class="rule"></span>高校思政课专题复习</p>
          <h1>把理论学深，<br><em>把题目做透。</em></h1>
          <p class="hero-lead">依据 2023 年版教材，<strong>${esc(String(stats.chapterCount))} 个研习模块、${esc(String(stats.questionCount))} 道习题</strong>，从章节练习到全真模考，让每一次作答都有清晰的反馈。</p>
          <div class="hero-actions">
            <button type="button" class="btn btn-gold" data-action="${active ? "resume-exam" : "start-exam"}">${icon("sparkle")} ${active ? "继续模拟考试" : "开始全真模考"} ${icon("arrow-right")}</button>
            <a class="btn btn-ghost" href="#/practice">${icon("practice")} 先做章节练习</a>
          </div>
          <ul class="hero-points">
        <li>${icon("check")} 严格按模块权重组卷</li>
            <li>${icon("check")} 自动评分与逐题解析</li>
            <li>${icon("check")} 错题自动归档</li>
          </ul>
        </div>
        <div class="hero-visual" aria-hidden="true">
          <span class="hero-orbit one"></span>
          <span class="hero-orbit two"></span>
          <span class="hero-watermark">星</span>
          <article class="blueprint-card">
            <div class="bp-card-head"><strong>全真模拟 · 随机组卷</strong></div>
            <div class="bp-card-body">
              <div class="score-ring" style="--score: 100"><div><strong>${esc(String(exam.totalScore))}</strong><span>满分</span></div></div>
              <div class="bp-card-copy">
                <small>考试蓝图</small>
                <h3>结构稳定，<br>题题有据。</h3>
                <p>${esc(String(exam.questionCount))} 题 · ${esc(String(exam.totalScore))} 分</p>
              </div>
            </div>
            <ul class="bp-card-list">
              ${meta.types.map((type, index) => `<li><span><i class="bp-dot${typeDots[index] || ""}"></i>${esc(type.name)}</span><b>${blueprintCount(type.id)} × ${type.points}</b></li>`).join("")}
            </ul>
            <div class="bp-card-foot"><span>每次组卷，随机抽题</span></div>
          </article>
          <span class="bp-seal">随机<br>组卷</span>
        </div>
      </section>

      ${resumeBanner}

      <section class="stat-strip" aria-label="题库与学习概览">
        <div class="stat-card"><span class="stat-icon tone-red">${icon("database")}</span><div class="stat-copy"><span class="stat-label">题库总量</span><span class="stat-value">${esc(String(stats.questionCount))}<small>道</small></span><span class="stat-note">单选 ${esc(String(stats.byType.single || 0))} · 多选 ${esc(String(stats.byType.multi || 0))} · 判断 ${esc(String(stats.byType.judge || 0))}</span></div></div>
        <div class="stat-card"><span class="stat-icon tone-gold">${icon("layers")}</span><div class="stat-copy"><span class="stat-label">研习模块</span><span class="stat-value">${esc(String(stats.chapterCount))}<small>个</small></span><span class="stat-note">导论 + 八章 + 二十大报告</span></div></div>
        <div class="stat-card"><span class="stat-icon tone-green">${icon("target")}</span><div class="stat-copy"><span class="stat-label">模考满分</span><span class="stat-value">${esc(String(exam.totalScore))}<small>分</small></span><span class="stat-note">${esc(String(exam.questionCount))} 题 · 建议 ${esc(String(exam.suggestedMinutes))} 分钟</span></div></div>
        <div class="stat-card"><span class="stat-icon tone-plum">${icon("wrong")}</span><div class="stat-copy"><span class="stat-label">待巩固错题</span><span class="stat-value">${wrongCount()}<small>道</small></span><span class="stat-note">答题后自动收录 · 可手动移出</span></div></div>
      </section>

      ${meta.course.textbook ? `<p class="textbook-note">${icon("book")}<span><strong>教材依据：</strong>${esc(meta.course.textbook.publisher)}《${esc(meta.course.textbook.title)}》 · ${esc(meta.course.textbook.scope)}</span></p>` : ""}

      <section class="home-section">
        <div class="section-heading">
          <div><span class="eyebrow">EXAM BLUEPRINT</span><h2>试卷组成</h2><p>每次组卷都按模块权重与题型结构逐项抽取题目，再随机打乱同一题型内的题序。随机，但不跑偏。</p></div>
        </div>
        <div class="blueprint-grid">
          <div class="blueprint-list">
            ${chapters.map((chapter, index) => `<div class="bp-row">
              <span class="bp-index">${pad2(index + 1)}</span>
              <div class="bp-main">
                <div class="bp-title"><span>${esc(chapter.label)}</span><h3>${esc(chapter.title)}</h3></div>
                <div class="bp-meta">${meta.types.map((type) => `${esc(type.short)} ${chapter.blueprint[type.id] || 0}`).join(" · ")} · 共 ${chapter.blueprintTotal} 题</div>
              </div>
              <div class="bp-weight"><strong>${esc(String(chapter.weight))}%</strong><span class="weight-track"><i class="weight-fill" style="width:${Math.max(4, Number(chapter.weight) || 0)}%"></i></span></div>
            </div>`).join("")}
          </div>
          <aside class="dark-panel paper-rules">
            <span class="eyebrow">THE RULES</span>
            <h3>随机，<br>但不跑偏。</h3>
            <p>题型、题量与分值固定，抽题来源随机。交卷后统一判分，并生成逐题解析与模块表现。</p>
            <ul class="rule-list">
              ${meta.types.map((type) => `<li class="rule-row"><span>${esc(type.name)}</span><b>${blueprintCount(type.id)} 题 × ${type.points} 分 = ${blueprintCount(type.id) * type.points} 分</b></li>`).join("")}
            </ul>
            <button type="button" class="btn btn-gold btn-wide" data-action="start-exam">${icon("sparkle")} 开始全真模拟 ${icon("arrow-right")}</button>
            <small>建议用时 ${esc(String(exam.suggestedMinutes))} 分钟 · 自由计时 · 支持暂存退出</small>
          </aside>
        </div>
      </section>

      <section class="home-section">
        <div class="section-heading">
          <div><span class="eyebrow">STUDY MODULES</span><h2>十个研习模块</h2><p>按 2023 年版教材的导论、第一至第八章及“党的二十大政治报告”整理，把知识拆成可以单独抽题、单独回看的研习单元。</p></div>
          <a class="text-link" href="#/review">查看考点速览 ${icon("arrow-right")}</a>
        </div>
        <div class="module-grid">
          ${chapters.map((chapter, index) => `<article class="module-card" style="border-top: 3px solid ${esc(chapter.accent)}">
            <div class="module-top"><span class="module-index">${pad2(index + 1)}</span><span class="module-label">${esc(chapter.label)}</span></div>
            <h3>${esc(chapter.title)}</h3>
            <p>${esc(chapter.summary)}</p>
            <div class="module-foot">
              <span class="module-counts"><b>${chapter.bankTotal}</b> 道习题 · 模考 <b>${chapter.blueprintTotal}</b> 题</span>
              <span class="module-actions">
                <a href="#/review">速览</a>
                <a href="#/practice" data-action="practice-chapter" data-chapter="${esc(chapter.id)}">练习</a>
              </span>
            </div>
          </article>`).join("")}
        </div>
      </section>

      <section class="api-callout">
        <div class="api-callout-copy">
          <span class="eyebrow">OPEN QUIZ API</span>
          <h2>题库，也可以接入你的应用。</h2>
          <p>${embeddedApi
            ? "当前在线预览为纯静态站点：题库与判分都在浏览器中运行，学习记录只保存在本机。仓库另附零依赖 Node.js REST 习题接口与 OpenAPI 文档，克隆后运行 npm start 即可调用。"
            : "开放的 JSON 习题接口：按模块、题型随机抽题，提交作答后由服务端判分；还可以创建按蓝图组卷的 66 题模拟试卷。"}</p>
          <a class="btn btn-ghost" href="#/api">${icon("api")} 查看接口文档 ${icon("arrow-right")}</a>
        </div>
        <div class="api-terminal" aria-hidden="true">
          ${embeddedApi
            ? `<span class="api-terminal-line"><span class="prompt">›</span>node server.mjs  # Node.js 版 REST API</span>
          <span class="api-terminal-line"><span class="dim">#</span> 浏览器内本地引擎已在运行</span>
          <span class="api-terminal-line"><span class="prompt">›</span>npm start</span>
          <span class="api-terminal-line"><span class="dim">#</span> 在线版：抽题、判分、组卷均在本机完成</span>`
            : `<span class="api-terminal-line"><span class="prompt">$</span>curl "/api/questions?chapter=m2&amp;limit=5"</span>
          <span class="api-terminal-line"><span class="dim">#</span> 返回题干、选项、答案与解析</span>
          <span class="api-terminal-line"><span class="prompt">$</span>curl -X POST "/api/exams"</span>
          <span class="api-terminal-line"><span class="dim">#</span> 按蓝图随机组卷，交卷后统一判分</span>`}
        </div>
      </section>
    </div>`;
  }

  /* ------------------------------ 章节练习 ------------------------------ */

  function availableCount(chapterId, typeId) {
    let total = 0;
    for (const chapter of state.meta?.chapters || []) {
      if (chapterId !== "all" && chapter.id !== chapterId) continue;
      for (const type of state.meta?.types || []) {
        if (typeId !== "all" && type.id !== typeId) continue;
        total += Number(chapter.bankCounts?.[type.id] || 0);
      }
    }
    return total;
  }

  function renderPracticeSetup() {
    const filters = ui.practice;
    if (filters.chapter !== "all" && !state.meta.chapters.some((chapter) => chapter.id === filters.chapter)) filters.chapter = "all";
    if (filters.type !== "all" && !state.meta.types.some((type) => type.id === filters.type)) filters.type = "all";
    if (![10, 20, 30].includes(Number(filters.count))) filters.count = 10;

    const countOptions = [10, 20, 30].map((count) => `<option value="${count}" ${Number(filters.count) === count ? "selected" : ""}>${count} 题</option>`).join("");
    const typeOptions = `<option value="all" ${filters.type === "all" ? "selected" : ""}>全部题型</option>` + state.meta.types.map((type) => `<option value="${esc(type.id)}" ${filters.type === type.id ? "selected" : ""}>${esc(type.name)}</option>`).join("");
    const chapterOptions = `<option value="all" ${filters.chapter === "all" ? "selected" : ""}>全部模块</option>` + state.meta.chapters.map((chapter) => `<option value="${esc(chapter.id)}" ${filters.chapter === chapter.id ? "selected" : ""}>${esc(chapter.label)} · ${esc(chapter.title)}</option>`).join("");

    return `<div class="container">
      ${pageHeading("FOCUSED PRACTICE", "章节练习", "自由选择模块、题型与题量，确认后立即查看答案与解析。答错的题会自动进入错题本。", `${icon("zap")} 即时反馈 · 自动归错`)}
      <div class="practice-setup-grid">
        <section class="panel setup-panel" data-view="practice-setup">
          <div class="panel-kicker"><span class="step-mark">STEP 01</span>定制本次练习</div>
          <label class="field">
            <span class="field-label">${icon("layers")} 模块范围</span>
            <span class="select-wrap">
              <select class="select-input" data-practice-filter="chapter" aria-label="选择模块范围">${chapterOptions}</select>
              <span class="select-caret">${icon("chevron-down")}</span>
            </span>
          </label>
          <div class="form-grid">
            <label class="field">
              <span class="field-label">${icon("list")} 题型</span>
              <span class="select-wrap">
                <select class="select-input" data-practice-filter="type" aria-label="选择题型">${typeOptions}</select>
                <span class="select-caret">${icon("chevron-down")}</span>
              </span>
            </label>
            <label class="field">
              <span class="field-label">${icon("target")} 本次题量</span>
              <span class="select-wrap">
                <select class="select-input" data-practice-filter="count" aria-label="选择题量">${countOptions}</select>
                <span class="select-caret">${icon("chevron-down")}</span>
              </span>
            </label>
          </div>
          <div class="availability-card">
            <div class="availability-number"><strong id="availableCount">${availableCount(filters.chapter, filters.type)}</strong><em>道</em></div>
            <p class="availability-copy" id="availabilityHint">正在计算可抽题量…</p>
          </div>
          <button type="button" class="btn btn-primary btn-wide" id="startPracticeBtn" data-action="start-practice">
            <span data-practice-start-label>开始随机练习</span>${icon("arrow-right")}
          </button>
        </section>
        <aside class="dark-panel how-card">
          <span class="eyebrow">HOW IT WORKS</span>
          <h2>练习，不止于对答案。</h2>
          <p>每一道题都配有考点出处与解析，答错自动归档，方便之后回看和重练。</p>
          <ol class="how-list">
            <li class="how-step"><span class="how-num">01</span><div><h3>先选范围，再抽题</h3><p>按模块、题型和题量随机抽取，最多可选 30 题。</p></div></li>
            <li class="how-step"><span class="how-num">02</span><div><h3>确认之后，即时反馈</h3><p>提交后立刻显示正误、正确答案和考点解析。</p></div></li>
            <li class="how-step"><span class="how-num">03</span><div><h3>答错自动归档</h3><p>错题会进入错题本，之后可以单题重做或集中重练。</p></div></li>
          </ol>
          <p class="how-note">键盘小提示：数字键或 A–F 选择，Enter 确认 / 下一题。</p>
        </aside>
      </div>
    </div>`;
  }

  function updatePracticeControls() {
    const setup = document.querySelector('[data-view="practice-setup"]');
    if (!setup) return;
    const available = availableCount(ui.practice.chapter, ui.practice.type);
    const count = Math.min(Number(ui.practice.count) || 10, available);
    const availableEl = document.getElementById("availableCount");
    const hintEl = document.getElementById("availabilityHint");
    const button = document.getElementById("startPracticeBtn");
    const label = button?.querySelector("[data-practice-start-label]");
    if (availableEl) availableEl.textContent = String(available);
    if (hintEl) {
      hintEl.innerHTML = count > 0
        ? `实际将抽取 <b>${count}</b> 题。题量取“本次题量”与“可抽题量”的较小值，题目顺序随机。`
        : "当前范围内没有可抽取的题目，请换一个模块或题型。";
    }
    if (button) button.disabled = count === 0;
    if (label) label.textContent = count > 0 ? `开始随机练习 · ${count} 题` : "当前范围暂无题目";
  }

  function renderPractice() {
    const practice = store.practice;
    if (practice && practice.finished) return renderPracticeSummary(practice);
    if (practice) return renderPracticeSession(practice);
    return renderPracticeSetup();
  }

  function renderPracticeSession(practice) {
    const q = practice.questions[practice.index];
    if (!q) return renderPracticeSetup();
    const outcome = practice.outcomes[q.id] || null;
    const selected = outcome ? outcome.selected : (practice.selected || []);
    const displayQuestion = outcome ? { ...q, answer: outcome.answer, explanation: outcome.explanation, source: outcome.source } : q;
    const chapter = chapterInfo(q.chapter);
    const type = typeInfo(q.type);
    const counts = practiceCounts(practice);
    const total = practice.questions.length;
    const allAnswered = practiceAllAnswered(practice);
    const isLast = practice.index === total - 1;
    const outstanding = total - counts.answered;
    const nextLabel = !isLast ? "下一题" : allAnswered ? "查看练习小结" : `继续未答（${outstanding}）`;

    return `<div class="container session-page">
      <div class="session-top">
        <button type="button" class="back-button" data-action="practice-exit">${icon("arrow-left")} 退出本次练习</button>
        <div class="session-title">
          <span class="eyebrow">FOCUSED PRACTICE</span>
          <h1>${esc(practice.config.title)}</h1>
        </div>
        <span class="session-count">第 <b>${practice.index + 1}</b> / ${total} 题</span>
      </div>
      <div class="practice-layout">
        <article class="question-card">
          <div class="question-meta">
            <span class="type-pill type-${esc(q.type)}">${esc(type.short)}</span>
            <span class="question-points">${type.points} 分</span>
            <span class="meta-dot"></span>
            <span class="question-chapter">${esc(chapter.label)}</span>
            <span class="meta-dot"></span>
            <span class="question-source">${esc(q.tag || q.source || "")}</span>
          </div>
          <h2 class="question-stem">${esc(q.stem)}</h2>
          ${renderOptionButtons(displayQuestion, selected, { action: "practice-option", reveal: Boolean(outcome), disabled: Boolean(outcome), multi: q.type === "multi" })}
          <div class="question-footer">
            <span class="key-hint">${outcome ? "已自动保存 · Enter 继续" : `快捷键 1–${Math.min(6, q.options.length)} 选择 · Enter 确认`}</span>
            ${outcome
              ? `<button type="button" class="btn btn-primary" data-action="practice-next">${esc(nextLabel)} ${icon("arrow-right")}</button>`
              : `<button type="button" class="btn btn-primary" data-action="practice-confirm" ${selected.length === 0 ? "disabled" : ""}>确认答案 ${icon("arrow-right")}</button>`}
          </div>
          ${outcome ? feedbackHtml(outcome) : ""}
        </article>
        <aside class="session-aside">
          <div class="aside-card">
            <div class="progress-head">
              <div><span class="eyebrow">SESSION</span><h3>本次进度</h3></div>
              <span class="progress-numbers">${counts.answered}<small> / ${total}</small></span>
            </div>
            <div class="progress-bar"><i class="progress-fill" style="width:${percentOf(counts.answered, total)}%"></i></div>
            <div class="mini-result-grid">
              <div class="mini-result correct"><span>答对</span><strong>${counts.correct}</strong></div>
              <div class="mini-result wrong"><span>答错</span><strong>${counts.wrong}</strong></div>
            </div>
            <div class="number-grid">
              ${practice.questions.map((item, index) => {
                const itemOutcome = practice.outcomes[item.id];
                const cls = [
                  index === practice.index ? " bubble-current" : "",
                  itemOutcome ? (itemOutcome.correct ? " bubble-correct" : " bubble-wrong") : ""
                ].join("");
                const label = `第 ${index + 1} 题${itemOutcome ? (itemOutcome.correct ? "，已答对" : "，已答错") : "，未作答"}${index === practice.index ? "，当前题" : ""}`;
                return `<button type="button" class="number-bubble${cls}" data-action="practice-jump" data-index="${index}" aria-label="${esc(label)}">${index + 1}</button>`;
              }).join("")}
            </div>
            <p class="aside-note">答错的题会自动收入错题本。全部答完后，可以查看本次练习小结。</p>
            ${allAnswered
              ? `<button type="button" class="btn btn-primary btn-wide" data-action="practice-finish">查看练习小结 ${icon("arrow-right")}</button>`
              : `<button type="button" class="btn btn-outline btn-wide" disabled>完成全部题目后可看小结</button>`}
          </div>
        </aside>
      </div>
    </div>`;
  }

  function renderPracticeSummary(practice) {
    const counts = practiceCounts(practice);
    const total = practice.questions.length;
    const accuracy = total ? Math.round((counts.correct / total) * 100) : 0;
    const duration = Math.max(0, Math.round(((practice.finishedAt || Date.now()) - practice.startedAt) / 1000));
    const wrongItems = practice.questions
      .map((q, index) => ({ q, index }))
      .filter(({ q }) => practice.outcomes[q.id] && !practice.outcomes[q.id].correct)
      .map(({ q, index }) => ({ ...practice.outcomes[q.id], number: index + 1, stem: q.stem, options: q.options, type: q.type }));
    const headline = accuracy >= 90 ? "这一组，练得很稳。" : accuracy >= 70 ? "基础在成形，继续巩固。" : accuracy >= 60 ? "再加一把劲，把错题吃透。" : "别急，先把错题弄明白。";

    return `<div class="container session-page">
      <div class="result-hero">
        <div class="result-hero-copy">
          <span class="eyebrow">PRACTICE COMPLETE</span>
          <h1>${headline}</h1>
          <p>${esc(practice.config.title)} · 共 ${total} 题 · ${esc(formatDateTime(practice.finishedAt))}</p>
          <div class="result-meta-row"><span>答对 <b>${counts.correct}</b> 题</span><span>答错 <b>${counts.wrong}</b> 题</span><span>用时 <b>${esc(formatLongDuration(duration))}</b></span></div>
        </div>
        <div class="result-score">
          <div class="score-ring" style="--score:${accuracy}"><div><strong>${accuracy}</strong><span>% 正确率</span></div></div>
          <small class="${accuracy >= 60 ? "pass" : "fail"}">${accuracy >= 60 ? "练习完成" : "再巩固一轮"}</small>
        </div>
      </div>
      <div class="result-stats">
        <div class="result-stat"><span class="stat-icon tone-red">${icon("list")}</span><div><span>本次题量</span><strong>${total}<small>题</small></strong></div></div>
        <div class="result-stat"><span class="stat-icon tone-green">${icon("check")}</span><div><span>答对</span><strong>${counts.correct}<small>题</small></strong></div></div>
        <div class="result-stat"><span class="stat-icon tone-gold">${icon("x")}</span><div><span>答错</span><strong>${counts.wrong}<small>题</small></strong></div></div>
        <div class="result-stat"><span class="stat-icon tone-plum">${icon("clock")}</span><div><span>用时</span><strong style="font-size:18px">${esc(formatLongDuration(duration))}</strong></div></div>
      </div>
      ${wrongItems.length ? `<section class="result-section">
        <div class="result-section-head"><div><span class="eyebrow">REVIEW</span><h2>需要回看的题</h2><p>先把错题背后的考点弄明白，再开始下一组。</p></div></div>
        <div class="review-list">
          ${wrongItems.map((item) => reviewQuestionHtml(item, true)).join("")}
        </div>
      </section>` : `<div class="result-empty" style="margin-bottom:18px">这一组全部答对，保持这个节奏。</div>`}
      <div class="result-actions">
        <button type="button" class="btn btn-primary" data-action="practice-new">${icon("refresh")} 再练一组</button>
        <a class="btn btn-outline" href="#/wrong">${icon("wrong")} 去错题本</a>
        <a class="btn btn-text push" href="#/home">返回首页</a>
      </div>
    </div>`;
  }

  /* ------------------------------ 模拟考试 ------------------------------ */

  function renderExam() {
    return store.activeExam ? renderExamSession(store.activeExam) : renderExamLanding();
  }

  function renderExamLanding() {
    const meta = state.meta;
    const exam = meta.exam;
    return `<div class="container exam-page">
      ${pageHeading("MOCK EXAM", "模拟考试", "按 10 个研习模块与题型结构随机组卷。先安心作答，交卷后统一判分，并生成逐题解析与模块表现。", `${icon("shield")} 全真结构 · 自动判分`)}
      <div class="exam-landing-grid">
        <section class="panel exam-intro">
          <span class="eyebrow">READY WHEN YOU ARE</span>
          <h2>一张卷，${exam.questionCount} 题，${exam.totalScore} 分。<br>把复习变成一次诊断。</h2>
          <p>每次组卷都遵循同一张考试蓝图：题量、题型和模块分布固定，抽到的题目随机。交卷后会看到成绩、逐题解析，以及各模块的答题表现。</p>
          <ul class="feature-list">
            <li>${icon("check")} 随机但不跑偏：逐模块、逐题型抽取</li>
            <li>${icon("check")} 交卷即判分：多选、少选、错选均不得分</li>
            <li>${icon("check")} 逐题解析：正确答案、考点与出处</li>
            <li>${icon("check")} 自动归档：错题和未答题进入错题本</li>
          </ul>
          <button type="button" class="btn btn-primary" data-action="start-exam">${icon("sparkle")} 随机组卷并开始 ${icon("arrow-right")}</button>
          <p class="mini-note">${icon("clock")} 建议用时 ${exam.suggestedMinutes} 分钟 · 自由计时 · ${esc(String(exam.format || "闭卷机考"))}结构 · 机考成绩占学生总评 ${esc(String(exam.courseWeight ?? 40))}%（以任课教师通知为准）</p>
        </section>
        <aside class="dark-panel exam-rules-card">
          <span class="eyebrow">EXAM BLUEPRINT</span>
          <h2>一份稳定的结构</h2>
          <p>${exam.questionCount} 题 · 满分 ${exam.totalScore} 分 · 建议 ${exam.suggestedMinutes} 分钟</p>
          <ul class="rule-list">
            ${meta.types.map((type) => `<li class="rule-row"><span>${esc(type.name)}</span><b>${blueprintCount(type.id)} 题 × ${type.points} 分</b></li>`).join("")}
          </ul>
          <div class="rules-chapters">
            ${meta.chapters.map((chapter) => `<div class="rules-chapter"><span>${esc(chapter.label)} · ${esc(chapter.title)}</span><b>${chapter.blueprintTotal} 题</b></div>`).join("")}
          </div>
        </aside>
      </div>
    </div>`;
  }

  function renderExamSession(active) {
    const exam = active.exam;
    const total = exam.questions.length;
    const index = Math.min(Math.max(0, active.current), total - 1);
    const q = exam.questions[index];
    const selected = Array.isArray(active.answers?.[q.id]) ? active.answers[q.id] : [];
    const isMarked = Array.isArray(active.marked) && active.marked.includes(q.id);
    const answeredCount = exam.questions.filter((question) => (active.answers?.[question.id] || []).length > 0).length;
    const chapter = chapterInfo(q.chapter);
    const type = typeInfo(q.type);
    const isLast = index === total - 1;

    return `<div class="container exam-page">
      <div class="exam-top">
        <div class="exam-title-wrap">
          <h1>模拟考试</h1>
          <span class="tag">随机组卷</span>
          <p class="exam-subtitle">${esc(String(exam.settings?.questionCount || total))} 题 · 满分 ${esc(String(exam.settings?.totalScore || 100))} 分 · 建议 ${esc(String(exam.settings?.suggestedMinutes || 90))} 分钟</p>
        </div>
        <div class="exam-tools">
          <span class="timer-pill">${icon("clock")}<span id="examTimer">00:00</span><small>已用时</small></span>
          <button type="button" class="btn btn-text" data-action="exam-pause">${icon("arrow-left")} 暂存退出</button>
        </div>
      </div>
      <div class="exam-progress">
        <span>已完成 <b>${answeredCount}</b> / ${total}</span>
        <span class="progress-bar"><i class="progress-fill" style="width:${percentOf(answeredCount, total)}%"></i></span>
        <span class="exam-progress-right">满分 ${esc(String(exam.settings?.totalScore || 100))} 分</span>
      </div>
      <div class="exam-layout">
        <article class="question-card exam-question">
          <div class="question-meta">
            <span class="type-pill type-${esc(q.type)}">${esc(type.short)}</span>
            <span class="question-points">${q.points} 分</span>
            <span class="meta-dot"></span>
            <span class="question-chapter">${esc(chapter.label)}</span>
            <span class="meta-dot"></span>
            <span class="question-source">${esc(q.tag || q.source || "")}</span>
            <span class="exam-flag-wrap">
              <button type="button" class="flag-button${isMarked ? " flag-active" : ""}" data-action="exam-flag" aria-pressed="${isMarked}">${icon("flag")} ${isMarked ? "已标记" : "标记"}</button>
            </span>
          </div>
          <h2 class="question-stem">${esc(q.stem)}</h2>
          ${renderOptionButtons(q, selected, { action: "exam-option", disabled: false, multi: q.type === "multi" })}
          <div class="question-footer exam-question-footer">
            <div class="footer-button-group">
              <button type="button" class="btn btn-outline btn-sm" data-action="exam-prev" ${index === 0 ? "disabled" : ""}>${icon("arrow-left")} 上一题</button>
            </div>
            <span class="exam-key-hint">快捷键 1–4 选择 · ← → 翻题</span>
            <div class="footer-button-group">
              <button type="button" class="btn btn-primary" data-action="exam-next">${isLast ? "交卷并查看成绩" : `下一题 ${icon("arrow-right")}`}</button>
            </div>
          </div>
        </article>
        <aside class="exam-side">
          <div class="answer-sheet">
            <div class="sheet-head">
              <div><span class="eyebrow">ANSWER SHEET</span><h2>答题卡</h2></div>
              <span class="sheet-count">${answeredCount}<span style="color:var(--muted);font-weight:400"> / ${total}</span></span>
            </div>
            ${(exam.sections || []).map((section) => {
              const sectionQuestions = exam.questions
                .map((question, questionIndex) => ({ question, questionIndex }))
                .filter(({ question }) => question.number >= section.from && question.number <= section.to);
              return `<div class="sheet-section">
                <div class="sheet-section-head"><span>${esc(section.name)}</span><small>${section.count} 题</small></div>
                <div class="sheet-bubbles">
                  ${sectionQuestions.map(({ question, questionIndex }) => {
                    const isAnswered = (active.answers?.[question.id] || []).length > 0;
                    const isCurrent = questionIndex === index;
                    const marked = Array.isArray(active.marked) && active.marked.includes(question.id);
                    const cls = `${isAnswered ? " bubble-answered" : ""}${isCurrent ? " bubble-current" : ""}${marked ? " bubble-marked" : ""}`;
                    const label = `第 ${question.number} 题，${isAnswered ? "已作答" : "未作答"}${marked ? "，已标记" : ""}${isCurrent ? "，当前题" : ""}`;
                    return `<button type="button" class="sheet-bubble${cls}" data-action="exam-jump" data-index="${questionIndex}" aria-label="${esc(label)}" ${isCurrent ? 'aria-current="true"' : ""}>${question.number}</button>`;
                  }).join("")}
                </div>
              </div>`;
            }).join("")}
            <div class="sheet-legend">
              <span class="legend-item"><i class="legend-dot answered"></i>已答</span>
              <span class="legend-item"><i class="legend-dot current"></i>当前</span>
              <span class="legend-item"><i class="legend-dot marked"></i>标记</span>
            </div>
            <button type="button" class="btn btn-primary btn-wide" data-action="exam-submit">${icon("check")} 交卷并查看成绩</button>
            <p class="sheet-note">交卷前可随时返回修改；交卷后自动判分。</p>
          </div>
        </aside>
      </div>
    </div>`;
  }

  function startExamTimer() {
    const active = store.activeExam;
    const el = document.getElementById("examTimer");
    if (!active || !el) return;
    const tick = () => {
      if (!document.body.contains(el)) return;
      el.textContent = formatClock((Date.now() - (active.startedAt || Date.now())) / 1000);
    };
    tick();
    timerInterval = window.setInterval(tick, 1000);
  }

  function clearTimers() {
    if (timerInterval) {
      window.clearInterval(timerInterval);
      timerInterval = 0;
    }
  }

  function completeExam(result) {
    for (const item of result.results) recordAttempt(item);
    const wrongAnswers = result.results.filter((item) => !item.correct).length;
    store.archive = [result, ...store.archive.filter((item) => item.examId !== result.examId)].slice(0, 6);
    store.lastResultId = result.examId;
    addHistory({
      id: `exam_history_${result.examId}`,
      kind: "exam",
      refId: result.examId,
      title: "全真模拟考试",
      at: result.submittedAt,
      durationSeconds: result.durationSeconds,
      score: result.score,
      totalScore: result.totalScore,
      correctCount: result.correctCount,
      questionCount: result.questionCount,
      accuracy: result.accuracy
    });
    store.activeExam = null;
    ui.resultExamId = null;
    ui.resultFilter = wrongAnswers ? "wrong" : "all";
    saveStore();
    examSubmitting = false;
    go("#/result");
    showToast("已交卷，成绩与解析已生成", "success");
  }

  /* ------------------------------ 成绩报告 ------------------------------ */

  function findResultForView() {
    if (routeParams.id) {
      const exact = store.archive.find((result) => result.examId === routeParams.id);
      if (exact) return exact;
    }
    return store.archive.find((result) => result.examId === store.lastResultId) || store.archive[0] || null;
  }

  function resultHeadline(score, totalScore) {
    const ratio = totalScore ? (score / totalScore) * 100 : 0;
    if (ratio >= 95) return "这一张，答得很漂亮。";
    if (ratio >= 85) return "基础扎实，继续保持。";
    if (ratio >= 70) return "稳步推进，再加一把劲。";
    if (ratio >= 60) return "及格线已过，继续巩固。";
    return "把错题吃透，再练一轮。";
  }

  function renderResult() {
    const result = findResultForView();
    if (!result) {
      return `<div class="container result-page">
        <div class="empty-state">
          <div class="empty-icon">${icon("award")}</div>
          <h2>还没有可查看的成绩</h2>
          <p>完成一次模拟考试后，这里会生成成绩报告与逐题解析。</p>
          <div class="empty-actions"><a class="btn btn-primary" href="#/exam">去模拟考试 ${icon("arrow-right")}</a></div>
        </div>
      </div>`;
    }

    if (ui.resultExamId !== result.examId) {
      ui.resultExamId = result.examId;
      ui.resultFilter = result.results.some((item) => !item.correct) ? "wrong" : "all";
    }

    const scorePercent = result.totalScore ? Math.round((result.score / result.totalScore) * 100) : 0;
    const chapterLabel = (id) => chapterInfo(id).label;
    const wrongResults = result.results.filter((item) => !item.correct);
    const visibleResults = ui.resultFilter === "wrong" ? wrongResults : result.results;
    const filterWrong = ui.resultFilter === "wrong";
    const chaptersWithStats = result.chapterStats || [];
    const typesWithStats = result.typeStats || [];

    return `<div class="container result-page">
      <section class="result-hero">
        <div class="result-hero-copy">
          <span class="eyebrow">EXAM RESULT</span>
          <h1>${resultHeadline(result.score, result.totalScore)}</h1>
          <p>${esc(formatDateTime(result.submittedAt))} · 全真模拟考试 · 用时 ${esc(formatLongDuration(result.durationSeconds))}</p>
          <div class="result-meta-row"><span>答对 <b>${result.correctCount}</b> / ${result.questionCount} 题</span><span>未答 <b>${result.blankCount}</b> 题</span><span>得分 <b>${result.score}</b> / ${result.totalScore}</span></div>
        </div>
        <div class="result-score">
          <div class="score-ring" style="--score:${scorePercent}"><div><strong>${result.score}</strong><span>/ ${result.totalScore} 分</span></div></div>
          <small class="${result.passed ? "pass" : "fail"}">${result.passed ? "已达及格线" : "未达及格线"}</small>
        </div>
      </section>

      <section class="result-stats" aria-label="成绩概览">
        <div class="result-stat"><span class="stat-icon tone-green">${icon("target")}</span><div><span>正确率</span><strong>${result.accuracy}<small>%</small></strong></div></div>
        <div class="result-stat"><span class="stat-icon tone-red">${icon("check")}</span><div><span>答对</span><strong>${result.correctCount}<small>题</small></strong></div></div>
        <div class="result-stat"><span class="stat-icon tone-gold">${icon("flag")}</span><div><span>未答</span><strong>${result.blankCount}<small>题</small></strong></div></div>
        <div class="result-stat"><span class="stat-icon tone-plum">${icon("clock")}</span><div><span>用时</span><strong style="font-size:18px">${esc(formatLongDuration(result.durationSeconds))}</strong></div></div>
      </section>

      <section class="result-breakdown">
        <div class="breakdown-card">
          <h3>${icon("list")} 题型表现</h3>
          <div class="breakdown-list">
            ${typesWithStats.map((stat) => {
              const type = typeInfo(stat.id);
              return `<div class="breakdown-row"><span>${esc(type.name)}</span><b>${stat.correct} / ${stat.total} 题 <em>· ${stat.score} / ${stat.maxScore} 分</em></b><div class="breakdown-track"><i style="width:${percentOf(stat.correct, stat.total)}%"></i></div></div>`;
            }).join("")}
          </div>
        </div>
        <div class="breakdown-card">
          <h3>${icon("layers")} 模块表现</h3>
          <div class="breakdown-list">
            ${chaptersWithStats.map((stat) => `<div class="breakdown-row"><span>${esc(chapterLabel(stat.id))}</span><b>${stat.correct} / ${stat.total} 题 <em>· ${stat.score} / ${stat.maxScore} 分</em></b><div class="breakdown-track"><i style="width:${percentOf(stat.correct, stat.total)}%"></i></div></div>`).join("")}
          </div>
        </div>
      </section>

      <section class="result-section">
        <div class="result-section-head">
          <div><span class="eyebrow">REVIEW</span><h2>逐题回看</h2><p>${filterWrong ? "错题与未答题的解析已展开，已答对的题可以在“全部题目”中查看。" : "所有题目的答案与解析都在这里，答对的题默认折叠。"}</p></div>
          <div class="segmented" role="group" aria-label="筛选试题">
            <button type="button" class="${filterWrong ? "is-active" : ""}" data-action="result-filter" data-filter="wrong" aria-pressed="${filterWrong}">错题与未答 ${wrongResults.length}</button>
            <button type="button" class="${!filterWrong ? "is-active" : ""}" data-action="result-filter" data-filter="all" aria-pressed="${!filterWrong}">全部题目 ${result.questionCount}</button>
          </div>
        </div>
        ${visibleResults.length
          ? `<div class="review-list">${visibleResults.map((item) => reviewQuestionHtml(item, filterWrong || !item.correct)).join("")}</div>`
          : `<div class="result-empty">本次没有错题，全部答对。<button type="button" class="btn btn-text" data-action="result-filter" data-filter="all">查看全部题目</button></div>`}
      </section>

      <div class="result-actions">
        <button type="button" class="btn btn-primary" data-action="start-exam">${icon("refresh")} 再练一套</button>
        <a class="btn btn-outline" href="#/wrong">${icon("wrong")} 去错题本</a>
        <a class="btn btn-text push" href="#/home">返回首页</a>
      </div>
    </div>`;
  }

  /* ------------------------------ 错题本 ------------------------------ */

  function filteredWrongEntries() {
    return getWrongEntries().filter((entry) => {
      if (ui.wrong.chapter !== "all" && entry.question.chapter !== ui.wrong.chapter) return false;
      if (ui.wrong.type !== "all" && entry.question.type !== ui.wrong.type) return false;
      return true;
    });
  }

  function wrongCardHtml(entry) {
    const question = entry.question;
    const type = typeInfo(question.type);
    const chapter = chapterInfo(question.chapter);
    const isOpen = ui.wrong.expanded.has(entry.id);
    const mastered = isMasteredEntry(entry);
    const selected = Array.isArray(entry.lastSelected) ? entry.lastSelected : [];
    return `<article class="wrong-card${isOpen ? " is-open" : ""}">
      <button type="button" class="wrong-card-head" data-action="wrong-toggle" data-id="${esc(entry.id)}" aria-expanded="${isOpen}">
        <span class="wrong-main">
          <span class="wrong-tags">
            <span class="type-pill type-${esc(question.type)}">${esc(type.short)}</span>
            <span class="tag">${esc(chapter.label)}</span>
            <span class="tag">${esc(question.tag || "错题")}</span>
            <span class="wrong-badge">错 ${entry.wrongCount} 次</span>
            ${mastered ? `<span class="mastered-tag">${icon("check")} 上次回练已答对</span>` : ""}
          </span>
          <span class="wrong-question-title">${esc(question.stem)}</span>
          <span class="wrong-meta">上次作答：<b>${esc(formatAnswerList(selected))}</b> · ${esc(formatDateTime(entry.lastAttemptAt || entry.addedAt))}</span>
        </span>
        <span class="wrong-chevron">${icon("chevron-down")}</span>
      </button>
      ${isOpen ? `<div class="wrong-body">
        ${renderOptionButtons(question, selected, { reveal: true, disabled: true, dimOthers: true, multi: question.type === "multi" })}
        <div class="review-answers">
          <span>上次作答 <b class="${mastered ? "right-answer" : "wrong-answer"}">${esc(formatAnswerList(selected))}</b></span>
          <span>正确答案 <b class="right-answer">${esc(formatAnswerList(question.answer))}</b></span>
        </div>
        ${explanationHtml(question)}
        <div class="wrong-foot">
          <button type="button" class="btn btn-primary btn-sm" data-action="wrong-retry-one" data-id="${esc(entry.id)}">${icon("refresh")} 重做本题</button>
          <button type="button" class="btn btn-text" data-action="wrong-remove" data-id="${esc(entry.id)}">${icon("check")} 已掌握，移出错题本</button>
          <span class="wrong-note">答对后仍会保留，直到你手动移出。</span>
        </div>
      </div>` : ""}
    </article>`;
  }

  function renderWrong() {
    const allEntries = getWrongEntries();
    const entries = filteredWrongEntries();
    const filterKey = `${ui.wrong.chapter}|${ui.wrong.type}`;
    if (ui.wrong.filterKey !== filterKey) {
      ui.wrong.filterKey = filterKey;
      ui.wrong.expanded = new Set(entries.length ? [entries[0].id] : []);
    }
    if (!(ui.wrong.expanded instanceof Set)) ui.wrong.expanded = new Set();

    const chapters = state.meta.chapters;
    const types = state.meta.types;
    const chapterOptions = `<option value="all" ${ui.wrong.chapter === "all" ? "selected" : ""}>全部模块</option>` + chapters.map((chapter) => `<option value="${esc(chapter.id)}" ${ui.wrong.chapter === chapter.id ? "selected" : ""}>${esc(chapter.label)} · ${esc(chapter.title)}</option>`).join("");
    const typeOptions = `<option value="all" ${ui.wrong.type === "all" ? "selected" : ""}>全部题型</option>` + types.map((type) => `<option value="${esc(type.id)}" ${ui.wrong.type === type.id ? "selected" : ""}>${esc(type.name)}</option>`).join("");

    return `<div class="container wrong-page">
      <header class="page-heading">
        <div>
          <span class="eyebrow">MISTAKE NOTEBOOK</span>
          <div class="wrong-title-row"><h1>错题本</h1><span class="wrong-count-badge">${allEntries.length}</span></div>
          <p>错题不是负担，而是下一次提分的路线图。这里保留上次选项、正确答案与考点解析，可单题重做，也可集中重练。</p>
        </div>
        <span class="heading-badge">${icon("bookmark")} 自动收录 · 本地保存</span>
      </header>

      ${allEntries.length === 0
        ? `<div class="empty-state">
            <div class="empty-icon">${icon("wrong")}</div>
            <h2>错题本还是空的</h2>
            <p>在章节练习或模拟考试中答错、未答的题目会自动收录到这里，方便之后回顾和重练。</p>
            <div class="empty-actions"><a class="btn btn-primary" href="#/practice">去章节练习 ${icon("arrow-right")}</a><button type="button" class="btn btn-outline" data-action="start-exam">${icon("exam")} 去模拟考试</button></div>
          </div>`
        : `<div class="wrong-tools">
            <label class="filter-inline">模块 <select class="filter-select" data-wrong-filter="chapter" aria-label="按模块筛选错题">${chapterOptions}</select></label>
            <label class="filter-inline">题型 <select class="filter-select" data-wrong-filter="type" aria-label="按题型筛选错题">${typeOptions}</select></label>
            <span class="wrong-showing">显示 <b>${entries.length}</b> / ${allEntries.length} 题</span>
            <div class="wrong-actions">
              <button type="button" class="btn btn-primary btn-sm" data-action="wrong-retry-all" ${entries.length === 0 ? "disabled" : ""}>${icon("refresh")} 开始重练（${entries.length}）</button>
              <button type="button" class="btn btn-outline btn-sm" data-action="wrong-reset-filters">重置筛选</button>
              <button type="button" class="btn btn-danger-ghost btn-sm" data-action="wrong-clear">${icon("trash")} 清空错题本</button>
            </div>
          </div>
          ${entries.length === 0
            ? `<div class="empty-state"><div class="empty-icon">${icon("layers")}</div><h2>当前筛选下没有错题</h2><p>换一个模块或题型看看，或者重置筛选查看全部错题。</p><div class="empty-actions"><button type="button" class="btn btn-outline" data-action="wrong-reset-filters">重置筛选</button></div></div>`
            : `<div class="wrong-list">${entries.map(wrongCardHtml).join("")}</div>`}`}
    </div>`;
  }

  /* ------------------------------ 学习报告 ------------------------------ */

  function renderScoreChart(examHistory) {
    const rows = examHistory
      .slice()
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .slice(-8);
    if (!rows.length) {
      return `<div class="chart-empty">${icon("trend")}<span>完成一次模拟考试后，这里会出现成绩轨迹。</span><a href="#/exam">去模考 →</a></div>`;
    }

    const width = 640;
    const height = 240;
    const left = 36;
    const right = 16;
    const top = 22;
    const bottom = 42;
    const innerWidth = width - left - right;
    const innerHeight = height - top - bottom;
    const n = rows.length;
    const pointX = (index) => n === 1 ? left + innerWidth / 2 : left + (innerWidth * index) / (n - 1);
    const pointY = (score, totalScore) => top + innerHeight * (1 - Math.max(0, Math.min(100, (Number(score) / Number(totalScore || 100)) * 100)) / 100);
    const points = rows.map((row, index) => ({
      x: pointX(index),
      y: pointY(row.score, row.totalScore),
      pct: Math.max(0, Math.min(100, (Number(row.score) / Number(row.totalScore || 100)) * 100)),
      row,
      index
    }));

    const gridParts = [];
    for (let value = 0; value <= 100; value += 20) {
      const y = top + innerHeight * (1 - value / 100);
      gridParts.push(`<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#e8dccb" stroke-width="1" ${value === 60 ? 'stroke-dasharray="4 4"' : ""}/>`);
      gridParts.push(`<text x="${left - 9}" y="${y + 4}" text-anchor="end" font-size="10" fill="#9b8879" font-family="Arial, 'Microsoft YaHei', sans-serif">${value}</text>`);
    }
    gridParts.push(`<text x="${width - right}" y="${top + innerHeight * 0.4 - 6}" text-anchor="end" font-size="9.5" fill="#b08a50" font-family="Arial, 'Microsoft YaHei', sans-serif">及格线 60</text>`);

    const line = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
    const areaPath = points.length > 1
      ? `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} ${points.slice(1).map((point) => `L ${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ")} L ${points[points.length - 1].x.toFixed(1)} ${(top + innerHeight).toFixed(1)} L ${points[0].x.toFixed(1)} ${(top + innerHeight).toFixed(1)} Z`
      : "";

    const step = n <= 5 ? 1 : Math.ceil(n / 5);
    const labels = points.map((point, index) => {
      const show = n <= 5 || index === 0 || index === n - 1 || index % step === 0;
      if (!show) return "";
      let anchor = "middle";
      if (point.x < left + 22) anchor = "start";
      else if (point.x > width - right - 22) anchor = "end";
      return `<text x="${point.x.toFixed(1)}" y="${height - 14}" text-anchor="${anchor}" font-size="10" fill="#9b8879" font-family="Arial, 'Microsoft YaHei', sans-serif">${esc(formatShortDate(point.row.at))}</text>`;
    }).join("");

    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="最近 ${n} 次模拟考试成绩折线图">
      <defs>
        <linearGradient id="scoreArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#b34a3c" stop-opacity=".2"/>
          <stop offset="1" stop-color="#b34a3c" stop-opacity=".01"/>
        </linearGradient>
      </defs>
      ${gridParts.join("")}
      ${areaPath ? `<path d="${areaPath}" fill="url(#scoreArea)"/>` : ""}
      ${points.length > 1 ? `<polyline points="${line}" fill="none" stroke="#9b2e23" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
      ${points.map((point) => `<g><circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="4.5" fill="#fffaf2" stroke="#9b2e23" stroke-width="2.4"/><title>${esc(formatDateTime(point.row.at))} · ${point.row.score} / ${point.row.totalScore} 分</title><text x="${point.x.toFixed(1)}" y="${(point.y - 11).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#6d1c18" font-family="Arial, 'Microsoft YaHei', sans-serif">${point.row.score}</text></g>`).join("")}
      ${labels}
    </svg>`;
  }

  function historyHtml() {
    const history = (store.history || []).slice(0, 8);
    if (!history.length) return `<p class="history-empty">还没有学习记录。完成一次练习或模考后，会在这里留下足迹。</p>`;
    return `<ul class="history-list">${history.map((entry) => {
      const isExam = entry.kind === "exam";
      const archived = isExam && store.archive.some((result) => result.examId === entry.refId);
      const iconName = isExam ? "exam" : "practice";
      const tone = isExam ? "red" : "green";
      return `<li class="history-item">
        <span class="history-icon tone-${tone}">${icon(iconName)}</span>
        <span class="history-copy">
          <span class="history-title">${esc(entry.title || (isExam ? "全真模拟考试" : "章节练习"))}</span>
          <span class="history-meta">${esc(formatDateTime(entry.at))} · ${esc(formatLongDuration(entry.durationSeconds || 0))}${isExam ? "" : ` · ${esc(String(entry.questionCount || 0))} 题`}</span>
        </span>
        <span class="history-right">
          ${isExam
            ? `<span class="history-score">${esc(String(entry.score ?? 0))}<small> / ${esc(String(entry.totalScore ?? 100))}</small></span>${archived ? `<a href="#/result?id=${encodeURIComponent(entry.refId)}">查看解析</a>` : ""}`
            : `<span class="history-score">${esc(String(entry.accuracy ?? 0))}<small>%</small></span><small>${esc(String(entry.correctCount ?? 0))} / ${esc(String(entry.questionCount ?? 0))} 正确</small>`}
        </span>
      </li>`;
    }).join("")}</ul>`;
  }

  function reportSuggestionHtml() {
    const chapters = state.meta.chapters;
    const attempted = chapters.map((chapter) => {
      const stat = store.stats.byChapter?.[chapter.id] || emptyCounter();
      return { chapter, stat, accuracy: stat.answered ? stat.correct / stat.answered : 0 };
    }).filter((item) => item.stat.answered > 0).sort((a, b) => a.accuracy - b.accuracy);
    if (!attempted.length) {
      return `<div class="suggestion-card">
        <span class="suggestion-icon">${icon("sparkle")}</span>
        <div class="suggestion-copy"><h3>先完成一组练习，报告才会有“诊断”。</h3><p>做错的知识点会自动进入错题本；练习和模考的判题记录会累计到这里，帮你找到最该先补的专题。</p><a class="btn btn-primary btn-sm" href="#/practice">开始章节练习 ${icon("arrow-right")}</a></div>
      </div>`;
    }
    const weakest = attempted[0];
    const pct = Math.round(weakest.accuracy * 100);
    const strong = pct >= 85;
    return `<div class="suggestion-card">
      <span class="suggestion-icon">${strong ? icon("award") : icon("target")}</span>
      <div class="suggestion-copy">
        <h3>${strong ? "整体掌握不错，继续保持。" : `建议优先巩固：${esc(weakest.chapter.label)} · ${esc(weakest.chapter.title)}`}</h3>
        <p>${strong ? `当前有作答记录的最低模块正确率为 ${pct}%，可以继续用模考检验综合表现。` : `该专题当前正确率为 ${pct}%（${weakest.stat.correct} / ${weakest.stat.answered}）。建议先回看考点速览，再做一组专项练习。`}</p>
        <div class="footer-button-group">
          <button type="button" class="btn btn-primary btn-sm" data-action="practice-chapter" data-chapter="${esc(weakest.chapter.id)}">定制专项练习 ${icon("arrow-right")}</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="review-chapter" data-chapter="${esc(weakest.chapter.id)}">回看考点</button>
        </div>
      </div>
    </div>`;
  }

  function renderReport() {
    const stats = store.stats;
    const examHistory = getExamHistory();
    const average = examHistory.length ? roundOne(examHistory.reduce((sum, item) => sum + Number(item.score || 0), 0) / examHistory.length) : null;
    const accuracy = stats.answered ? roundOne((stats.correct / stats.answered) * 100) : 0;

    return `<div class="container report-page">
      ${pageHeading("STUDY REPORT", "学习报告", "把每一次练习和模考留下的记录，整理成可以行动的复习建议。所有记录只保存在当前浏览器。", `${icon("trend")} 本地数据 · 随时可导出`)}
      <section class="report-stat-grid" aria-label="学习统计">
        <div class="stat-card"><span class="stat-icon tone-red">${icon("database")}</span><div class="stat-copy"><span class="stat-label">累计判题</span><span class="stat-value">${stats.answered}<small>题</small></span><span class="stat-note">练习与模考合计</span></div></div>
        <div class="stat-card"><span class="stat-icon tone-green">${icon("target")}</span><div class="stat-copy"><span class="stat-label">总正确率</span><span class="stat-value">${accuracy}<small>%</small></span><span class="stat-note">共答对 ${stats.correct} 题</span></div></div>
        <div class="stat-card"><span class="stat-icon tone-gold">${icon("award")}</span><div class="stat-copy"><span class="stat-label">模考平均分</span><span class="stat-value">${average === null ? "—" : average}${average === null ? "" : "<small>分</small>"}</span><span class="stat-note">${examHistory.length} 场模拟考试</span></div></div>
        <div class="stat-card"><span class="stat-icon tone-plum">${icon("wrong")}</span><div class="stat-copy"><span class="stat-label">待巩固错题</span><span class="stat-value">${wrongCount()}<small>道</small></span><span class="stat-note">来自练习与模考</span></div></div>
      </section>

      ${reportSuggestionHtml()}

      <div class="report-grid" style="margin-top:17px">
        <section class="report-panel">
          <div class="report-panel-head"><div><span class="eyebrow">SCORE TREND</span><h3>模拟考试成绩轨迹</h3><p>最近 ${Math.min(8, examHistory.length)} 次模考，满分 100 分</p></div><span>${examHistory.length} 场</span></div>
          <div class="chart-box">${renderScoreChart(examHistory)}</div>
        </section>
        <section class="report-panel">
          <div class="report-panel-head"><div><span class="eyebrow">BY QUESTION TYPE</span><h3>题型正确率</h3><p>基于已经判分的全部作答</p></div></div>
          <div class="type-accuracy-grid">
            ${state.meta.types.map((type, index) => {
              const stat = stats.byType?.[type.id] || emptyCounter();
              const pct = stat.answered ? Math.round((stat.correct / stat.answered) * 100) : null;
              const colors = ["#9b2e23", "#c2924e", "#2e7663"];
              return `<div class="type-accuracy">
                <span class="type-accuracy-label"><span class="type-pill type-${esc(type.id)}">${esc(type.short)}</span>${esc(type.name)}</span>
                <span class="type-accuracy-value">${pct === null ? "—" : `${pct}%`} <small>${stat.correct} / ${stat.answered}</small></span>
                <span class="meter"><i class="meter-fill" style="width:${pct || 0}%;background:${colors[index] || "#9b2e23"}"></i></span>
              </div>`;
            }).join("")}
          </div>
        </section>
      </div>

      <div class="report-lower">
        <section class="report-panel">
          <div class="report-panel-head"><div><span class="eyebrow">CHAPTER MASTERY</span><h3>模块掌握度</h3><p>正确率越低，越值得优先回看</p></div></div>
          <div class="chapter-meter-list">
            ${state.meta.chapters.map((chapter) => {
              const stat = stats.byChapter?.[chapter.id] || emptyCounter();
              const pct = stat.answered ? Math.round((stat.correct / stat.answered) * 100) : null;
              return `<div class="chapter-meter-item">
                <div class="chapter-meter-head"><span><b>${esc(chapter.label)}</b>${esc(chapter.title)}</span><em>${pct === null ? "尚未练习" : `${pct}%`}</em></div>
                <div class="chapter-meter"><i class="chapter-meter-fill" style="width:${pct || 0}%"></i></div>
              </div>`;
            }).join("")}
          </div>
        </section>
        <section class="report-panel">
          <div class="report-panel-head"><div><span class="eyebrow">RECENT ACTIVITY</span><h3>最近学习</h3><p>练习与模考记录</p></div></div>
          ${historyHtml()}
        </section>
      </div>

      <div class="data-tools">
        <p><strong>数据只保存在当前浏览器。</strong>换设备或清理缓存前，可以先导出 JSON 备份；接口不会收集你的个人作答记录。</p>
        <div class="data-actions">
          <button type="button" class="btn btn-outline btn-sm" data-action="export-data">${icon("download")} 导出学习数据</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-action="reset-data">${icon("trash")} 清空本地记录</button>
        </div>
      </div>
    </div>`;
  }

  /* ------------------------------ 考点速览 ------------------------------ */

  function renderReview() {
    if (!state.review?.modules?.length) {
      return `<div class="container review-page">
        <div class="empty-state"><div class="empty-icon">${icon("book")}</div><h2>考点速览暂时没有加载出来</h2><p>${esc(state.reviewError || "请检查服务是否正常")}</p><div class="empty-actions"><button type="button" class="btn btn-primary" data-action="retry-boot">${icon("refresh")} 重新加载</button></div></div>
      </div>`;
    }
    const modules = state.review.modules;
    const requestedOpen = ui.reviewOpenId || "intro";
    const textbook = state.meta.course.textbook;
    const textbookNote = textbook
      ? `本页依据${textbook.publisher}《${textbook.title}》整理。${textbook.scope}。本页是学习摘要，不替代教材原文。`
      : "按学习主题整理为十个研习模块；本页是学习摘要，不替代教材原文。";
    return `<div class="container review-page">
      ${pageHeading("QUICK REVIEW", "考点速览", "把十个研习模块的核心表述收拢成一张复习地图。先理解，再记忆，最后用练习检验。", `${icon("book")} 10 个模块 · 考前速览`)}
      <div class="review-intro-note">${icon("sparkle")}<span>${esc(textbookNote)}</span></div>
      <div class="review-list">
        ${modules.map((module, index) => {
          const chapter = chapterInfo(module.id);
          const open = module.id === requestedOpen;
          return `<details class="review-card" ${open ? "open" : ""} style="--accent:${esc(chapter.accent)}">
            <summary class="review-summary">
              <span class="review-index">${pad2(index + 1)}</span>
              <span class="review-heading">
                <span class="eyebrow">${esc(module.label)}</span>
                <span class="review-title">${esc(module.title)}</span>
                <span class="review-summary-text">${esc(module.summary)}</span>
              </span>
              <span class="review-chevron">${icon("chevron-down")}</span>
            </summary>
            <div class="review-content">
              <div class="keyword-row">${(module.keywords || []).map((keyword) => `<span class="keyword">${esc(keyword)}</span>`).join("")}</div>
              <div class="points-grid">
                ${(module.points || []).map((point, pointIndex) => `<div class="point-card"><span class="point-num">${pad2(pointIndex + 1)}</span><h3>${esc(point.title)}</h3><p>${esc(point.body)}</p></div>`).join("")}
              </div>
              <div class="review-bottom">
                <div class="quote-card">
                  <blockquote>“${esc(module.quote?.text || "")}”</blockquote>
                  <cite>—— ${esc(module.quote?.from || "")}</cite>
                </div>
                <div class="exam-tip">${icon("target")}<div><h4>备考提示</h4><p>${esc(module.examTip || "")}</p></div></div>
              </div>
              <div class="review-actions">
                <a class="btn btn-primary btn-sm" href="#/practice" data-action="practice-chapter" data-chapter="${esc(module.id)}">定制本专题练习 ${icon("arrow-right")}</a>
              </div>
            </div>
          </details>`;
        }).join("")}
      </div>
    </div>`;
  }

  /* ------------------------------ 习题 API 文档 ------------------------------ */

  function codeBlock(code, caption = "bash") {
    return `<div class="code-wrap">
      <div class="code-caption"><span class="dot"></span>${esc(caption)}</div>
      <button type="button" class="code-copy" data-action="copy-code">${icon("copy")} 复制</button>
      <pre><code>${esc(code)}</code></pre>
    </div>`;
  }

  function renderApi() {
    const origin = window.location.origin;
    const localPreview = Boolean(embeddedApi);
    const apiBase = localPreview ? "http://127.0.0.1:4173/api" : `${origin}/api`;
    const curlQuestions = `curl "${apiBase}/questions?chapter=m2&type=single&limit=3&random=true&includeAnswer=false"`;
    const curlGrade = `curl -X POST "${apiBase}/grade" \\
  -H "Content-Type: application/json" \\
  -d '{"items":[{"questionId":"m2-s06","selected":[0]}]}'`;
    const curlExam = `curl -X POST "${apiBase}/exams" -H "Content-Type: application/json" -d '{}'`;
    const apiDescription = localPreview
      ? "当前页面是 GitHub Pages 纯静态在线版：题库内置在浏览器中，页面里的抽题、判分、组卷与交卷均由本地引擎即时完成，不会上传作答。仓库同时附带零依赖 Node.js 服务，克隆后运行 npm start 即可获得完整的 REST 习题接口（下面的 curl 示例与 OpenAPI 文档均针对该服务）。"
      : "一套可以直接接入刷题应用、小程序或教学平台的 JSON 习题接口。无需密钥，所有接口支持跨域（CORS）。";
    const apiBadge = `${icon("api")} ${localPreview ? "纯静态 · 本地引擎" : "REST · JSON · CORS"}`;
    const baseUrlLabel = localPreview ? "运行方式" : "Base URL";
    const baseUrlCard = localPreview
      ? `<strong>浏览器内本地引擎</strong><code>题库内置 · 无需后端</code>`
      : `<strong>${esc(origin)}<code style="display:inline">/api</code></strong>`;
    const quickstartNote = localPreview
      ? "以下 curl 示例针对仓库自带的 Node.js 服务：在项目目录运行 npm start 后即可直接复制执行。GitHub Pages 只能托管静态文件，不能直接响应这些 REST 请求；右侧的「在线试一试」按钮由浏览器内本地引擎响应。"
      : "下面的请求可以直接复制运行。抽取练习时，建议用 <code>includeAnswer=false</code> 隐藏答案，再通过 <code>POST /api/grade</code> 交给服务端判分。";
    const playgroundIntro = localPreview
      ? "点击按钮调用内置本地引擎，响应格式与 Node.js 版 API 一致，结果会显示在下面。"
      : "点击按钮发出真实请求，响应会显示在下面。";
    const playgroundFootnote = localPreview
      ? `“创建试卷”会占用一个 ${state.meta.exam.questionCount} 题会话；本地引擎的试卷会话与判分结果保存在当前浏览器中，24 小时内有效。`
      : `“创建试卷”会占用一个 ${state.meta.exam.questionCount} 题会话；返回的题目不含答案。`;
    const sessionNote = localPreview
      ? "在线预览版中，组卷会话与判分结果保存在当前浏览器的本地存储里（24 小时内有效，清除浏览器数据会丢失）；Node.js 版则保存在服务进程内。"
      : "组卷会话保存在当前服务进程内，24 小时内有效；服务重启后需要重新组卷。";
    const apiLinksHtml = localPreview
      ? `<a href="openapi.json" target="_blank" rel="noopener">${icon("external")} OpenAPI 规范</a>`
      : `<a href="openapi.json" target="_blank" rel="noopener">${icon("external")} OpenAPI 规范</a>
              <a href="/api/health" target="_blank" rel="noopener">${icon("target")} 健康检查</a>
              <a href="/api/meta" target="_blank" rel="noopener">${icon("database")} 元数据</a>`;
    const endpoints = [
      ["GET", "/api/health", "服务状态、版本与题库数量"],
      ["GET", "/api/meta", "课程信息、模块、题型、蓝图与题库统计"],
      ["GET", "/api/chapters", "十个研习模块及其可抽题量"],
      ["GET", "/api/questions", "按模块、题型、题量检索或随机抽题"],
      ["GET", "/api/questions/:id", "按题目 ID 获取单题"],
      ["POST", "/api/grade", "提交作答，逐题判分并返回解析"],
      ["POST", "/api/exams", "按考试蓝图随机生成 66 题试卷（不含答案）"],
      ["GET", "/api/exams/:id", "重新取得尚未过期的试卷"],
      ["POST", "/api/exams/:id/submit", "交卷判分，返回成绩、题型/模块统计与逐题解析"],
      ["GET", "/api/exams/:id/result", "读取已提交试卷的判分结果"],
      ["GET", "/api/review", "考点速览的学习摘要（标题、要点、提示）"],
      ["GET", "/openapi.json", "OpenAPI 3.0 规范文件"]
    ];
    const paramRows = [
      ["chapter", "string", "模块 id，多个用英文逗号分隔：intro, m1, m2, m3, m4, ch5, ch6, ch7, ch8"],
      ["type", "string", "题型：single、multi、judge；多个用逗号分隔"],
      ["limit", "integer", "返回数量，默认 20，最大 200"],
      ["offset", "integer", "分页偏移，默认 0"],
      ["random", "boolean", "是否随机打乱后抽取，默认 false"],
      ["seed", "string", "配合 random 使用的随机种子，可复现同一组题序"],
      ["includeAnswer", "boolean", "默认 true；设为 false 时隐藏 answer 与 explanation"],
      ["ids", "string", "按题目 id 精确筛选，多个用逗号分隔（最多 200 题）"],
      ["q", "string", "在题干、选项、标签和出处中搜索关键词"]
    ];

    return `<div class="container api-page">
      ${pageHeading("QUIZ API", "习题接口", apiDescription, apiBadge)}
      <div class="api-overview-grid">
        <div class="api-info-card"><span>${icon("external")} ${baseUrlLabel}</span>${baseUrlCard}</div>
        <div class="api-info-card"><span>${icon("database")} 题库规模</span><strong>${state.meta.stats.questionCount} 道习题</strong><code>${state.meta.stats.chapterCount} 个模块 · 3 种题型 · ${state.meta.exam.questionCount} 题模考蓝图</code></div>
        <div class="api-info-card"><span>${icon("shield")} 调用约定</span><strong>开放 · 无需鉴权</strong><code>一次最多 200 题 · 试卷会话 24 小时有效</code></div>
      </div>

      <div class="api-layout">
        <div class="api-main">
          <section class="api-section">
            <h2>${icon("zap")} 快速开始</h2>
            <p>${quickstartNote}</p>
            <h3>1 · 随机抽取 3 道单选题（不返回答案）</h3>
            ${codeBlock(curlQuestions, "curl · 取题")}
            <h3>2 · 提交作答并判分</h3>
            ${codeBlock(curlGrade, "curl · 判分")}
            <h3>3 · 按蓝图随机组一套试卷</h3>
            ${codeBlock(curlExam, "curl · 组卷")}
          </section>

          <section class="api-section">
            <h2>${icon("list")} 接口一览</h2>
            <div class="table-scroll">
              <table class="endpoint-table">
                <thead><tr><th>接口</th><th>说明</th></tr></thead>
                <tbody>
                  ${endpoints.map(([method, path, description]) => `<tr><td><span class="method ${method === "GET" ? "get" : "post"}">${method}</span> <code>${esc(path)}</code></td><td>${esc(description)}</td></tr>`).join("")}
                </tbody>
              </table>
            </div>
          </section>

          <section class="api-section">
            <h2>${icon("database")} 取题参数</h2>
            <p><code>GET /api/questions</code> 的参数全部可选。不传任何参数时，按题库顺序返回前 20 题。</p>
            <div class="table-scroll">
              <table class="param-table">
                <thead><tr><th>参数</th><th>类型</th><th>说明</th></tr></thead>
                <tbody>${paramRows.map(([name, type, description]) => `<tr><td><code>${esc(name)}</code></td><td>${esc(type)}</td><td>${esc(description)}</td></tr>`).join("")}</tbody>
              </table>
            </div>
            <p>题目对象包含 <code>id</code>、<code>chapter</code>、<code>type</code>、<code>stem</code>、<code>options</code>、<code>answer</code>（选项下标数组）、<code>explanation</code>、<code>source</code> 和 <code>tag</code>。</p>
          </section>

          <section class="api-section">
            <h2>${icon("shield")} 约定与错误</h2>
            <div class="api-steps">
              <div class="api-step"><span class="how-num">1</span><div><h3>作答格式</h3><p><code>selected</code> 推荐使用从 0 开始的选项下标数组，如 <code>[0, 2]</code>；也接受字母 <code>["A", "C"]</code> 或 <code>"A,C"</code>。多选题必须与正确答案完全一致才得分。</p></div></div>
      <div class="api-step"><span class="how-num">2</span><div><h3>判分与准确率</h3><p><code>accuracy</code> 为 0–100 的百分数（保留一位小数）。<code>score</code> 按当前题型分值累计（本课程为单选 1.5 分、多选 2 分、判断 1 分）；<code>/api/grade</code> 的分数仅供练习参考。</p></div></div>
              <div class="api-step"><span class="how-num">3</span><div><h3>试卷会话</h3><p><code>POST /api/exams</code> 返回的试卷不包含答案。${sessionNote}</p></div></div>
              <div class="api-step"><span class="how-num">4</span><div><h3>统一错误结构</h3><p>成功响应使用 <code>data</code>；失败响应为 <code>{"error":{"code":"…","message":"…"}}</code>，并配合 400 / 404 / 405 等 HTTP 状态码。</p></div></div>
            </div>
          </section>
        </div>

        <aside class="api-side">
          <div class="panel playground">
            <h2>${icon("play")} 在线试一试</h2>
            <p>${playgroundIntro}</p>
            <div class="playground-actions">
              <button type="button" class="btn btn-outline" data-action="api-try" data-kind="health">健康检查</button>
              <button type="button" class="btn btn-outline" data-action="api-try" data-kind="meta">课程元数据</button>
              <button type="button" class="btn btn-outline" data-action="api-try" data-kind="random">随机一题</button>
              <button type="button" class="btn btn-outline" data-action="api-try" data-kind="grade">提交判分</button>
              <button type="button" class="btn btn-outline" data-action="api-try" data-kind="exam">创建试卷</button>
            </div>
            <pre class="playground-output" id="apiOutput">// 点击上方按钮，看看接口返回了什么。</pre>
            <p class="playground-note">${playgroundFootnote}</p>
          </div>

          <section class="api-section">
            <h2>${icon("shield")} 接入提示</h2>
            <ul>
              <li><strong>刷题模式：</strong>用 <code>includeAnswer=false</code> 取题，再用 <code>POST /api/grade</code> 判分。</li>
              <li><strong>考试模式：</strong><code>POST /api/exams</code> 组卷，把 <code>answers</code> 以题目 id 为键提交。</li>
              <li><strong>多选规则：</strong>多选、少选、错选均不得分；<code>selected</code> 顺序不影响判分。</li>
              <li><strong>跨域：</strong>已允许 <code>*</code> 来源与 <code>Content-Type</code> 请求头，可从其他页面直接调用。</li>
            </ul>
            <div class="api-links">
              ${apiLinksHtml}
            </div>
          </section>

          <section class="api-section">
            <h2>${icon("trend")} 组卷结构</h2>
            <ul>
              ${state.meta.types.map((type) => `<li><strong>${esc(type.name)}：</strong>${blueprintCount(type.id)} 题 × ${type.points} 分 = ${blueprintCount(type.id) * type.points} 分</li>`).join("")}
              <li><strong>合计：</strong>${state.meta.exam.questionCount} 题，${state.meta.exam.totalScore} 分；按模块权重分布。</li>
            </ul>
            <p class="playground-note" style="margin-top:11px">更多字段见 <a class="text-link" href="openapi.json" target="_blank" rel="noopener">OpenAPI 3.0 描述文件</a>。</p>
          </section>
        </aside>
      </div>
    </div>`;
  }

  function renderStateError() {
    const localPreview = Boolean(embeddedApi);
    return `<div class="container state-page">
      <div class="state-card">
        <div class="state-icon">${icon("alert")}</div>
        <h1>题库还没有连上</h1>
        <p>${esc(bootError || "课程数据加载失败")}。${localPreview ? "请刷新页面重试。" : "请确认习题服务正在运行，然后重新连接。"}</p>
        <div class="state-actions">
          <button type="button" class="btn btn-primary" data-action="retry-boot">${icon("refresh")} 重新连接</button>
          ${localPreview ? "" : `<a class="btn btn-outline" href="/api/health" target="_blank" rel="noopener">检查 /api/health</a>`}
        </div>
        ${localPreview ? "" : `<div class="code-hint">node server.mjs</div>`}
      </div>
    </div>`;
  }

  /* ------------------------------ 弹窗、提示与按钮状态 ------------------------------ */

  function showToast(message, tone = "info") {
    const root = document.getElementById("toast-root");
    if (!root) return;
    const node = document.createElement("div");
    node.className = `toast toast-${tone}`;
    node.innerHTML = `${icon(tone === "error" ? "alert" : tone === "success" ? "check" : "sparkle")}<span>${esc(message)}</span>`;
    root.appendChild(node);
    window.setTimeout(() => {
      node.classList.add("is-leaving");
      window.setTimeout(() => node.remove(), 240);
    }, 2600);
  }

  function setBusy(button, busy, label = "正在处理…") {
    if (!button) return;
    if (busy) {
      if (!apiBusyState.has(button)) apiBusyState.set(button, button.innerHTML);
      button.disabled = true;
      button.classList.add("is-loading");
      button.setAttribute("aria-busy", "true");
      button.innerHTML = `${icon("refresh")} ${esc(label)}`;
    } else {
      if (apiBusyState.has(button)) {
        button.innerHTML = apiBusyState.get(button);
        apiBusyState.delete(button);
      }
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
  }

  function confirmDialog(options) {
    const { title, message, confirmText = "确认", cancelText = "取消", tone = "default" } = options;
    return new Promise((resolve) => {
      const root = document.getElementById("modal-root");
      const previousFocus = document.activeElement;
      const focusCancel = tone === "danger";
      root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1">
          <div class="modal-icon">${icon(tone === "danger" ? "alert" : "shield")}</div>
          <h2 id="modalTitle">${esc(title)}</h2>
          <p>${message}</p>
          <div class="modal-actions">
            <button type="button" class="btn btn-outline" data-modal-cancel ${focusCancel ? "data-modal-autofocus" : ""}>${esc(cancelText)}</button>
            <button type="button" class="btn ${tone === "danger" ? "btn-primary" : "btn-primary"}" data-modal-confirm ${focusCancel ? "" : "data-modal-autofocus"}>${esc(confirmText)}</button>
          </div>
        </div>
      </div>`;
      const card = root.querySelector(".modal-card");
      const close = (value) => {
        document.removeEventListener("keydown", onKey, true);
        root.innerHTML = "";
        if (previousFocus && document.contains(previousFocus)) {
          try { previousFocus.focus({ preventScroll: true }); } catch { seekFocus(previousFocus); }
        }
        resolve(value);
      };
      const focusable = () => [...card.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((node) => !node.disabled);
      const onKey = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close(false);
          return;
        }
        if (event.key !== "Tab") return;
        const nodes = focusable();
        if (!nodes.length) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      };
      root.querySelector("[data-modal-cancel]").addEventListener("click", () => close(false));
      root.querySelector("[data-modal-confirm]").addEventListener("click", () => close(true));
      root.querySelector("[data-modal-backdrop]").addEventListener("click", (event) => {
        if (event.target === event.currentTarget) close(false);
      });
      document.addEventListener("keydown", onKey, true);
      window.requestAnimationFrame(() => {
        const target = card.querySelector("[data-modal-autofocus]") || card.querySelector("[data-modal-confirm]") || card;
        try { target.focus(); } catch { /* noop */ }
      });
    });
  }

  function seekFocus(node) {
    if (node && typeof node.focus === "function") node.focus();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const successful = document.execCommand("copy");
        area.remove();
        if (!successful) throw new Error("copy failed");
      }
      showToast("已复制到剪贴板", "success");
    } catch {
      showToast("复制失败，请手动选择文本后复制", "error");
    }
  }

  /* ------------------------------ 动作实现 ------------------------------ */

  async function startExamFlow(button) {
    if (store.activeExam) {
      const ok = await confirmDialog({
        title: "开始新的模拟考试？",
        message: "当前有一场未完成的模拟考试。开始新的试卷会清除现有作答，且无法恢复；已计入的学习统计和错题本不受影响。",
        confirmText: "开始新试卷"
      });
      if (!ok) return;
    }
    setBusy(button, true, "正在随机组卷…");
    try {
      const payload = await apiRequest("/exams", { method: "POST", body: {} });
      const exam = payload.data;
      store.activeExam = {
        examId: exam.id,
        exam,
        answers: {},
        marked: [],
        current: 0,
        startedAt: Date.now(),
        savedAt: Date.now()
      };
      saveStore();
      go("#/exam");
    } catch (error) {
      setBusy(button, false);
      showToast(error.message || "组卷失败，请稍后重试", "error");
    }
  }

  function selectPracticeOption(index) {
    const practice = store.practice;
    if (!practice || practice.finished) return;
    const q = practice.questions[practice.index];
    if (!q || practice.outcomes[q.id]) return;
    if (!Number.isInteger(index) || index < 0 || index >= q.options.length) return;
    const selected = new Set(practice.selected || []);
    if (q.type === "multi") {
      if (selected.has(index)) selected.delete(index);
      else selected.add(index);
      practice.selected = [...selected].sort((a, b) => a - b);
    } else {
      practice.selected = [index];
    }
    saveStore();
    repaint(true);
  }

  async function confirmPractice(button) {
    const practice = store.practice;
    if (!practice || practice.finished) return;
    const q = practice.questions[practice.index];
    if (!q || practice.outcomes[q.id]) return;
    if (!(practice.selected || []).length) {
      showToast("请先选择一个答案", "info");
      return;
    }
    const previousScroll = window.scrollY;
    setBusy(button, true, "正在判分…");
    try {
      const payload = await apiRequest("/grade", {
        method: "POST",
        body: { items: [{ questionId: q.id, selected: practice.selected }] }
      });
      const item = payload.data?.items?.[0];
      if (!item) throw new Error("判分结果为空");
      practice.outcomes[q.id] = item;
      practice.selected = [];
      recordAttempt(item);
      saveStore();
      renderRoute({ scroll: false });
      window.scrollTo(0, previousScroll);
      showToast(item.correct ? "回答正确，继续保持" : "已收入错题本，查看解析", item.correct ? "success" : "info");
    } catch (error) {
      setBusy(button, false);
      showToast(error.message || "判分失败，请稍后重试", "error");
    }
  }

  function practiceNext(button) {
    const practice = store.practice;
    if (!practice || practice.finished) return;
    const total = practice.questions.length;
    if (practice.index < total - 1) {
      practice.index += 1;
      practice.selected = [];
      saveStore();
      renderRoute();
      return;
    }
    if (!practiceAllAnswered(practice)) {
      const target = practice.questions.findIndex((question) => !practice.outcomes[question.id]);
      if (target >= 0) {
        practice.index = target;
        practice.selected = [];
        saveStore();
        renderRoute();
        showToast("已跳到第一道未作答的题目", "info");
      }
      return;
    }
    finishPractice();
  }

  function exitPracticeFlow() {
    const practice = store.practice;
    if (!practice) {
      go("#/practice");
      return Promise.resolve();
    }
    const finish = (ok) => {
      if (!ok) return;
      store.practice = null;
      saveStore();
      go("#/practice");
    };
    if (practice.finished) {
      finish(true);
      return Promise.resolve();
    }
    if (Object.keys(practice.outcomes || {}).length === 0) {
      finish(true);
      return Promise.resolve();
    }
    return confirmDialog({
      title: "退出本次练习？",
      message: "本次练习的进度与当前作答反馈将被清除。已经计入的学习统计和错题本会保留。",
      confirmText: "退出练习"
    }).then(finish);
  }

  async function practiceChapterFromElsewhere(chapterId) {
    if (store.practice) {
      if (!store.practice.finished) {
        const ok = await confirmDialog({
          title: "开始新的专项练习？",
          message: "当前有一次练习尚未完成。继续将清除本次练习进度，但已计入的学习统计和错题本会保留。",
          confirmText: "继续"
        });
        if (!ok) return;
      }
      store.practice = null;
    }
    ui.practice.chapter = chapterId;
    ui.practice.type = "all";
    ui.practice.count = 10;
    go("#/practice");
  }

  function selectExamOption(index) {
    const active = store.activeExam;
    if (!active) return;
    const q = active.exam.questions[active.current];
    if (!q || !Number.isInteger(index) || index < 0 || index >= q.options.length) return;
    const selected = new Set(active.answers[q.id] || []);
    if (q.type === "multi") {
      if (selected.has(index)) selected.delete(index);
      else selected.add(index);
      active.answers[q.id] = [...selected].sort((a, b) => a - b);
    } else {
      active.answers[q.id] = [index];
    }
    active.savedAt = Date.now();
    saveStore();
    repaint(true);
  }

  function moveExam(delta) {
    const active = store.activeExam;
    if (!active) return;
    const next = active.current + delta;
    if (next < 0 || next >= active.exam.questions.length) return;
    active.current = next;
    saveStore();
    renderRoute();
  }

  async function requestExamSubmit(button) {
    if (examSubmitting) return;
    if (document.querySelector(".modal-backdrop")) return;
    const active = store.activeExam;
    if (!active) return;
    const blankCount = active.exam.questions.filter((q) => !(active.answers?.[q.id] || []).length).length;
    const ok = await confirmDialog({
      title: "确认交卷？",
      message: blankCount > 0
        ? `还有 <strong>${blankCount}</strong> 题未作答。未作答题会按错误计分，并进入错题本。交卷后无法再修改答案。`
        : "全部题目已作答。交卷后会立即判分，并生成逐题解析与模块表现。",
      confirmText: "确认交卷"
    });
    if (!ok) return;
    examSubmitting = true;
    setBusy(button, true, "正在判分…");
    try {
      const payload = await apiRequest(`/exams/${encodeURIComponent(active.examId)}/submit`, {
        method: "POST",
        body: {
          answers: active.answers,
          durationSeconds: Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000))
        }
      });
      examSubmitting = false;
      completeExam(payload.data);
    } catch (error) {
      examSubmitting = false;
      setBusy(button, false);
      if (error.code === "EXAM_NOT_FOUND") {
        store.activeExam = null;
        saveStore();
        renderRoute();
        showToast("试卷会话已过期，请重新组卷", "error");
      } else {
        showToast(error.message || "交卷失败，请稍后重试", "error");
      }
    }
  }

  /* ------------------------------ 全局事件 ------------------------------ */

  function parseLocation() {
    const raw = window.location.hash.replace(/^#\/?/, "");
    const [pathPart, queryPart = ""] = raw.split("?");
    const segments = pathPart.split("/").filter(Boolean);
    const name = segments[0] || "home";
    const params = Object.fromEntries(new URLSearchParams(queryPart));
    return { name, params };
  }

  function routeToNav(route) {
    if (route === "result") return "exam";
    return ["home", "practice", "exam", "wrong", "report"].includes(route) ? route : "";
  }

  function updateNav(route) {
    const active = routeToNav(route);
    document.querySelectorAll(".nav-item").forEach((link) => {
      const on = link.dataset.nav === active;
      link.classList.toggle("is-active", on);
      if (on) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    const apiLink = document.querySelector(".header-api");
    if (apiLink) apiLink.classList.toggle("is-active", route === "api");
  }

  function go(hash) {
    if (window.location.hash === hash) {
      renderRoute();
    } else {
      window.location.hash = hash;
    }
  }

  function repaint(preserveScroll = true) {
    const y = window.scrollY;
    renderRoute({ scroll: false });
    if (preserveScroll) window.scrollTo(0, y);
  }

  function renderRoute(options = {}) {
    const scroll = options.scroll !== false;
    clearTimers();

    let parsed = parseLocation();
    const allowedRoutes = ["home", "practice", "exam", "result", "wrong", "report", "review", "api"];
    if (!allowedRoutes.includes(parsed.name)) {
      window.history.replaceState(null, "", "#/home");
      parsed = { name: "home", params: {} };
    }
    if (!window.location.hash) window.history.replaceState(null, "", "#/home");

    currentRoute = parsed.name;
    routeParams = parsed.params;
    updateNav(currentRoute);

    if (!state.meta || bootError) {
      mainEl.innerHTML = renderStateError();
      document.title = "连接失败 · 毛研社";
      if (scroll) window.scrollTo(0, 0);
      return;
    }

    let html = "";
    let title = "首页";
    switch (currentRoute) {
      case "home": html = renderHome(); title = "首页"; break;
      case "practice": html = renderPractice(); title = "章节练习"; break;
      case "exam": html = renderExam(); title = "模拟考试"; break;
      case "result": html = renderResult(); title = "成绩报告"; break;
      case "wrong": html = renderWrong(); title = "错题本"; break;
      case "report": html = renderReport(); title = "学习报告"; break;
      case "review": html = renderReview(); title = "考点速览"; break;
      case "api": html = renderApi(); title = "习题接口"; break;
      default: html = renderHome(); title = "首页";
    }

    mainEl.innerHTML = html;
    updateWrongBadge();
    if (currentRoute === "practice" && store.practice && !store.practice.finished) {
      // 当前题将在渲染后开始；这里只处理设置页
    }
    if (currentRoute === "practice" && document.querySelector('[data-view="practice-setup"]')) updatePracticeControls();
    if (currentRoute === "exam" && store.activeExam) startExamTimer();
    if (currentRoute === "review") ui.reviewOpenId = null;

    document.title = `${title} · 毛研社`;
    if (scroll) window.scrollTo(0, 0);
  }

  const actions = {
    "retry-boot": async (button) => {
      setBusy(button, true, "正在重连…");
      await loadRemoteData();
      loadStore();
      updateWrongBadge();
      setBusy(button, false);
      renderRoute({ scroll: false });
      if (bootError) showToast(embeddedApi ? "题库仍未加载成功，请刷新页面重试" : "仍然无法连接，请确认服务正在运行", "error");
    },
    "start-exam": async (button) => { await startExamFlow(button); },
    "resume-exam": () => { go("#/exam"); },
    "exam-option": (button) => { selectExamOption(Number(button.dataset.index)); },
    "exam-jump": (button) => {
      const active = store.activeExam;
      if (!active) return;
      const next = Number(button.dataset.index);
      if (!Number.isInteger(next) || next < 0 || next >= active.exam.questions.length) return;
      active.current = next;
      saveStore();
      renderRoute();
    },
    "exam-prev": () => { moveExam(-1); },
    "exam-next": (button) => {
      const active = store.activeExam;
      if (!active) return;
      if (active.current >= active.exam.questions.length - 1) return requestExamSubmit(button);
      moveExam(1);
    },
    "exam-flag": (button) => {
      const active = store.activeExam;
      if (!active) return;
      const q = active.exam.questions[active.current];
      if (!q) return;
      const set = new Set(active.marked || []);
      if (set.has(q.id)) set.delete(q.id);
      else set.add(q.id);
      active.marked = [...set];
      active.savedAt = Date.now();
      saveStore();
      repaint(true);
    },
    "exam-pause": () => {
      if (!store.activeExam) return;
      store.activeExam.savedAt = Date.now();
      saveStore();
      go("#/home");
      showToast("已暂存，可在首页继续作答", "success");
    },
    "exam-submit": async (button) => { await requestExamSubmit(button); },

    "start-practice": async (button) => { await startPracticeFromFilters(button); },
    "practice-option": (button) => { selectPracticeOption(Number(button.dataset.index)); },
    "practice-confirm": async (button) => { await confirmPractice(button); },
    "practice-next": (button) => { practiceNext(button); },
    "practice-jump": (button) => {
      const practice = store.practice;
      if (!practice) return;
      const index = Number(button.dataset.index);
      if (!Number.isInteger(index) || index < 0 || index >= practice.questions.length) return;
      practice.index = index;
      practice.selected = [];
      saveStore();
      renderRoute();
    },
    "practice-exit": () => { exitPracticeFlow(); },
    "practice-finish": () => { finishPractice(); },
    "practice-new": () => {
      store.practice = null;
      saveStore();
      go("#/practice");
    },
    "practice-chapter": async (button) => {
      await practiceChapterFromElsewhere(button.dataset.chapter);
    },

    "wrong-toggle": (button) => {
      const id = button.dataset.id;
      if (!id) return;
      if (!(ui.wrong.expanded instanceof Set)) ui.wrong.expanded = new Set();
      if (ui.wrong.expanded.has(id)) ui.wrong.expanded.delete(id);
      else ui.wrong.expanded.add(id);
      repaint(true);
    },
    "wrong-retry-one": async (button) => {
      const entry = getWrongEntries().find((item) => item.id === button.dataset.id);
      if (entry) await startWrongPractice([entry]);
    },
    "wrong-retry-all": async () => {
      await startWrongPractice(filteredWrongEntries());
    },
    "wrong-remove": (button) => {
      const id = button.dataset.id;
      if (!id || !store.wrong[id]) return;
      delete store.wrong[id];
      ui.wrong.expanded.delete(id);
      saveStore();
      repaint(true);
      showToast("已移出错题本", "success");
    },
    "wrong-clear": async () => {
      if (!Object.keys(store.wrong).length) return;
      const ok = await confirmDialog({
        title: "清空错题本？",
        message: "所有错题记录都会被移除，学习统计和模考解析不受影响。此操作无法撤销。",
        confirmText: "确认清空",
        tone: "danger"
      });
      if (!ok) return;
      store.wrong = {};
      ui.wrong.expanded = new Set();
      saveStore();
      repaint(true);
      showToast("错题本已清空", "success");
    },
    "wrong-reset-filters": () => {
      ui.wrong.chapter = "all";
      ui.wrong.type = "all";
      ui.wrong.filterKey = "";
      ui.wrong.expanded = new Set();
      renderRoute();
    },

    "result-filter": (button) => {
      const filter = button.dataset.filter === "wrong" ? "wrong" : "all";
      ui.resultFilter = filter;
      repaint(true);
    },

    "export-data": () => { exportData(); },
    "reset-data": async () => {
      const ok = await confirmDialog({
        title: "清空全部本地记录？",
        message: "错题本、学习统计、成绩归档与进行中的练习/考试都会被删除。此操作无法撤销，建议先导出备份。",
        confirmText: "确认清空",
        tone: "danger"
      });
      if (!ok) return;
      try { localStorage.removeItem(storageKey()); } catch { /* noop */ }
      store = freshStore();
      ui.wrong.expanded = new Set();
      ui.wrong.filterKey = "";
      ui.resultExamId = null;
      ui.resultFilter = "all";
      saveStore();
      updateWrongBadge();
      go("#/home");
      showToast("本地学习记录已清空", "success");
    },

    "review-chapter": (button) => {
      ui.reviewOpenId = button.dataset.chapter || "intro";
      go("#/review");
    },

    "copy-code": async (button) => {
      const code = button.closest(".code-wrap")?.querySelector("code")?.textContent || "";
      await copyText(code);
    },

    "api-try": async (button) => {
      const kind = button.dataset.kind;
      const output = document.getElementById("apiOutput");
      if (!output) return;
      output.classList.remove("is-error");
      output.textContent = "// 正在请求…";
      setBusy(button, true, "请求中…");
      try {
        let payload;
        if (kind === "health") payload = await apiRequest("/health");
        else if (kind === "meta") payload = await apiRequest("/meta");
        else if (kind === "random") payload = await apiRequest("/questions?limit=1&random=true");
        else if (kind === "grade") payload = await apiRequest("/grade", { method: "POST", body: { items: [{ questionId: "m2-s06", selected: [0] }] } });
        else if (kind === "exam") payload = await apiRequest("/exams", { method: "POST", body: {} });
        else payload = await apiRequest("/health");
        output.textContent = JSON.stringify(payload, null, 2);
        output.scrollTop = 0;
      } catch (error) {
        output.classList.add("is-error");
        output.textContent = `// 请求失败\n${error.message || "未知错误"}`;
      } finally {
        setBusy(button, false);
      }
    }
  };

  async function handleClick(event) {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    const handler = actions[action];
    if (!handler) return;
    if (target.tagName === "A") event.preventDefault();
    if (target.disabled) return;
    try {
      await handler(target, event);
    } catch (error) {
      console.error("[action]", action, error);
      showToast(error.message || "操作失败，请稍后重试", "error");
    }
  }

  function handleChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.matches("[data-practice-filter]")) {
      const key = target.dataset.practiceFilter;
      if (key === "chapter") ui.practice.chapter = target.value;
      else if (key === "type") ui.practice.type = target.value;
      else if (key === "count") ui.practice.count = Number(target.value) || 10;
      updatePracticeControls();
    } else if (target.matches("[data-wrong-filter]")) {
      const key = target.dataset.wrongFilter;
      if (key === "chapter") ui.wrong.chapter = target.value;
      else if (key === "type") ui.wrong.type = target.value;
      repaint(true);
    }
  }

  function handlePracticeKey(event) {
    const practice = store.practice;
    if (!practice || practice.finished) return;
    const q = practice.questions[practice.index];
    if (!q) return;
    const outcome = practice.outcomes[q.id];
    const activeEl = document.activeElement;
    const interactive = activeEl && ["BUTTON", "A", "SUMMARY", "SELECT", "INPUT", "TEXTAREA"].includes(activeEl.tagName);

    if (event.key === "Enter") {
      if (interactive) return;
      if (outcome) {
        event.preventDefault();
        practiceNext(null);
      } else if ((practice.selected || []).length) {
        event.preventDefault();
        confirmPractice(null);
      }
      return;
    }

    if (outcome) return;
    const index = optionIndexFromKey(event.key);
    if (index >= 0 && index < q.options.length) {
      event.preventDefault();
      selectPracticeOption(index);
    }
  }

  function handleExamKey(event) {
    const active = store.activeExam;
    if (!active) return;
    const q = active.exam.questions[active.current];
    if (!q) return;
    if (event.key === "ArrowLeft") {
      if (active.current > 0) {
        event.preventDefault();
        moveExam(-1);
      }
      return;
    }
    if (event.key === "ArrowRight") {
      if (active.current < active.exam.questions.length - 1) {
        event.preventDefault();
        moveExam(1);
      }
      return;
    }
    const index = optionIndexFromKey(event.key);
    if (index >= 0 && index < q.options.length) {
      event.preventDefault();
      selectExamOption(index);
    }
  }

  function handleKeydown(event) {
    if (document.querySelector(".modal-backdrop")) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
    if (currentRoute === "practice") handlePracticeKey(event);
    else if (currentRoute === "exam") handleExamKey(event);
  }

  function bindGlobalEvents() {
    document.addEventListener("click", handleClick);
    document.addEventListener("change", handleChange);
    document.addEventListener("keydown", handleKeydown);
    window.addEventListener("hashchange", () => renderRoute());
  }

  /* ------------------------------ 启动 ------------------------------ */

  async function boot() {
    bindGlobalEvents();
    await loadRemoteData();
    loadStore();
    updateWrongBadge();
    renderRoute({ scroll: false });
  }

  boot().catch((error) => {
    console.error("[boot]", error);
    bootError = error.message || "页面初始化失败";
    setApiStatus("offline");
    renderRoute({ scroll: false });
  });

  // 供调试与接口自检使用（不暴露写操作）
  window.__XINGHUO__ = {
    get apiBase() { return embeddedApi ? "local://quiz-api" : `${window.location.origin}/api`; },
    get route() { return currentRoute; }
  };
})();
