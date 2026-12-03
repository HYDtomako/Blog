---
title: How do search and asking work here?
description: Curated answers, full-text retrieval, and live AI answers from a same-origin service.
contentType: answer
slug: live-ask
tags: [ask, retrieval]
llmSummary: Asking here first matches pre-generated curated answers, then searches published articles, notes, and answers. The live service retrieves public content and returns a source-cited answer within its quota. The API handles one request at a time. The browser's Follow up option can send a short excerpt from the previous exchange with the next question. The browser keeps that excerpt only on the current page.
question: How do search and asking work here?
shortAnswer: Asking here starts with curated answers and search, then uses the live service for source-cited answers. Choose Follow up to include a short excerpt from the previous exchange with your new question.
---

**Asking works without a model.** The common questions have pre-generated curated answers that appear as soon as they match; anything else runs a full-text search across the published articles, notes, and answers.

If nothing matches, the question goes to a live same-origin service. It retrieves this site's public content, hands the retrieved passages to a model for a source-grounded answer, and gates the browser entry point with a challenge and quotas. Answers cite the pages they came from.

The API handles one request at a time. To continue the conversation, choose **Follow up** in the browser. It can send a short excerpt from the previous question and answer with the new question. The browser keeps that excerpt only in the current page's memory.

Live answers do not speak on the author's behalf. When in doubt, trust the linked public page.
