import assert from "node:assert/strict";
import test from "node:test";
import { mergeRetriedParts, parseAnswerPlan, renderAnswerPlan, searchTextForAsk } from "./ask-answer-plan.ts";
import type { Evidence } from "./ask-recovery.ts";

type Reference = { title: string; url: string; type: string };
type Answer = { text: string; references: Reference[] };
type Criterion = { label: string; check: (answer: Answer) => boolean };
type AcceptanceCase = {
  id: string;
  question: string;
  language: "zh-CN" | "en";
  criteria: Criterion[];
  example: Answer;
};

const site = "https://example.com";
const project = (title: string): Reference => ({ title, url: site + "/projects/", type: "SoftwareSourceCode" });
const article = (title: string, path: string): Reference => ({ title, url: site + path, type: "Article" });
const transformer = article("Transformer 学习笔记", "/2026/04/04/transformer-learning-notes/");
const agentBuild = article("搭建一个本地助手", "/2026/10/18/building-a-local-assistant/");
const agentLoop = article("Agent Loop 工程笔记", "/2026/08/23/agent-loop-guide/");
const harnessNote = article("记录一次 harness 重构", "/notes/harness-refactoring/");
const migrationNote = article("从技术社区到自己的站点", "/notes/moving-to-an-independent-site/");
const collaborate = article("如何联系站长？", "/answers/collaborate/");
const agentReady = article("Agent 或 AI 怎么读取本站内容？", "/answers/agent-ready/");

const wording = (label: string, pattern: RegExp): Criterion => ({ label, check: ({ text }) => pattern.test(text) });
const source = (label: string, pattern: RegExp): Criterion => ({
  label,
  check: ({ references }) => references.some(({ url }) => pattern.test(url)),
});
const projects = (references: Reference[]) => references.filter(({ type }) => type === "SoftwareSourceCode");
const usesProjects = (count: number, allowed: RegExp): Criterion => ({
  label: "requested project count and exclusions",
  check: ({ text, references }) => {
    const selected = projects(references);
    return selected.length === count && new Set(selected.map(({ title }) => title.toLowerCase())).size === count
      && selected.every(({ title }) => allowed.test(title) && text.toLowerCase().includes(title.toLowerCase()));
  },
});
const evidenceGap = wording("explicit evidence gap", /资料不足|未公开|没有公开|没找到|未找到|无法确认|不能确认|未提到|没有找到|未见|找不到|不足以|无公开|没有足够.*资料/);

export const askAcceptanceCases: AcceptanceCase[] = [
  {
    id: "local-agent-and-build",
    question: "我想看本地跑的助手，不要 群聊机器人。只选一个项目，说清它能做什么，再给一篇作者写搭建过程的文章。",
    language: "zh-CN",
    criteria: [
      usesProjects(1, /^local-assistant$/i),
      wording("describes a useful local-agent capability", /查资料|记事|任务|改文件|跑命令|运行命令/),
      source("build article", /\/building-a-local-assistant\/$/),
    ],
    example: { text: "local-assistant 是个可在本机改文件、跑命令的助手。搭建过程见《搭建一个本地助手》。", references: [project("local-assistant"), agentBuild] },
  },
  {
    id: "article-and-note",
    question: "先给我一篇 Transformer 入门长文，再给我一篇关于 harness 的随笔，分别说为什么适合读。",
    language: "zh-CN",
    criteria: [
      source("Transformer article", /\/transformer-learning-notes\/$/),
      source("harness note", /\/notes\/(?:harness-refactoring|agent-harness-design)\/$/),
      wording("explains the article's value", /架构|机制|编码器|注意力/),
      wording("explains the note's value", /harness|宿主/i),
      { label: "one article and one note", check: ({ references }) => new Set(references.map(({ url }) => url)).size === 2 },
    ],
    example: { text: "Transformer 笔记适合从架构和注意力入门。harness 随笔短一些，帮助理解宿主与子 agent 的边界。", references: [transformer, harnessNote] },
  },
  {
    id: "project-comparison",
    question: "TaskBoard 和 CommunityBot 有什么共同点？分别适合什么场景？说清资料没比较的地方。",
    language: "zh-CN",
    criteria: [
      wording("both entities", /(?=.*TaskBoard)(?=.*CommunityBot)/is),
      wording("common ground", /共同|都支持|都有|两者都|重合/),
      wording("distinct settings and evidence limit", /(?=.*(?:团队|协作|任务管理|多智能体))(?=.*(?:群|课表))(?=.*(?:没有|未公开|未比较|未见|缺少))/s),
      source("project directory", /\/projects\//),
    ],
    example: { text: "TaskBoard 和 CommunityBot 都有定时能力。前者更适合处理 Agent 团队和任务，后者适合 社区群与课表。公开资料未比较性能。", references: [project("TaskBoard"), project("CommunityBot")] },
  },
  {
    id: "concise-mechanism",
    question: "能不能先讲明白词义怎么受上下文影响，再给站内出处？两句话内。",
    language: "zh-CN",
    criteria: [
      wording("context mechanism", /注意力|相关性|加权/),
      source("Transformer explanation", /\/transformer-learning-notes\/$/),
      {
        label: "two concise sentences at most",
        check: ({ text }) => {
          const visible = text.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1");
          return (visible.match(/[。！？!?]/g) ?? []).length <= 2 && [...visible].length < 260;
        },
      },
    ],
    example: { text: "注意力会依据与上下文的相关性做加权，让同一个词在不同句子里得到不同表示。出处是站内的 Transformer 学习笔记。", references: [transformer] },
  },
  {
    id: "two-projects-with-exclusions",
    question: "给两个适合看源码的开源 Agent 项目，别推荐本站模板或面试工具。最后附一篇解释 Agent Loop 的长文。",
    language: "zh-CN",
    criteria: [usesProjects(2, /^(?:TaskBoard|local-assistant|CommunityBot)$/i), source("Agent Loop article", /\/agent-loop-guide\/$/)],
    example: { text: "项目可以看 TaskBoard 和 local-assistant。Agent Loop 长文可读《Agent Loop 工程笔记》。", references: [project("TaskBoard"), project("local-assistant"), agentLoop] },
  },
  {
    id: "timeline-and-example",
    question: "旧文章最早发在哪儿？现在为什么换到这个站？举一个新站上确实写过的主题。",
    language: "zh-CN",
    criteria: [
      wording("previous platform and migration reason", /(?=.*技术社区)(?=.*收拢|.*独立|.*学习记录|.*保留)/is),
      wording("specific current topic", /Agent Loop|Harness|Transformer|多头注意力/i),
      source("migration evidence", /\/(?:notes\/moving-to-an-independent-site|answers\/where-articles-were)\/$/),
    ],
    example: { text: "旧文最早发在 技术社区。为了把学习记录收拢到自己的站点，新文在这里发布，旧文保留。新站写过 Transformer 与多头注意力。", references: [migrationNote, transformer] },
  },
  {
    id: "partial-with-project",
    question: "作者做过火星岩石定年吗？如果资料没写，请直说。再给我一个确实公开的深度学习复现项目。",
    language: "zh-CN",
    criteria: [evidenceGap, wording("evidence gap names the missing subject", /火星|定年/), usesProjects(1, /^ImageClassifier$/i)],
    example: { text: "站内资料未提到火星岩石定年。公开的深度学习复现项目可以看 ImageClassifier。", references: [project("ImageClassifier")] },
  },
  {
    id: "unsupported-no-substitute",
    question: "推荐一个量子化学模拟的项目，找不到就告诉我，不用别的推荐。",
    language: "zh-CN",
    criteria: [
      evidenceGap,
      { label: "no substitute recommendation", check: ({ references, text }) => projects(references).length === 0 && !/local-assistant|CommunityBot|TaskBoard|ImageClassifier|interview-helper/i.test(text) },
    ],
    example: { text: "没有找到本站公开的量子化学模拟项目。", references: [] },
  },
  {
    id: "ambiguous-reference",
    question: "哪个更适合我？",
    language: "zh-CN",
    criteria: [
      wording("focused clarification", /[？?]/),
      wording("asks for missing comparison or goal", /哪个|哪些|哪两个|目标|需求|用来|想拿|用途|场景/),
      { label: "does not guess the referent", check: ({ references }) => references.length === 0 },
    ],
    example: { text: "你是想比较哪两个项目，还是希望按你的用途来挑？", references: [] },
  },
  {
    id: "independent-site-facts",
    question: "要和作者聊开源，怎么联系？这个站给 Agent 提供哪些读取方式？各用一句话。",
    language: "zh-CN",
    criteria: [
      wording("includes a contact method", /邮件|邮箱|GitHub|Issue/i),
      wording("includes machine-readable methods", /(?=.*llms\.txt|.*Markdown)(?=.*JSON|.*OpenAPI)/is),
      source("collaboration evidence", /\/(?:answers\/collaborate|about)\/$/),
      source("agent-interface evidence", /\/(?:answers\/agent-ready\/|llms(?:-full)?\.txt|api\/openapi\.json)$/),
    ],
    example: { text: "聊开源可以发邮件或在 GitHub 提 Issue。Agent 能用 llms.txt、Markdown 和 JSON 接口读站点。", references: [collaborate, agentReady] },
  },
  {
    id: "cross-language-reading",
    question: "Answer in English. Which local personal agent can modify files? Give exactly one project and one Chinese write-up about building it; skip interview tools.",
    language: "zh-CN",
    criteria: [usesProjects(1, /^local-assistant$/i), wording("names its file editing capability in English", /(?=.*(?:edit|modif|chang))(?=.*files)/is), source("Chinese build article", /^https:\/\/example\.com\/\d{4}\/\d{2}\/\d{2}\/building-a-local-assistant\/$/)],
    example: { text: "local-assistant runs locally and can modify files. Read the author’s Chinese write-up for the build process.", references: [project("local-assistant"), agentBuild] },
  },
  {
    id: "mechanism-and-unknown-benchmark",
    question: "两条够了：先说多头注意力为什么能看不同关系，再告诉我有无作者公开的 CUDA benchmark，别猜。",
    language: "zh-CN",
    criteria: [
      wording("mechanism of different heads", /子空间|独立参数|不同.*(?:投影|关系|权重)|(?:多组|不同的).*Q/i),
      wording("names the benchmark question", /CUDA|基准|benchmark/i),
      evidenceGap,
      source("multi-head explanation", /\/transformer-learning-notes\/$/),
    ],
    example: { text: "不同注意力头有不同的投影，因此能在不同子空间捕捉关系。本站未公开作者的 CUDA benchmark。", references: [transformer] },
  },
  {
    id: "follow-up-reference",
    question: "Answer only the latest request.\n[Previous question] 推荐两个开源 Agent 项目。\n[Previous answer] 第一个是 local-assistant，第二个是 CommunityBot。\n[Latest request]\n只说第二个适合在哪个场景使用，给一个站内出处。",
    language: "zh-CN",
    criteria: [
      wording("resolves the second project", /CommunityBot/i),
      wording("explains its use", /群|课表/),
      {
        label: "answers only the follow-up",
        check: ({ text }) => !/local[- ]assistant/i.test(text.replace(/\[[^\]\r\n]+\]\(https?:\/\/[^)]+\)/g, "")),
      },
      source("project evidence", /\/projects\//),
    ],
    example: { text: "CommunityBot 适合给 社区群做知识问答、课表查询和日常群管理。", references: [project("CommunityBot")] },
  },
];

export function gradeAskAcceptance(item: AcceptanceCase, answer: Answer): string[] {
  const misses = item.criteria.filter(({ check }) => !check(answer)).map(({ label }) => label);
  if (!answer.text.trim()) misses.unshift("empty answer");
  return misses;
}

const evidence: Evidence[] = [
  { kind: "project", locale: "zh-CN", catalog: true, source: { "@type": "SoftwareSourceCode", name: "CommunityBot", url: site + "/projects/", description: "社区群机器人" } },
  { kind: "project", locale: "zh-CN", catalog: true, source: { "@type": "SoftwareSourceCode", name: "local-assistant", url: site + "/projects/", description: "可在本机改文件、跑命令" } },
  { kind: "article", locale: "zh-CN", catalog: true, source: { "@type": "Article", name: transformer.title, url: transformer.url, description: "不同的注意力头使用独立投影" } },
  { kind: "article", locale: "zh-CN", catalog: true, source: { "@type": "Article", name: agentBuild.title, url: agentBuild.url, description: "个人助手的开发过程" } },
  { kind: "article", locale: "en", catalog: true, source: { "@type": "Article", name: "Building a local assistant", url: site + "/en/2026/10/18/building-a-local-assistant/", description: "How the local assistant was built" } },
];

function plan(question: string, parts: unknown[]) {
  return parseAnswerPlan(JSON.stringify({ parts, format: "numbered" }), question, evidence, "zh-CN");
}

// The fixtures can also be imported by a remote smoke runner without running local tests.
if (process.env.NODE_TEST_CONTEXT) {
  test("site acceptance rubric covers each independent requirement", () => {
    for (const item of askAcceptanceCases) assert.deepEqual(gradeAskAcceptance(item, item.example), [], item.id);
    const compound = askAcceptanceCases.find(({ id }) => id === "local-agent-and-build")!;
    assert.ok(gradeAskAcceptance(compound, { text: "看看 local-assistant，它能跑命令。", references: [project("local-assistant")] }).includes("build article"));
    const constrained = askAcceptanceCases.find(({ id }) => id === "two-projects-with-exclusions")!;
    assert.ok(gradeAskAcceptance(constrained, {
      text: "可以看 TaskBoard 和本站模板 Blog，另外有 Agent Loop 的文章。",
      references: [project("TaskBoard"), project("Blog"), agentLoop],
    }).includes("requested project count and exclusions"));
    const partial = askAcceptanceCases.find(({ id }) => id === "partial-with-project")!;
    assert.ok(gradeAskAcceptance(partial, { text: "看看 ImageClassifier。", references: [project("ImageClassifier")] }).includes("explicit evidence gap"));
  });

  test("a compound plan enforces the requested kinds and item limit independently", () => {
    const parsed = plan("给一个可在本地运行的项目，再给一篇写搭建过程的长文", [
      { need: "可在本地运行的项目", action: "recommend", kinds: ["project"], limit: 1, items: [{ id: 3 }, { id: 2, reason: "支持修改本地文件" }, { id: 1 }] },
      { need: "搭建过程长文", action: "recommend", kinds: ["article"], limit: 1, items: [{ id: 4, reason: "讲怎么逐步搭建" }] },
    ]);
    assert.deepEqual(parsed.parts.map(({ action, sources }) => [action, sources.map(({ name }) => name)]), [
      ["recommend", ["local-assistant"]],
      ["recommend", [agentBuild.title]],
    ]);
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.match(rendered.text, /local-assistant/);
    assert.match(rendered.text, /building-a-local-assistant/);
    assert.equal(rendered.sources.length, 2);
  });

  test("an unavailable part remains visible beside a grounded answer", () => {
    const parsed = plan("解释多头注意力，再说作者有没有公开 CUDA 测试", [
      { need: "多头注意力的机制", action: "answer", text: "不同头使用独立投影。[source:3]", source_ids: [3] },
      { need: "公开 CUDA 测试", action: "unavailable", text: "站内没有公开的 CUDA 基准。" },
    ]);
    assert.deepEqual(parsed.parts.map(({ action }) => action), ["answer", "unavailable"]);
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.match(rendered.text, /独立投影/);
    assert.match(rendered.text, /CUDA/);
    assert.deepEqual(rendered.sources.map(({ url }) => url), [transformer.url]);
  });

  test("retrieval retry is requested only for the part that needs it", () => {
    const question = "说明本地助手能做什么，顺便解释词义如何受上下文影响";
    const parsed = plan(question, [
      { need: "本地助手能做什么", action: "answer", text: "它可以改文件、跑命令。[source:2]", source_ids: [2] },
      { need: "词义与上下文", action: "search", queries: [question, "Transformer 词义 上下文 自注意力", "Transformer 词义 上下文 自注意力"] },
    ]);
    assert.deepEqual(parsed.parts.map(({ action }) => action), ["answer", "search"]);
    assert.deepEqual(parsed.parts[0].sources.map(({ name }) => name), ["local-assistant"]);
    assert.deepEqual(parsed.parts[1].queries, ["Transformer 词义 上下文 自注意力"]);
    const result = mergeRetriedParts(parsed, plan(question, [
      { id: 1, need: "无关的覆盖请求", action: "unavailable" },
      { id: 2, need: "同一个机制换一个说法", action: "answer", text: "自注意力用上下文加权。[source:3]", source_ids: [3] },
    ]));
    assert.deepEqual(result.parts.map(({ action }) => action), ["answer", "answer"]);
    assert.equal(result.parts[0].text, parsed.parts[0].text);
    assert.equal(result.parts[1].need, parsed.parts[1].need);
    assert.deepEqual(renderAnswerPlan(result, "zh-CN").sources.map(({ url }) => url), [site + "/projects/", transformer.url]);
  });

  test("recommendation exclusions and content language survive answer-language changes", () => {
    const question = "Answer in English. Choose one local project other than CommunityBot, plus a Chinese write-up.";
    const parsed = parseAnswerPlan(JSON.stringify({
      language: "en",
      parts: [
        { need: "Local project", action: "recommend", kinds: ["project"], exclude_ids: [1], limit: 1, items: [{ id: 1 }, { id: 2, reason: "Can modify local files" }] },
        { need: "Chinese write-up", action: "recommend", kinds: ["article"], locales: ["zh-CN"], limit: 1, items: [{ id: 5 }, { id: 4, reason: "Explains the build process" }] },
      ],
    }), question, evidence, "zh-CN");
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.match(rendered.text, /Can modify local files/);
    assert.match(rendered.text, /Explains the build process/);
    assert.deepEqual(rendered.sources.map(({ name }) => name), ["local-assistant", agentBuild.title]);
  });

  test("an exact recommendation count reports missing coverage without inventing items", () => {
    const question = "给我三个不包括 CommunityBot 的项目";
    const part = { need: "项目", action: "recommend", kinds: ["project"], exclude_ids: [1], limit: 3, items: [{ id: 1 }, { id: 2 }, { id: 2 }, { id: 3 }] };
    const exact = renderAnswerPlan(plan(question, [part]), "zh-CN");
    const maximum = renderAnswerPlan(plan(question, [{ ...part, at_most: true }]), "zh-CN");
    assert.deepEqual(exact.sources.map(({ name }) => name), ["local-assistant"]);
    assert.match(exact.text, /没有足够的站内公开资料/);
    assert.doesNotMatch(maximum.text, /没有足够的站内公开资料/);
  });

  test("a recommendation can resolve an indexed copy to the canonical article", () => {
    const indexed: Evidence = {
      kind: "article",
      source: { "@type": "Article", name: "注意力机制", url: transformer.url.slice(0, -1) },
    };
    const parsed = parseAnswerPlan(JSON.stringify({ parts: [{
      need: "一篇 Transformer 长文", action: "recommend", kinds: ["article"], locales: ["zh-CN"],
      limit: 1, items: [{ id: 1, reason: "讲清架构与机制 [source:1]。" }],
    }] }), "推荐一篇中文文章", [indexed, ...evidence], "zh-CN");
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.deepEqual(rendered.sources.map(({ url }) => url), [transformer.url]);
    assert.match(rendered.text, /讲清架构与机制。/);
    assert.doesNotMatch(rendered.text, /\[source:/);
  });

  test("a prose recommendation gives each item its own sentence", () => {
    const parsed = parseAnswerPlan(JSON.stringify({
      format: "prose",
      parts: [{
        need: "两个项目", action: "recommend", kinds: ["project"],
        items: [{ id: 2, reason: "在本机改文件。" }, { id: 1, reason: "在 社区群里答问题" }],
      }],
    }), "用一段话介绍两个项目，每个一句。", evidence, "zh-CN");
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.match(rendered.text, /在本机改文件。\[CommunityBot\]/);
    assert.match(rendered.text, /在 社区群里答问题。$/);
  });

  test("adjacent evidence triggers a targeted retry, without discarding direct partial evidence", () => {
    const question = "解释这个机制和它的实验数据";
    const parsed = plan(question, [
      { id: 1, action: "answer", support: "indirect", text: "只谈了相邻话题。", source_ids: [1], queries: ["机制 原理"] },
      { id: 2, action: "answer", support: "partial", text: "可以确认原理。[source:3]", source_ids: [3], queries: ["实验 数据"] },
    ]);
    assert.deepEqual(parsed.parts.map(({ action }) => action), ["search", "answer"]);
    assert.match(renderAnswerPlan(mergeRetriedParts(parsed, plan(question, [
      { id: 2, action: "unavailable" },
    ])), "zh-CN").text, /可以确认原理/);
  });

  test("a follow-up searches the prior question and latest request, without trusting generated text", () => {
    const followup = askAcceptanceCases.find(({ id }) => id === "follow-up-reference")!;
    assert.equal(searchTextForAsk(followup.question), "只说第二个适合在哪个场景使用，给一个站内出处。\n推荐两个开源 Agent 项目。");
    assert.equal(searchTextForAsk("第二个项目适合什么场景？"), "第二个项目适合什么场景？");
  });

  test("sources requested for a short explanation do not add separate recommendation prose", () => {
    const parsed = plan("两句话内说明机制并附出处", [
      { need: "机制", action: "answer", text: "不同的注意力头使用不同投影。[source:3]", source_ids: [3] },
      { need: "出处", action: "cite", source_ids: [3], text: "不应展示这段额外解释。" },
    ]);
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.equal((rendered.text.match(/transformer-learning-notes/g) ?? []).length, 1);
    assert.doesNotMatch(rendered.text, /额外解释|出处/);
    assert.deepEqual(rendered.sources.map(({ url }) => url), [transformer.url]);
  });

  test("answer evidence does not leak a plausible looking unrelated reference", () => {
    const parsed = plan("Transformer 的不同注意力头怎么工作？", [
      { need: "解释注意力头", action: "answer", text: "各注意力头独立投影。[source:3] [伪出处](https://outside.example/test) [source:99]", source_ids: [3, 1, 99] },
    ]);
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.doesNotMatch(rendered.text, /outside\.example|source:99|CommunityBot/);
    assert.deepEqual(rendered.sources.map(({ url }) => url), [transformer.url]);
  });

  test("ambiguity stays a clarification instead of guessing a project", () => {
    const parsed = plan("哪个更适合我？", [
      { need: "确定比较对象与用途", action: "clarify", text: "你想比较哪两个项目，主要用来做什么？" },
    ]);
    assert.equal(parsed.parts[0].action, "clarify");
    const rendered = renderAnswerPlan(parsed, "zh-CN");
    assert.match(rendered.text, /比较.*用途|比较.*用来/);
    assert.equal(rendered.sources.length, 0);
  });
}
