---
tags: [local-tts]
max_turns: 40
timeout_seconds: 1200
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Below is a short guide in markdown. Write me a small TypeScript program that makes one audio file per section (each `##` heading starts a section), read by a calm narrator, plus a manifest.json listing each file with its duration and its number of words. Run it so I can see the result.

```markdown
# Getting started with the tide table

## Reading the chart

Each row is one day. The first column shows high water, the second shows low water, and the numbers are metres above the harbour datum.

## Planning a crossing

Leave two hours before high water. The current is weakest then, and the sandbar off the point is covered by at least a metre and a half.

## When the weather turns

If the wind rises above twenty knots, stay in port. The crossing takes forty minutes on a calm day, and there is no shelter on the way.
```
