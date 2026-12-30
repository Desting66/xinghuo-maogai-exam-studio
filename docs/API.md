# 毛研社 · 习题接口文档

`毛泽东思想和中国特色社会主义理论体系概论`（2023年版）习题与模拟考试接口。内容依据高等教育出版社同名教材的导论与第一至第八章整理，并包含“党的二十大政治报告”专题；“毛泽东思想的活的灵魂”归入第一章。服务零依赖、无需鉴权、开放 CORS，默认监听 `http://127.0.0.1:4173`。

- **接口地址**：`http://127.0.0.1:4173/api`
- **数据格式**：JSON（UTF-8）
- **OpenAPI 3.0 规范**：`/openapi.json`、`/api/openapi.json`
- **在线调试页**：<http://127.0.0.1:4173/#/api>

> **在线预览说明**：<https://desting66.github.io/xinghuo-maogai-exam-studio/> 托管在 GitHub Pages 上，只能提供静态文件。在线版用浏览器内的本地引擎模拟下面的接口（抽题、判分、组卷、交卷），响应数据格式与 Node.js 版一致；本文档中的 `curl` 示例、HTTP 状态码与 CORS 说明均针对克隆仓库后运行 `npm start` 启动的 Node.js REST 服务。

> `GET /api/questions` 默认返回答案与解析。制作练习或考试时，建议传入 `includeAnswer=false`，再使用 `POST /api/grade` 由服务端判分。

## 快速开始

```bash
# 1. 看看服务状态与题库数量
curl "http://127.0.0.1:4173/api/health"

# 2. 取 3 道第二章的单选题，不返回答案
curl "http://127.0.0.1:4173/api/questions?chapter=m2&type=single&limit=3&random=true&includeAnswer=false"

# 3. 提交作答并判分
curl -X POST "http://127.0.0.1:4173/api/grade" \
  -H "Content-Type: application/json" \
  -d '{"items":[{"questionId":"m2-s06","selected":[0]}]}'

# 4. 随机组一套 66 题试卷（响应不含答案）
curl -X POST "http://127.0.0.1:4173/api/exams" \
  -H "Content-Type: application/json" -d '{}'
```

## 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务状态、版本、题库数量 |
| GET | `/api/meta` | 课程信息、模块、题型、考试蓝图与统计 |
| GET | `/api/chapters` | 十个研习模块及其题库、蓝图数量 |
| GET | `/api/questions` | 检索或随机抽取习题 |
| GET | `/api/questions/:id` | 按题目 ID 获取单题 |
| POST | `/api/grade` | 提交 1–200 道题的作答并判分 |
| POST | `/api/exams` | 按蓝图随机组卷（66 题，不含答案） |
| GET | `/api/exams/:id` | 读取尚未过期的试卷 |
| POST | `/api/exams/:id/submit` | 交卷判分，返回成绩与逐题解析 |
| GET | `/api/exams/:id/result` | 读取已提交试卷的判分结果 |
| GET | `/api/review` | 十个研习模块的考点速览数据 |
| GET | `/openapi.json` | OpenAPI 3.0 描述文件 |

所有成功响应都是 `{ "data": ... }`；`GET /api/questions` 另外带有顶层 `pagination`。错误响应：

```json
{
  "error": {
    "code": "UNKNOWN_CHAPTER",
    "message": "未知章节：x"
  }
}
```

常见状态码：`400` 参数不合法，`404` 题目/试卷不存在或过期，`405` 请求方法不允许。

## 取题：`GET /api/questions`

全部参数均可选：

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `chapter` | string | — | 模块 id，可逗号分隔：`intro,m1,m2,m3,m4,ch5,ch6,ch7,ch8` |
| `type` | string | — | `single`、`multi`、`judge`，可逗号分隔 |
| `ids` | string | — | 精确取题目 id，可逗号分隔，最多 200 题 |
| `q` | string | — | 在题干、选项、标签、出处中搜索关键词 |
| `limit` | int | `20` | 1–200 |
| `offset` | int | `0` | 分页偏移 |
| `random` | boolean | `false` | 随机打乱后取题 |
| `seed` | string | — | 随机种子；相同条件与种子可复现同一题序 |
| `includeAnswer` | boolean | `true` | `false` 时移除 `answer`、`explanation` |

响应示例（节选）：

```json
{
  "data": [
    {
      "id": "m2-s06",
      "chapter": "m2",
      "type": "single",
      "stem": "新民主主义革命理论的核心问题是（ ）。",
      "options": ["无产阶级的领导权", "武装斗争", "土地革命", "统一战线"],
      "source": "第二章 · 领导权",
      "tag": "领导权"
    }
  ],
  "pagination": {
    "total": 15,
    "limit": 1,
    "offset": 0,
    "returned": 1,
    "remaining": 14,
    "random": true,
    "includeAnswer": false
  }
}
```

带答案时，题目对象增加：

- `answer`：正确选项的 0 起始下标数组，如 `[0, 2]`
- `explanation`：考点解析

### 模块 id

| id | 模块 | 权重 | 题库 | 模考蓝图（单选/多选/判断） |
|---|---|---:|---:|---:|
| `intro` | 导论 · 马克思主义中国化时代化的历史进程与理论成果 | 5.5% | 52 | 3 / 0 / 1 |
| `m1` | 第一章 · 毛泽东思想及其历史地位 | 11% | 116 | 4 / 2 / 1 |
| `m2` | 第二章 · 新民主主义革命理论 | 10.5% | 179 | 3 / 2 / 2 |
| `m3` | 第三章 · 社会主义改造理论 | 10.5% | 155 | 3 / 2 / 2 |
| `m4` | 第四章 · 社会主义建设道路初步探索的理论成果 | 10.5% | 147 | 3 / 2 / 2 |
| `ch5` | 第五章 · 中国特色社会主义理论体系的形成发展 | 12% | 52 | 4 / 2 / 2 |
| `ch6` | 第六章 · 邓小平理论 | 10.5% | 242 | 3 / 2 / 2 |
| `ch7` | 第七章 · “三个代表”重要思想 | 10.5% | 70 | 3 / 2 / 2 |
| `ch8` | 第八章 · 科学发展观 | 10.5% | 101 | 3 / 3 / 0 |
| `report20` | 党的二十大政治报告 | 8.5% | 30 | 1 / 2 / 3 |

题库共 1144 题：单选 404、多选 499、判断 241。其中原有原创题 300 道、补充题 814 道、党的二十大报告专题题 30 道。权重与题量按用户提供的课程考核表格设置；表格中的“绪论”对应本站的“导论”。

> 章节名称按 2023 年版教材目录使用。`ch5` 至 `ch8` 对应教材第五至第八章。“毛泽东思想的活的灵魂”属于第一章第二节，其知识点和 30 道题已并入第一章。`report20` 为“党的二十大政治报告”专题。

## 判分：`POST /api/grade`

请求体：

```json
{
  "items": [
    { "questionId": "m2-s06", "selected": [0] },
    { "questionId": "m2-m01", "selected": ["A", "C"] }
  ]
}
```

- 一次 1–200 题。
- `selected` 推荐使用 **0 起始的选项下标数组**。
- 也接受字母写法：`"A"`、`["A","C"]`、`"A,C"`。
- 单选题/判断题取第一个有效选择；多选题必须与正确答案完全一致才得分（多选、少选、错选均不得分）。
- 选项下标越界或非法的部分会被忽略。

响应 `data`：

```json
{
  "total": 1,
  "answeredCount": 1,
  "correctCount": 1,
  "accuracy": 100,
  "score": 2,
  "maxScore": 2,
  "items": [
    {
      "questionId": "m2-s06",
      "chapter": "m2",
      "type": "single",
      "stem": "新民主主义革命理论的核心问题是（ ）。",
      "options": ["无产阶级的领导权", "武装斗争", "土地革命", "统一战线"],
      "selected": [0],
      "answer": [0],
      "correct": true,
      "explanation": "无产阶级的领导权是中国革命的中心问题，也是新民主主义革命理论的核心问题。",
      "source": "第二章 · 领导权",
      "tag": "领导权",
      "points": 2,
      "awarded": 2
    }
  ]
}
```

> 练习判分的 `score` 方便快速自测，不等同于正式考试成绩；正式考试以 `POST /api/exams/:id/submit` 返回的 100 分制结果为准。`accuracy` 为 0–100 的百分数，保留一位小数。

## 随机组卷与考试

### `POST /api/exams`

请求体可选：`{"seed":"2026-review-01"}`。不传则使用随机种子。

每次生成 **66 题 / 100 分**：

- 单项选择 30 题 × 1.5 分 = 45 分
- 多项选择 19 题 × 2 分 = 38 分
- 判断 17 题 × 1 分 = 17 分

题型内的题序随机，模块抽取数量固定（见上表）。响应中的试卷对象：

```json
{
  "id": "exam_mxxxxx_0123456789",
  "createdAt": "2026-12-27T14:00:00.000Z",
  "expiresAt": "2026-12-28T14:00:00.000Z",
  "settings": {
    "name": "全真模拟考试",
    "questionCount": 66,
    "totalScore": 100,
    "suggestedMinutes": 45,
    "passScore": 60
  },
  "sections": [
    { "id": "single", "name": "单项选择题", "short": "单选", "points": 1.5, "count": 30, "from": 1, "to": 30 }
  ],
  "questions": [
    {
      "number": 1,
      "points": 1.5,
      "id": "m3-s05",
      "chapter": "m3",
      "type": "single",
      "stem": "……",
      "options": ["……", "……", "……", "……"],
      "source": "第三章 · 农业改造",
      "tag": "农业改造"
    }
  ]
}
```

- 响应 **不包含** `answer` 与 `explanation`。
- 组卷会话保存在当前 Node.js 服务进程内，有效期 **24 小时**；服务重启后需要重新组卷。
- 同一服务进程内，相同 `seed` 与相同题库会复现相同试卷。

### `POST /api/exams/:id/submit`

请求体：

```json
{
  "answers": {
    "m3-s05": [0],
    "m3-m01": [0, 1, 2, 3]
  },
  "durationSeconds": 842
}
```

- `answers` 以题目 id 为键；未提供或空数组的题按未作答处理。
- `durationSeconds` 可选；不传时按试卷创建时间计算。

响应 `data` 包含：

- `score` / `totalScore`、`correctCount`、`answeredCount`、`blankCount`、`accuracy`、`passed`
- `typeStats`：按题型的题量、正确数、得分、满分
- `chapterStats`：按模块的题量、正确数、得分、满分
- `results`：66 道题的题干、选项、你的答案、正确答案、得分、解析与出处

提交之后可通过 `GET /api/exams/:id/result` 再次读取该结果。

## 其他接口

### `GET /api/health`

```json
{
  "data": {
    "status": "ok",
    "service": "xinghuo-maogai-api",
    "version": "1.0.0",
    "course": "毛泽东思想和中国特色社会主义理论体系概论",
    "questionCount": 1144,
    "uptimeSeconds": 42,
    "time": "2026-12-27T14:00:00.000Z"
  }
}
```

### `GET /api/meta`

返回 `course`、`types`、`exam`、`chapters` 和 `stats`。`course.textbook` 包含教材名称、出版社、版次、ISBN 与本题库覆盖范围。每个模块带有：

- `weight`：考试权重
- `blueprint`：模考抽取的 `{single, multi, judge}`
- `bankCounts`：题库中的 `{single, multi, judge}`
- `bankTotal`：该模块题库总数

### `GET /api/review`

返回 `data.version` 与 `data.modules`，每个模块包含 `summary`、`keywords`、`points`、`quote`、`examTip`。

### 题目 id 规则

`{chapter}-{type initial}{两位序号}`，例如 `intro-s01`、`m2-m03`、`m1-j10`。

- `s`：single；`m`：multi；`j`：judge
- 第一章题库为 60 题：单选 `m1-s01`–`m1-s15` 加保留题号 `m5-s01`–`m5-s15`，多选 `m1-m01`–`m1-m05` 加 `m5-m01`–`m5-m05`，判断 `m1-j01`–`m1-j10` 加 `m5-j01`–`m5-j10`（`m5-*` 的 `chapter` 字段为 `m1`）
- 其余模块的题号按 `s01`–`s15`、`m01`–`m05`、`j01`–`j10` 编排

## 调用示例：Node.js

```js
const base = "http://127.0.0.1:4173";

// 抽取 5 道判断题（不返回答案）
const res = await fetch(`${base}/api/questions?type=judge&limit=5&random=true&includeAnswer=false`);
const { data: questions } = await res.json();

// 对第一题作答，交给服务端判分
const graded = await fetch(`${base}/api/grade`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ items: [{ questionId: questions[0].id, selected: [0] }] })
}).then((response) => response.json());

console.log(graded.data.items[0].correct, graded.data.items[0].explanation);
```

## 设计说明与限制

- 所有用户的学习记录（错题本、练习进度、成绩归档）都只保存在浏览器 `localStorage` 中，接口不会收集或保存个人作答记录。
- 组卷会话与判分结果保存在服务进程内存中，适合本地复习、课堂练习与小型应用，不适合作为高并发正式考试系统。
- 基础题库为原创学习资料，补充题来自用户提供的资料；均不是官方题库，请以正版教材和教师要求为准。
