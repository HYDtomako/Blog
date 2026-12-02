---
title: 站点记录了哪些 AI 实践？
description: 从 Transformer 学习笔记到 Agent Harness 源码阅读，以及个人助手和 QQ 机器人的实践。
contentType: answer
slug: ai-practice
tags: [AI, Agent, 学习笔记]
llmSummary: 站点记录 Transformer 和深度学习基础、Agent Loop 与 Harness 的源码阅读，以及把工具调用和长期记忆用在 personal-agent、EnCoder 和 QQbot 上的实践。
question: 站点记录了哪些 AI 实践？
shortAnswer: 有 Transformer 学习笔记、Agent Loop 与 Harness 的源码阅读，以及 personal-agent、EnCoder 和 QQbot 的项目实践。
---

**AI 是这里的主线，写下来的内容大致分三层，从机制到能跑起来的东西。**

第一层是基础机制：[Transformer 学习笔记](/2026/04/04/transformer-learning-notes/)把 Token、位置编码、Q/K/V 注意力、多头注意力和层归一化按数据流拆开讲；Simple_CNN 记录了从卷积、池化到完整训练的复现过程。

第二层是 Agent 工程：[三个 Claude Code 实现](/2026/08/23/agent-engineering-from-claude-code/)讲 Agent Loop、工具和上下文管理，[从 Agent Loop 到 Harness](/notes/learn-claude-code-harness/)接着讲权限、任务状态和异步事件怎么由宿主协调。

第三层是项目实践：[从 QQ 机器人到 personal-agent](/2026/10/18/long-term-personal-agent/)记录了怎样把这些机制用到本机助手里。EnCoder 和 QQbot 也是这一方向的实践。更多内容可以从[博客](/writing/)、[随笔](/notes/)和[项目页](/projects/)继续看。
