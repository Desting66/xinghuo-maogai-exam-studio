import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import "../public/assets/quiz-local-api.js";
import { startServer } from "../server.mjs";
import { buildPages } from "../scripts/build-pages.mjs";

const { create: createLocalApi } = globalThis.XinghuoLocalApi;

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
}

function asWire(value) {
  return JSON.parse(JSON.stringify(value));
}

let server;
let base;
let bundle;
let storage;
let local;

before(async () => {
  const started = await startServer({ port: 0, host: "127.0.0.1" });
  server = started.server;
  base = `http://127.0.0.1:${started.port}`;
  const openapi = JSON.parse(await readFile(new URL("../docs/openapi.json", import.meta.url), "utf8"));
  bundle = {
    meta: started.app.meta,
    course: started.app.bank.course,
    review: started.app.bank.review,
    questions: started.app.bank.questions,
    openapi
  };
  storage = new MemoryStorage();
  local = createLocalApi(bundle, { storage });
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

async function http(pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method: options.method || "GET",
    headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = text; }
  }
  return { status: response.status, body };
}

function fullMarks(exam) {
  return Object.fromEntries(exam.questions.map((question) => {
    const source = bundle.questions.find((item) => item.id === question.id);
    return [question.id, source.answer.slice()];
  }));
}

test("本地引擎的元数据与只读接口与 Node API 一致", async () => {
  for (const endpoint of ["/meta", "/review", "/chapters", "/openapi.json"]) {
    const remote = await http(endpoint.startsWith("/openapi") ? endpoint : `/api${endpoint}`);
    const localPayload = await local.request(endpoint);
    assert.equal(remote.status, 200);
    assert.deepEqual(asWire(localPayload), remote.body, `${endpoint} 响应不一致`);
  }

  const localHealth = await local.request("/health");
  const remoteHealth = await http("/api/health");
  const { uptimeSeconds: localUptime, time: localTime, ...localHealthRest } = localHealth.data;
  const { uptimeSeconds: remoteUptime, time: remoteTime, ...remoteHealthRest } = remoteHealth.body.data;
  assert.ok(Number.isFinite(localUptime) && localUptime >= 0);
  assert.ok(!Number.isNaN(Date.parse(localTime)));
  assert.deepEqual(localHealthRest, remoteHealthRest);

  for (const query of [
    "type=judge&limit=5&random=true&seed=review-seed",
    "chapter=m2&type=single&limit=200&includeAnswer=false",
    "limit=7&offset=3",
    "ids=m2-s06,ch5-j01&includeAnswer=false",
    "q=新民主主义&limit=3"
  ]) {
    const remote = await http(`/api/questions?${query}`);
    const localPayload = await local.request(`/questions?${query}`);
    assert.equal(remote.status, 200);
    assert.deepEqual(asWire(localPayload), remote.body, `questions?${query} 响应不一致`);
  }

  const singleRemote = await http("/api/questions/m2-s06");
  const singleLocal = await local.request("/questions/m2-s06");
  assert.deepEqual(singleLocal, singleRemote.body);

  await assert.rejects(
    local.request("/questions/not-a-question"),
    (error) => error.status === 404 && error.code === "QUESTION_NOT_FOUND"
  );
  await assert.rejects(
    local.request("/questions?chapter=unknown"),
    (error) => error.status === 400 && error.code === "UNKNOWN_CHAPTER"
  );
});

test("本地判分与 Node 的 /api/grade 逐项一致", async () => {
  const single = bundle.questions.find((question) => question.type === "single" && question.answer[0] === 1);
  const multi = bundle.questions.find((question) => question.type === "multi");
  const judge = bundle.questions.find((question) => question.type === "judge");

  const body = {
    items: [
      { questionId: single.id, selected: "B" },
      { questionId: multi.id, selected: [multi.answer[0]] },
      { questionId: judge.id, selected: [1 - judge.answer[0]] }
    ]
  };
  const remote = await http("/api/grade", { method: "POST", body });
  const localPayload = await local.request("/grade", { method: "POST", body });
  assert.equal(remote.status, 200);
  assert.deepEqual(localPayload, remote.body);
  assert.equal(localPayload.data.correctCount, 1);

  const shorthand = { questionId: multi.id, selected: multi.answer };
  const shorthandRemote = await http("/api/grade", { method: "POST", body: shorthand });
  const shorthandLocal = await local.request("/grade", { method: "POST", body: shorthand });
  assert.deepEqual(shorthandLocal, shorthandRemote.body);
  assert.equal(shorthandLocal.data.items[0].correct, true);

  await assert.rejects(
    local.request("/grade", { method: "POST", body: { items: [] } }),
    (error) => error.status === 400 && error.code === "EMPTY_ITEMS"
  );
  await assert.rejects(
    local.request("/grade", { method: "POST", body: { items: [{ questionId: "does-not-exist", selected: [0] }] } }),
    (error) => error.status === 404 && error.code === "QUESTION_NOT_FOUND"
  );
  await assert.rejects(
    local.request("/grade"),
    (error) => error.status === 405 && error.code === "METHOD_NOT_ALLOWED"
  );
});

test("本地组卷与 Node 版同种子同题序且不泄露答案", async () => {
  const remote = await http("/api/exams", { method: "POST", body: { seed: "pages-parity-seed" } });
  const localPayload = await local.request("/exams", { method: "POST", body: { seed: "pages-parity-seed" } });
  assert.equal(remote.status, 201);
  const remoteExam = remote.body.data;
  const localExam = localPayload.data;

  assert.equal(localExam.questions.length, 66);
  assert.equal(localExam.sections.reduce((sum, section) => sum + section.count, 0), 66);
  assert.equal(localExam.questions.reduce((sum, question) => sum + question.points, 0), 100);
  assert.deepEqual(localExam.settings, remoteExam.settings);
  assert.deepEqual(localExam.sections, remoteExam.sections);
  assert.deepEqual(localExam.questions, remoteExam.questions);
  for (const question of localExam.questions) {
    assert.equal("answer" in question, false);
    assert.equal("explanation" in question, false);
  }
  assert.match(localExam.id, /^exam_[a-z0-9]+_[0-9a-f]{10}$/);

  const fetchedRemote = await http(`/api/exams/${remoteExam.id}`);
  const fetchedLocal = await local.request(`/exams/${localExam.id}`);
  assert.deepEqual(fetchedLocal.data.questions, fetchedRemote.body.data.questions);
  assert.deepEqual(fetchedLocal.data.sections, fetchedRemote.body.data.sections);
  assert.equal(fetchedLocal.data.id, localExam.id);

  await assert.rejects(
    local.request("/exams/exam_missing"),
    (error) => error.status === 404 && error.code === "EXAM_NOT_FOUND"
  );
});

test("本地交卷判分、结果回查与刷新后会话持久化", async () => {
  const created = await local.request("/exams", { method: "POST", body: { seed: "pages-persist-seed" } });
  const exam = created.data;

  // 模拟刷新页面：新建本地引擎实例，只共享同一个 localStorage。
  const reopened = createLocalApi(bundle, { storage });
  const fetched = await reopened.request(`/exams/${exam.id}`);
  assert.deepEqual(fetched.data.questions.map((question) => question.id), exam.questions.map((question) => question.id));

  const submitBody = { answers: fullMarks(exam), durationSeconds: 321 };
  const submitted = await reopened.request(`/exams/${exam.id}/submit`, { method: "POST", body: submitBody });
  assert.equal(submitted.data.score, 100);
  assert.equal(submitted.data.totalScore, 100);
  assert.equal(submitted.data.correctCount, 66);
  assert.equal(submitted.data.blankCount, 0);
  assert.equal(submitted.data.accuracy, 100);
  assert.equal(submitted.data.passed, true);
  assert.equal(submitted.data.durationSeconds, 321);
  assert.equal(submitted.data.typeStats.find((item) => item.id === "single").score, 45);
  assert.equal(submitted.data.typeStats.find((item) => item.id === "multi").score, 38);
  assert.equal(submitted.data.typeStats.find((item) => item.id === "judge").score, 17);

  const resultAfterReload = await createLocalApi(bundle, { storage }).request(`/exams/${exam.id}/result`);
  assert.deepEqual(resultAfterReload.data, submitted.data);

  // 同样的种子与答案在 Node 版得到一致的成绩与逐题结果（时间戳与随机试卷 id 除外）。
  const remote = await http("/api/exams", { method: "POST", body: { seed: "pages-persist-seed" } });
  const remoteSubmitted = await http(`/api/exams/${remote.body.data.id}/submit`, { method: "POST", body: submitBody });
  assert.equal(remoteSubmitted.status, 200);
  const ignoreVolatile = (result) => {
    const copy = asWire(result);
    delete copy.examId;
    delete copy.submittedAt;
    return copy;
  };
  assert.deepEqual(ignoreVolatile(submitted.data), ignoreVolatile(remoteSubmitted.body.data));

  // 空卷交卷：0 分，66 题全空。
  const emptyExam = await local.request("/exams", { method: "POST", body: { seed: "pages-empty-seed" } });
  const empty = await local.request(`/exams/${emptyExam.data.id}/submit`, { method: "POST", body: {} });
  assert.equal(empty.data.score, 0);
  assert.equal(empty.data.blankCount, 66);
  assert.equal(empty.data.passed, false);
  assert.ok(empty.data.results.every((item) => item.selected.length === 0 && !item.correct));
});

test("模拟卷权重与蓝图已按新题库调整，Node 版与在线版组卷一致", async () => {
  const expectedWeights = [5.5, 11, 10.5, 10.5, 10.5, 12, 10.5, 10.5, 10.5, 8.5];
  const expectedBlueprintTotals = [4, 7, 7, 7, 7, 8, 7, 7, 6, 6];
  const remoteMeta = await http("/api/meta");
  const localMeta = await local.request("/meta");

  for (const payload of [remoteMeta.body.data, localMeta.data]) {
    assert.equal(payload.chapters.length, 10);
    assert.equal(payload.chapters.at(-1).id, "report20");
    assert.deepEqual(payload.chapters.map((chapter) => chapter.weight), expectedWeights);
    assert.deepEqual(payload.chapters.map((chapter) => chapter.blueprintTotal), expectedBlueprintTotals);
    assert.equal(payload.chapters.reduce((sum, chapter) => sum + chapter.weight, 0), 100);
    assert.equal(payload.chapters.reduce((sum, chapter) => sum + chapter.blueprintTotal, 0), 66);
    assert.equal(payload.stats.questionCount, 1144);
    assert.deepEqual(payload.stats.byType, { single: 404, multi: 499, judge: 241 });
    assert.deepEqual(payload.types.map((type) => type.points), [1.5, 2, 1]);
    assert.equal(payload.exam.questionCount, 66);
    assert.equal(payload.exam.totalScore, 100);
    assert.equal(payload.exam.suggestedMinutes, 45);
    assert.equal(payload.exam.format, "闭卷机考");
    assert.equal(payload.exam.courseWeight, 40);
    for (const chapter of payload.chapters) {
      const score = payload.types.reduce(
        (sum, type) => sum + (chapter.blueprint[type.id] || 0) * type.points,
        0
      );
      assert.equal(chapter.weight, score, `${chapter.label}: 权重应等于该模块在试卷中的分值`);
    }
  }

  const remoteExam = (await http("/api/exams", { method: "POST", body: { seed: "weights-seed" } })).body.data;
  const localExam = (await local.request("/exams", { method: "POST", body: { seed: "weights-seed" } })).data;
  assert.deepEqual(localExam.questions.map((question) => question.id), remoteExam.questions.map((question) => question.id));
  for (const exam of [remoteExam, localExam]) {
    for (const chapter of remoteMeta.body.data.chapters) {
      const inChapter = exam.questions.filter((question) => question.chapter === chapter.id);
      assert.equal(inChapter.length, chapter.blueprintTotal, `${chapter.label}: 组卷题量与蓝图不一致`);
      for (const type of remoteMeta.body.data.types) {
        assert.equal(
          inChapter.filter((question) => question.type === type.id).length,
          chapter.blueprint[type.id] || 0,
          `${chapter.label} ${type.name}: 组卷题量与蓝图不一致`
        );
      }
      assert.equal(inChapter.reduce((sum, question) => sum + question.points, 0), chapter.weight);
    }
  }
});

test("GitHub Pages 构建产物完整且脚本按顺序加载", async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), "xinghuo-pages-"));
  try {
    const result = await buildPages({ outDir });
    assert.equal(result.files, 1144);
    assert.equal(result.outDir, path.resolve(outDir));

    const indexHtml = await readFile(path.join(outDir, "index.html"), "utf8");
    const dataAt = indexHtml.indexOf('src="assets/quiz-data.js"');
    const localApiAt = indexHtml.indexOf('src="assets/quiz-local-api.js"');
    const appAt = indexHtml.indexOf('src="assets/app.js"');
    assert.ok(dataAt > 0 && localApiAt > dataAt && appAt > localApiAt, "三个脚本的加载顺序应为 quiz-data → quiz-local-api → app");
    assert.ok(indexHtml.includes('href="openapi.json"'));
    assert.equal(indexHtml.includes('href="/openapi.json"'), false);

    const dataScript = await readFile(path.join(outDir, "assets", "quiz-data.js"), "utf8");
    const sandbox = { window: {} };
    vm.runInNewContext(dataScript, sandbox);
    const embedded = sandbox.window.__XINGHUO_QUIZ_DATA__;
    assert.equal(embedded.questions.length, 1144);
    assert.equal(embedded.meta.stats.questionCount, 1144);
    assert.equal(embedded.questions.filter((question) => question.source.startsWith("补充题")).length, 814);
    assert.equal(embedded.questions.filter((question) => question.chapter === "report20").length, 30);
    assert.equal(embedded.openapi.openapi, "3.0.3");
    assert.ok(embedded.review.modules.length === 10);

    const embeddedApi = createLocalApi(embedded, { storage: new MemoryStorage() });
    const meta = await embeddedApi.request("/meta");
    assert.equal(meta.data.stats.questionCount, 1144);
    assert.equal(meta.data.exam.questionCount, 66);
    assert.deepEqual(asWire(meta.data.chapters.map((chapter) => chapter.weight)), [5.5, 11, 10.5, 10.5, 10.5, 12, 10.5, 10.5, 10.5, 8.5]);
    const picked = await embeddedApi.request("/questions?chapter=m2&type=single&limit=200&includeAnswer=false");
    assert.equal(picked.data.length, 64);
    assert.equal("answer" in picked.data[0], false);

    for (const file of ["favicon.svg", "openapi.json", ".nojekyll", "assets/styles.css", "assets/app.js", "assets/quiz-local-api.js", "assets/mao.png"]) {
      const content = await readFile(path.join(outDir, file));
      assert.ok(content.length >= 0, `${file} 应存在`);
    }
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
