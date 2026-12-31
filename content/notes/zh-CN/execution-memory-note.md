---
title: "从语义检索到 execution memory：我的 personal agent 记忆的一点改观"
description: "Obelisk 把 coding agent 的历史会话索引进一个可查询的 SQLite；顺着它引出两个问题：为什么 coding agent 的检索按内容（grep、BM25、FTS5），而我给 personal agent 做记忆时想上语义检索？以及我自己那套 memory 长什么样。"
contentType: note
pubDate: 2026-12-27T12:00:00+08:00
slug: execution-memory-note
writingStatus: finished
tags: [Agent, memory]
llmSummary: "先介绍 Obelisk 这个项目：把各家 coding agent 的历史会话统一索引进本地 SQLite，用 FTS5 全文检索，agent 自己写 JS 查原始记录。再讲作者对它的理解（背景、查询方式、记忆层面），引出两个问题——为什么 coding agent 的检索按内容、而 personal agent 想用语义检索——接着讲作者自己的 memory 实践：放在 Notion 的 90 多条，摘要为主、记忆目录进 prefix cache、每周 dreaming、算法 + BM25 检索、评论式 eval。最后是三条推荐阅读。"
---

## Obelisk 这个项目

Obelisk 是 tommy0103 做的一个开源项目（[github.com/tommy0103/obelisk](https://github.com/tommy0103/obelisk)）：它把本机各家 coding agent 的历史会话统一索引进一个本地 SQLite 数据库，配上 FTS5 全文检索；agent 想回头查的时候，自己写一小段 JS 去查这个库，从原始记录里把证据捞出来。除了 CLI，它还有一个 Electron 桌面应用给人翻。

## 我的理解

背景来说，因为多 agent 时，子 agent 的上下文不会给到主 agent，同时只回传结果给主 agent，但主 agent 怎么能拿到这中间的信息呢？因为在 coding agent 中这不是普通的 chat（IM session），这更是一种 execution memory（执行性记忆），因为 session 本身就是带有 project 边界，文件路径，工具调用等，agent 本身就是去复用其结果，所以 session 本身就是一个适合 agent 查询的数据库，这套机制不只服务于“主 agent 查子 agent”，同样让跨 session 的长期复盘与溯源效果极好。

查询方式，启发于 dynamic workflow，一种 agent 通过写程序（JS）来去构建 subagent 执行，而不是传统的调用，跟 PTC 一致。所以 obelisk 通过写程序（helper function 已经包装好的查询语句，而不是直接使用 SQL 查询，防 overfetch，省 token，需要细查再 Raw SQL（直接 SQL 查询）。

记忆层面，因为 Agent 是越来越拟人，同时在 session 中人们也是通过软件内置的搜索引擎去查找，所以 agent 应该比 rag 等向量检索的语义更能明确自己要知道什么。这也是为什么 obelisk 会选择 FTS5，因为我们往往是直面项目问题，而不是日常抽象问题。去主动、精确地查询强结构的 Execution Memory（默认搜主干、按需钻证据、手动沉淀可溯源的少量长期结论。

## 2 个问题

为什么 coding agent 的检索基本都是用按内容检索（grep，BM25，FTS5…）？

为什么我会觉得构建 personal agent 时去用语义检索（embedding，RAG…）？

因为我们的提问，写代码，查文件路径等都是偏内容性的查找，而 personal agent 中的交流是千奇百怪的，属于日常的抽象的内容。

## 我自己那套 memory

personal agent 的 memory 我其实构建了一段时间。当然，可能是我没有什么工程实际经验，所以开始设计的时候以 AI 给的方案为主，所以后面会有遗留很多问题。但好在长期的使用，积累到了一定的数据（我是放到了 notion 中，agent 能看，人也方便看。总共 90 多条，active/archived 各占一半），我就去 eval（其实很简单，给一些你认为莫名其妙的条目在旁边写上“评论”，然后和 AI 一起分析就行）。

记忆设计是以记忆摘要为主，也就是 notion 中的 memory 库条目，构建记忆目录在 prefix cache 中（避免直接找看库），每周定时 dreaming（提取上周对话中的 taste，沉淀记忆，原生对话流水纠错），检索就是一些奇怪的算法 + BM25（也就是之前 AI 遗留的问题，这里也只能慢慢改，毕竟没有最优的设计，只有最合适的）。

## 基础还是很重要的

作者也提到“Obelisk 的创新之处不在于用了什么新技术，而在于它重新定义了问题：它将 coding-agent memory 从语义相似片段的被动召回，变成了可查找、可审计、可复现的 execution memory。”

AI 时代下产生的新内容 agent，infra……本质就是底层设计的新诠释，我们在学习，寻找 idea 的同时，基础能力也应该具备，而不是一味着只学新东西。

## 推荐阅读

- [Anthropic 的博客：The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory)
- [meow2149 的推文：给 AI Agent 做长期记忆，可能一个 SQLite 数据库就够了](https://x.com/meow2149/status/2134928609123111301)
- [Obelisk 作者 tommy0103 的博客：Execution Memory，而不是 Semantic Recall](https://obelisk.antinomie.org/blog/)
