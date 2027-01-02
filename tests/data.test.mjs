import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadBank } from "../server.mjs";

test("题库、课程蓝图与考点速览结构完整", async () => {
  const bank = await loadBank();
  const { course, questions, review } = bank;

  assert.equal(course.course.title, "毛泽东思想和中国特色社会主义理论体系概论");
  assert.equal(course.course.textbook.publisher, "高等教育出版社");
  assert.equal(course.course.textbook.isbn, "978-7-04-059903-9");
  assert.equal(course.course.textbook.title, "毛泽东思想和中国特色社会主义理论体系概论（2023年版）");
  assert.deepEqual(course.chapters.map((chapter) => chapter.label), ["导论", "第一章", "第二章", "第三章", "第四章", "第五章", "第六章", "第七章", "第八章", "党的二十大政治报告"]);
  assert.equal(course.chapters[0].title, "马克思主义中国化时代化的历史进程与理论成果");
  assert.equal(course.chapters.find((chapter) => chapter.id === "ch5").label, "第五章");
  assert.equal(course.chapters.find((chapter) => chapter.id === "m1").title, "毛泽东思想及其历史地位");
  assert.equal(questions.length, 1144);
  assert.equal(new Set(questions.map((question) => question.id)).size, 1144);
  assert.equal(questions.filter((question) => question.source.startsWith("补充题")).length, 814);
  const importedQuestions = questions.filter((question) => question.source.startsWith("补充题"));
  assert.ok(importedQuestions.every((question) => question.explanation.length >= 50), "补充题解析应包含足够详细的知识点");
  assert.ok(importedQuestions.every((question) => !question.explanation.startsWith("本题考查")), "补充题解析不应只写“本题考查”");
  assert.equal(course.chapters.length, 10);
  assert.equal(review.modules.length, 10);
  assert.deepEqual(course.types.map((type) => type.points), [1.5, 2, 1]);
  assert.equal(course.exam.suggestedMinutes, 45);

  const typeTotal = { single: 0, multi: 0, judge: 0 };
  for (const question of questions) {
    typeTotal[question.type] += 1;
    assert.ok(question.stem.length >= 8, `${question.id}: 题干过短`);
    assert.ok(question.explanation.length >= 20, `${question.id}: 解析过短`);
    assert.ok(question.options.length >= 2, `${question.id}: 选项不足`);
    assert.equal(new Set(question.options).size, question.options.length, `${question.id}: 选项重复`);
    for (const index of question.answer) {
      assert.ok(Number.isInteger(index) && index >= 0 && index < question.options.length, `${question.id}: 答案越界`);
    }
    if (question.type === "single") assert.equal(question.answer.length, 1, `${question.id}: 单选答案数量错误`);
    if (question.type === "multi") assert.ok(question.answer.length >= 2, `${question.id}: 多选答案不足两个`);
    if (question.type === "judge") {
      assert.equal(question.answer.length, 1, `${question.id}: 判断答案数量错误`);
      assert.deepEqual(question.options, ["正确", "错误"], `${question.id}: 判断题选项错误`);
    }
  }
  assert.deepEqual(typeTotal, { single: 404, multi: 499, judge: 241 });

  let weightTotal = 0;
  let blueprintTotal = 0;
  let blueprintScore = 0;
  for (const chapter of course.chapters) {
    weightTotal += chapter.weight;
    const counts = { single: 0, multi: 0, judge: 0 };
    for (const question of questions.filter((item) => item.chapter === chapter.id)) counts[question.type] += 1;
    const expectedCounts = {
      intro: { single: 24, multi: 13, judge: 15 },
      m1: { single: 51, multi: 33, judge: 32 },
      m2: { single: 64, multi: 75, judge: 40 },
      m3: { single: 64, multi: 52, judge: 39 },
      m4: { single: 63, multi: 43, judge: 41 },
      ch5: { single: 18, multi: 18, judge: 16 },
      ch6: { single: 68, multi: 148, judge: 26 },
      ch7: { single: 20, multi: 38, judge: 12 },
      ch8: { single: 17, multi: 74, judge: 10 },
      report20: { single: 15, multi: 5, judge: 10 }
    }[chapter.id];
    assert.deepEqual(counts, expectedCounts, `${chapter.label}: 题库分布不符合预期`);

    let chapterScore = 0;
    for (const type of course.types) {
      const need = chapter.blueprint[type.id] || 0;
      blueprintTotal += need;
      blueprintScore += need * type.points;
      chapterScore += need * type.points;
      assert.ok(counts[type.id] >= need, `${chapter.label}: ${type.name} 题库不足以支撑蓝图`);
    }
    assert.equal(chapter.weight, chapterScore, `${chapter.label}: 权重应与该模块试卷分值占比一致`);
  }
  assert.equal(weightTotal, 100);
  assert.equal(blueprintTotal, 66);
  assert.equal(blueprintScore, 100);
  assert.equal(course.exam.questionCount, blueprintTotal);
  assert.equal(course.exam.totalScore, blueprintScore);
});

test("题干唯一且 OpenAPI 文档可解析", async () => {
  const bank = await loadBank();
  const stems = bank.questions.map((question) => question.stem);
  assert.equal(new Set(stems).size, stems.length, "存在重复题干");

  const raw = await readFile(new URL("../docs/openapi.json", import.meta.url), "utf8");
  const spec = JSON.parse(raw);
  assert.equal(spec.openapi, "3.0.3");
  for (const route of ["/api/health", "/api/meta", "/api/questions", "/api/questions/{id}", "/api/grade", "/api/exams", "/api/exams/{id}/submit"]) {
    assert.ok(spec.paths[route], `OpenAPI 缺少 ${route}`);
  }
});
