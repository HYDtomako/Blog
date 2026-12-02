---
title: What AI practices does this site document?
description: Transformer study notes, agent harness internals, and lessons from building a personal agent and a QQ bot.
contentType: answer
slug: ai-practice
tags: [AI, agents, notes]
llmSummary: The site covers transformer and deep-learning fundamentals, source-code readings on agent loops and harnesses, and experiments with tool use and long-term memory in personal-agent, EnCoder, and QQbot.
question: What AI practices does this site document?
shortAnswer: Transformer study notes, source-code walkthroughs of agent loops and harnesses, and lessons from building personal-agent, EnCoder, and QQbot.
---

**AI is the main line here, and the writing sits in three layers, from mechanism to something that runs.**

The first layer is fundamentals: the [transformer notes](/en/2026/04/04/transformer-learning-notes/) walk through tokens, positional encoding, Q/K/V attention, multi-head attention, and layer norm in data-flow order, while Simple_CNN reproduces the path from convolution and pooling to a full training run.

For agent engineering, [three Claude Code implementations](/en/2026/08/23/agent-engineering-from-claude-code/) cover agent loops, tools, and context management. [From Agent Loop to Harness](/en/notes/learn-claude-code-harness/) follows up with permissions, task state, and asynchronous events.

[From a QQ bot to a personal agent](/en/2026/10/18/long-term-personal-agent/) explains how those ideas went into an assistant that runs locally. EnCoder and QQbot are other projects in this area. More work is collected under [Writing](/en/writing/), [Notes](/en/notes/), and [Projects](/en/projects/).
