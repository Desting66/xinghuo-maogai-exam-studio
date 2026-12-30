import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, loadBank } from "../server.mjs";

let server;
let base;
let bank;

before(async () => {
  bank = await loadBank();
  const started = await startServer({ port: 0, host: "127.0.0.1" });
  server = started.server;
  base = `http://127.0.0.1:${started.port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    method: options.method || "GET",
    headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  let payload = null;
  const text = await response.text();
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = text; }
  }
  return { status: response.status, headers: response.headers, body: payload };
}

test("健康检查、元数据与 CORS", async () => {
  const health = await request("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.data.status, "ok");
  assert.equal(health.body.data.questionCount, 1144);

  const meta = await request("/api/meta");
  assert.equal(meta.status, 200);
  assert.equal(meta.body.data.stats.questionCount, 1144);
  assert.equal(meta.body.data.chapters.length, 10);
  assert.deepEqual(meta.body.data.stats.byType, { single: 404, multi: 499, judge: 241 });
  assert.equal(meta.body.data.chapters.reduce((sum, chapter) => sum + chapter.weight, 0), 100);

  const chapters = await request("/api/chapters");
  assert.equal(chapters.status, 200);
  assert.equal(chapters.body.data.length, 10);

  const preflight = await request("/api/grade", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-methods") || "", /POST/);

  const review = await request("/api/review");
  assert.equal(review.status, 200);
  assert.equal(review.body.data.modules.length, 10);
});

test("取题筛选、答案隐藏、随机种子与单题接口", async () => {
  const hidden = await request("/api/questions?chapter=m2&type=single&limit=200&includeAnswer=false");
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.data.length, 64);
  assert.equal(hidden.body.pagination.total, 64);
  for (const question of hidden.body.data) {
    assert.ok(question.id.startsWith("m2-s"));
    assert.equal("answer" in question, false);
    assert.equal("explanation" in question, false);
  }

  const seededA = await request("/api/questions?type=judge&limit=5&random=true&seed=review-seed");
  const seededB = await request("/api/questions?type=judge&limit=5&random=true&seed=review-seed");
  assert.equal(seededA.status, 200);
  assert.deepEqual(seededA.body.data.map((item) => item.id), seededB.body.data.map((item) => item.id));
  assert.equal(seededA.body.data[0].answer.length, 1);

  const pagination = await request("/api/questions?limit=7&offset=3");
  assert.equal(pagination.body.data.length, 7);
  assert.equal(pagination.body.pagination.offset, 3);
  assert.equal(pagination.body.pagination.total, 1144);

  const one = await request("/api/questions/m2-s06");
  assert.equal(one.status, 200);
  assert.equal(one.body.data.id, "m2-s06");
  assert.ok(Array.isArray(one.body.data.answer));
  assert.ok(one.body.data.explanation.length > 20);

  assert.equal((await request("/api/questions/not-a-question")).status, 404);
  assert.equal((await request("/api/questions?chapter=unknown")).status, 400);
  assert.equal((await request("/api/questions?type=essay")).status, 400);
  assert.equal((await request("/api/grade")).status, 405);
});

test("服务端判分：单选、多选漏选、判断错误与字母写法", async () => {
  const single = bank.questions.find((question) => question.type === "single" && question.answer[0] === 1);
  const multi = bank.questions.find((question) => question.type === "multi");
  const judge = bank.questions.find((question) => question.type === "judge");

  const result = await request("/api/grade", {
    method: "POST",
    body: {
      items: [
        { questionId: single.id, selected: "B" },
        { questionId: multi.id, selected: [multi.answer[0]] },
        { questionId: judge.id, selected: [1 - judge.answer[0]] }
      ]
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.total, 3);
  assert.equal(result.body.data.correctCount, 1);
  assert.equal(result.body.data.items[0].correct, true);
  assert.equal(result.body.data.items[1].correct, false);
  assert.equal(result.body.data.items[1].awarded, 0);
  assert.equal(result.body.data.items[2].correct, false);
  assert.equal(result.body.data.items[0].explanation, single.explanation);
  assert.deepEqual(result.body.data.items[1].answer, multi.answer);

  const allMulti = await request("/api/grade", {
    method: "POST",
    body: { questionId: multi.id, selected: multi.answer }
  });
  assert.equal(allMulti.status, 200);
  assert.equal(allMulti.body.data.items[0].correct, true);

  const empty = await request("/api/grade", { method: "POST", body: { items: [] } });
  assert.equal(empty.status, 400);
  const unknown = await request("/api/grade", {
    method: "POST",
    body: { items: [{ questionId: "does-not-exist", selected: [0] }] }
  });
  assert.equal(unknown.status, 404);
});

test("随机组卷：66 题、100 分、不含答案、同种子可复现", async () => {
  const first = await request("/api/exams", { method: "POST", body: { seed: "api-test-seed" } });
  const second = await request("/api/exams", { method: "POST", body: { seed: "api-test-seed" } });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);

  const exam = first.body.data;
  assert.equal(exam.questions.length, 66);
  assert.equal(exam.sections.reduce((sum, section) => sum + section.count, 0), 66);
  assert.deepEqual(exam.questions.map((question) => question.number), Array.from({ length: 66 }, (_, index) => index + 1));
  assert.equal(exam.questions.reduce((sum, question) => sum + question.points, 0), 100);
  assert.deepEqual(
    exam.sections.map((section) => [section.id, section.count]),
    [["single", 30], ["multi", 19], ["judge", 17]]
  );
  const examChapters = new Set(exam.questions.map((question) => question.chapter));
  for (const chapterId of ["intro", "m1", "m2", "m3", "m4", "ch5", "ch6", "ch7", "ch8", "report20"]) {
    assert.ok(examChapters.has(chapterId), `试卷未覆盖模块 ${chapterId}`);
  }
  for (const question of exam.questions) {
    assert.equal("answer" in question, false);
    assert.equal("explanation" in question, false);
    assert.ok(question.stem && question.options.length >= 2);
  }
  assert.deepEqual(first.body.data.questions.map((question) => question.id), second.body.data.questions.map((question) => question.id));

  const fetched = await request(`/api/exams/${exam.id}`);
  assert.equal(fetched.status, 200);
  assert.deepEqual(fetched.body.data.questions.map((question) => question.id), exam.questions.map((question) => question.id));

  assert.equal((await request("/api/exams/exam_missing")).status, 404);
});

test("交卷判分：满分、空卷、结果回查", async () => {
  const created = await request("/api/exams", { method: "POST", body: { seed: "full-marks-seed" } });
  const exam = created.body.data;
  const answers = Object.fromEntries(exam.questions.map((question) => [question.id, bank.byId.get(question.id).answer]));

  const submitted = await request(`/api/exams/${exam.id}/submit`, {
    method: "POST",
    body: { answers, durationSeconds: 321 }
  });
  assert.equal(submitted.status, 200);
  const result = submitted.body.data;
  assert.equal(result.score, 100);
  assert.equal(result.totalScore, 100);
  assert.equal(result.correctCount, 66);
  assert.equal(result.blankCount, 0);
  assert.equal(result.accuracy, 100);
  assert.equal(result.passed, true);
  assert.equal(result.durationSeconds, 321);
  assert.equal(result.results.length, 66);
  assert.equal(result.typeStats.find((item) => item.id === "single").score, 45);
  assert.equal(result.typeStats.find((item) => item.id === "multi").score, 38);
  assert.equal(result.typeStats.find((item) => item.id === "judge").score, 17);
  assert.equal(result.chapterStats.reduce((sum, item) => sum + item.total, 0), 66);
  assert.ok(result.results.every((item) => item.correct && Array.isArray(item.answer) && item.explanation));

  const fetchedResult = await request(`/api/exams/${exam.id}/result`);
  assert.equal(fetchedResult.status, 200);
  assert.equal(fetchedResult.body.data.score, 100);

  const emptyExam = await request("/api/exams", { method: "POST", body: {} });
  const emptyResult = await request(`/api/exams/${emptyExam.body.data.id}/submit`, { method: "POST", body: {} });
  assert.equal(emptyResult.status, 200);
  assert.equal(emptyResult.body.data.score, 0);
  assert.equal(emptyResult.body.data.correctCount, 0);
  assert.equal(emptyResult.body.data.blankCount, 66);
  assert.equal(emptyResult.body.data.passed, false);
  assert.ok(emptyResult.body.data.results.every((item) => item.selected.length === 0 && !item.correct));

  assert.equal((await request("/api/exams/missing/submit", { method: "POST", body: {} })).status, 404);
  assert.equal((await request(`/api/exams/${exam.id}/result`, { method: "DELETE" })).status, 405);
});

test("OpenAPI 文件可从服务访问且元数据与实现同步", async () => {
  const spec = await request("/openapi.json");
  assert.equal(spec.status, 200);
  assert.equal(spec.body.openapi, "3.0.3");
  assert.ok(spec.body.paths["/api/questions"]);
  const alt = await request("/api/openapi.json");
  assert.equal(alt.status, 200);
  assert.equal(alt.body.info.title, spec.body.info.title);
});
