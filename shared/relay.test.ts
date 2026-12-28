// Tests for the brief a thread starts from and for how much of its reply wakes the coordinator.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { formatBrief, reportMode, turnSource } from "./relay.ts";
import { AUTO_RESOLVE_MS, detectQuestion, threadGroup } from "./project.ts";
import { BRIEF_NOTE, formatReport, parseReport } from "./report.ts";

const COORDINATOR = "coord-1";
const fromCoordinator = { type: "tool_call", agentMessage: { sender: { id: COORDINATOR } } };
const fromHelper = { type: "tool_call", agentMessage: { sender: { id: "helper-9" } } };

describe("formatBrief", () => {
  test("every field under its heading, in order", () => {
    assert.equal(
      formatBrief({ goal: "Fix the login redirect.", background: "Repo: /tmp/app", done_when: "npm test passes.", dont_touch: "Do not push.", report: "The commit." }),
      "GOAL\nFix the login redirect.\n\nBACKGROUND\nRepo: /tmp/app\n\nDONE WHEN\nnpm test passes.\n\nDO NOT TOUCH\nDo not push.\n\nREPORT BACK\nThe commit.",
    );
  });
  test("empty and blank fields are left out", () => {
    assert.equal(formatBrief({ goal: " Fix it. ", background: "  ", done_when: "Tests pass." }), "GOAL\nFix it.\n\nDONE WHEN\nTests pass.");
  });
});

describe("turnSource", () => {
  const task = formatBrief({ goal: "Fix it.", done_when: "Tests pass." });
  test("the first turn, started by the brief, is the coordinator's", () => {
    assert.equal(turnSource([{ type: "user_message", text: `${task}\n` }, { type: "assistant_message", text: "Done." }], COORDINATOR, task), "coordinator");
  });
  test("a message from the coordinator", () => {
    assert.equal(turnSource([fromCoordinator, { type: "assistant_message", text: "Done." }], COORDINATOR, task), "coordinator");
  });
  test("the user typing in the thread", () => {
    assert.equal(turnSource([{ type: "user_message", text: "could it be the vendors?" }], COORDINATOR, task), "user");
  });
  test("the user's words outrank a coordinator message in the same turn", () => {
    assert.equal(turnSource([fromCoordinator, { type: "user_message", text: "also this" }], COORDINATOR, task), "user");
  });
  test("a helper the thread started reports back", () => {
    assert.equal(turnSource([fromHelper, { type: "assistant_message", text: "Nothing new." }], COORDINATOR, task), "other");
  });
  test("an empty turn, or one with no known coordinator", () => {
    assert.equal(turnSource([], COORDINATOR, task), "other");
    assert.equal(turnSource([fromCoordinator], null, null), "other");
  });
});

describe("reportMode", () => {
  const Q = "Can I use up to 10 paid Firecrawl reads to retest the price fix on real shop pages?";
  test("a failure is always sent in full", () => {
    assert.equal(reportMode({ outcome: "failed", source: "user", question: null, previousQuestion: Q }), "full");
  });
  test("a helper finishing while the same question is open is not reported again", () => {
    assert.equal(reportMode({ outcome: "completed", source: "other", question: Q, previousQuestion: Q }), "skip");
  });
  test("the same question in other punctuation and case is still the same", () => {
    assert.equal(reportMode({ outcome: "completed", source: "other", question: Q.toUpperCase().replace("?", " ?"), previousQuestion: Q }), "skip");
  });
  test("the user speaking to the thread and getting the same question back is not reported", () => {
    assert.equal(reportMode({ outcome: "completed", source: "user", question: Q, previousQuestion: Q }), "skip");
  });
  test("the coordinator prompted the turn, so it hears the repeated question", () => {
    assert.equal(reportMode({ outcome: "completed", source: "coordinator", question: Q, previousQuestion: Q }), "full");
  });
  test("a new question is reported", () => {
    assert.equal(reportMode({ outcome: "completed", source: "other", question: "Merge terra now?", previousQuestion: Q }), "full");
  });
  test("the first question is reported", () => {
    assert.equal(reportMode({ outcome: "completed", source: "other", question: Q, previousQuestion: null }), "full");
  });
  test("a turn the user started sends one line", () => {
    assert.equal(reportMode({ outcome: "completed", source: "user", question: null, previousQuestion: null }), "brief");
    assert.equal(reportMode({ outcome: "completed", source: "user", question: "Merge terra now?", previousQuestion: Q }), "brief");
  });
  test("ordinary finished work is sent in full", () => {
    assert.equal(reportMode({ outcome: "completed", source: "coordinator", question: null, previousQuestion: null }), "full");
    assert.equal(reportMode({ outcome: "completed", source: "other", question: null, previousQuestion: Q }), "full");
  });
});

describe("brief reports", () => {
  const text = "No. Faking more partners lowered the score.\n\n| Version | Score |\n|---|---|\n| Honest | 8.71 |\n\nQuestion for you: Can I use 10 paid reads?";
  test("carry the first line, the question and the note, and still parse as a card", () => {
    const message = formatReport({ title: "Raise the score", threadId: "t1", outcome: "completed", text, mode: "brief" });
    assert.equal(message.includes("8.71"), false);
    assert.equal(message.endsWith(BRIEF_NOTE), true);
    const report = parseReport(message);
    assert.equal(report?.state, "asks");
    assert.equal(report?.question, "Can I use 10 paid reads?");
    assert.equal(report?.headline, "No. Faking more partners lowered the score.");
  });
  test("a failure ignores brief", () => {
    const message = formatReport({ title: "T", threadId: "t1", outcome: "failed", text: "", error: "boom", mode: "brief" });
    assert.equal(message.endsWith("Error: boom"), true);
  });
});

describe("detectQuestion: markerOnly, for a coordinator's own questions", () => {
  test("a marker line counts", () => {
    assert.equal(detectQuestion("Both pass.\n\nQuestion for you: Merge terra into main now?", 200, { markerOnly: true }), "Merge terra into main now?");
  });
  test("a relayed thread question that only ends in '?' does not", () => {
    const text = "Raise the score asks: can it use up to 10 paid Firecrawl reads?";
    assert.equal(detectQuestion(text, 200, { markerOnly: true }), null);
    assert.equal(detectQuestion(text), text);
  });
});

describe("threadGroup: an open question outlives auto-resolve", () => {
  const NOW = Date.parse("2026-12-28T00:00:00Z");
  const old = new Date(NOW - AUTO_RESOLVE_MS - 60_000).toISOString();
  const base = { status: "idle", requiresAttention: false, attentionReason: null, backgroundWorkCount: 0, lastActivityAt: old, resolvedAt: null, question: null };
  test("over a week idle with a question is still waiting", () => {
    assert.equal(threadGroup({ ...base, question: "Can I use 10 paid reads?" }, NOW), "waiting");
  });
  test("over a week idle with no question resolves", () => {
    assert.equal(threadGroup(base, NOW), "resolved");
  });
  test("resolved by hand wins over a question", () => {
    assert.equal(threadGroup({ ...base, question: "Still?", resolvedAt: old }, NOW), "resolved");
  });
});
