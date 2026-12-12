// Tests for question detection and thread grouping. Run with `npm test`.
// Paseo bundles only what index.client.tsx and index.server.ts import, so this file never ships in
// a plugin bundle, and its `node:` imports never meet the client import rules.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_RESOLVE_MS, detectQuestion, threadGroup, type ThreadStateInput } from "./project.ts";

const FENCE = "```";

type Case = [name: string, text: string, expected: string | null];

function cases(list: Case[]) {
  for (const [name, text, expected] of list) {
    test(name, () => assert.equal(detectQuestion(text), expected));
  }
}

describe("detectQuestion: explicit marker", () => {
  cases([
    ["marker present", "Built both layouts.\n\nQuestion for you: Should the sidebar default to collapsed?", "Should the sidebar default to collapsed?"],
    ["bold marker + options after it", "Two ways to do this.\n\n**Question for you:** Which approach do you want?\n- A: cache on the client\n- B: cache on the server", "Which approach do you want?"],
    ["marker alone, question on next line", "Done with the draft.\n\nQuestion for you:\nKeep the old API alive for one release?", "Keep the old API alive for one release?"],
    ["marker beats a trailing '?' heuristic", "Question for you: Ship it today", "Ship it today"],
    ["marker only in the middle", "Question for you: unused heading\n\nNever mind, I worked it out and finished the job.", null],
    ["marker inside a code block", `Here is the prompt line:\n\n${FENCE}\nQuestion for you: Which option?\n${FENCE}`, null],
  ]);
});

describe("detectQuestion: trailing question mark", () => {
  cases([
    ["question at the end", "Fixed the login redirect.\n\nI can either keep the legacy cookie or drop it. Which do you prefer?", "I can either keep the legacy cookie or drop it. Which do you prefer?"],
    ["long question shown alone", "Fixed it.\n\nThe old flag is unused now. Should I also remove the migration script that sets it?", "Should I also remove the migration script that sets it?"],
    ["short question keeps prior sentence", "Tests pass. There are two config files left over from the migration. Delete them?", "There are two config files left over from the migration. Delete them?"],
    ["question only in the middle", "Why did the build fail? The cache key was stale.\n\nI cleared it and the build passes now.", null],
    ["question inside a code block", `Added the check.\n\n${FENCE}ts\nconst ok = isReady() ? "yes" : "no?";\n// what now?\n${FENCE}`, null],
    ["question in inline code only", "Renamed the helper to `isReady?`", null],
    ["plain statement", "Fixed the login redirect; tests pass.\n\nChanged two files and updated the docs.", null],
    ["question in a blockquote", "The user asked earlier:\n\n> Can we drop IE support?", null],
    ["question as a heading", "Summary of changes.\n\n## Why did this break?", null],
    ["empty reply", "", null],
  ]);
});

describe("detectQuestion: edge cases", () => {
  cases([
    // Line endings and whitespace.
    ["Windows line endings, marker", "Done.\r\n\r\nQuestion for you: Ship it today?\r\n", "Ship it today?"],
    ["Windows line endings, trailing '?'", "Done.\r\n\r\nShould I also update the changelog for this release?\r\n", "Should I also update the changelog for this release?"],
    ["trailing blank lines after a question", "Done.\n\nShould I also update the changelog for this release?\n\n\n", "Should I also update the changelog for this release?"],
    ["trailing whitespace-only lines after a marker", "Done.\n\nQuestion for you: Ship it today\n\n   \n", "Ship it today"],
    ["whitespace-only reply", "  \n\n\t\n", null],

    // Marker spelling.
    ["marker in capitals", "Done.\n\nQUESTION FOR YOU: Ship it today", "Ship it today"],
    ["marker in lower case", "done.\n\nquestion for you: ship it today", "ship it today"],
    ["marker with leading and inner padding", "Done.\n\n   Question for you:    Ship it   today  ", "Ship it today"],
    ["marker as a list item", "Done.\n\n- Question for you: Ship it today", "Ship it today"],
    ["marker text in inline code is not a marker", "Threads end with `Question for you:` when blocked.", null],

    // Options after the marker.
    ["numbered options after the marker", "Two options.\n\nQuestion for you: Which approach?\n1. Client cache\n2. Server cache", "Which approach?"],
    ["numbered options after a blank line", "Two options.\n\nQuestion for you: Which approach?\n\n1. Client cache\n2. Server cache", "Which approach?"],
    ["lettered options after the marker", "Two options.\n\nQuestion for you: Which approach?\n\na) Client cache\nb) Server cache", "Which approach?"],
    ["prose after the options means the marker is stale", "Two options.\n\nQuestion for you: Which approach?\n\n1. Client cache\n2. Server cache\n\nI went with the client cache.", null],

    // Code after the question: a reply that ends in code never reads as a question.
    ["question followed by a code block", `Here is the patch.\n\nShould I apply it to main as well?\n\n${FENCE}diff\n- a\n+ b\n${FENCE}`, null],
    ["marker followed by a code block", `Here is the patch.\n\nQuestion for you: Apply it to main as well?\n\n${FENCE}diff\n- a\n+ b\n${FENCE}`, null],
    ["unclosed code fence swallows the rest", `Here:\n\n${FENCE}\nwhat now?`, null],
    ["tilde fence", "Here:\n\n~~~\nwhat now?\n~~~", null],

    // Other things that end in "?" but don't ask the user anything.
    ["URL with a query string at the end", "Deployed the preview.\n\nIt is live at https://example.com/search?q=paseo", null],
    ["markdown link whose URL has a '?'", "Deployed the preview.\n\nSee [the preview](https://example.com/?ref=a?)", null],
    ["question in an HTML comment", "Done. <!-- should I mention the flag? -->", null],
    ["question in a table", "| file | ok? |\n|---|---|\n| a.ts | yes? |", null],
    ["emoji after the question mark", "Done.\n\nShip it? 🚀", null],

    // Punctuation the fallback should still accept.
    ["question mark inside closing quotes", "Done.\n\nShould the button say \"Save changes?\"", "Should the button say \"Save changes?\""],
    ["question with a markdown link", "Done.\n\nShould I also update [the docs](https://example.com/docs)?", "Should I also update the docs?"],
  ]);

  test("very long reply ending in a question", () => {
    const log = Array.from({ length: 5000 }, (_, i) => `Line ${i}: copied a file, nothing to report.`).join("\n");
    const text = `${log}\n\nShould I also remove the old migration script that sets the flag?`;
    assert.equal(detectQuestion(text), "Should I also remove the old migration script that sets the flag?");
  });

  test("very long reply with a question only near the top", () => {
    const log = Array.from({ length: 5000 }, (_, i) => `Line ${i}: copied a file, nothing to report.`).join("\n");
    assert.equal(detectQuestion(`Should I keep going?\n\n${log}`), null);
  });

  test("long question is clipped to max with an ellipsis", () => {
    const got = detectQuestion(`Done.\n\nQuestion for you: ${"word ".repeat(100)}ok?`);
    assert.ok(got);
    assert.equal(got.length, 200);
    assert.ok(got.endsWith("…"));
  });

  test("custom max", () => {
    assert.equal(detectQuestion("Question for you: Should I ship the release today?", 10), "Should I…");
  });
});

// Known bugs found while writing these tests. Each is marked `todo`: it runs and reports, but does
// not fail `npm test`. Remove the `todo` once the behaviour is fixed.
describe("detectQuestion: known bugs", () => {
  test(
    "a dot inside a file name, version or URL doesn't split the question",
    { todo: "sentence splitter breaks on every '.', e.g. shows \"Should I update shared/project. ts too?\"" },
    () => {
      assert.equal(detectQuestion("Fixed it.\n\nShould I update shared/project.ts too?"), "Should I update shared/project.ts too?");
      assert.equal(
        detectQuestion("Tests pass.\n\nShould I bump the version to 2.1.0 before tagging?"),
        "Should I bump the version to 2.1.0 before tagging?",
      );
    },
  );

  test(
    "marker with extra spaces inside it",
    { todo: "MARKER_LINE needs single spaces and no space before ':'; the marker is missed, and its text leaks into the fallback" },
    () => {
      assert.equal(detectQuestion("Done.\n\nQuestion  for you: Ship it today"), "Ship it today");
      assert.equal(detectQuestion("Done.\n\nQuestion for you : Ship it today"), "Ship it today");
      assert.equal(detectQuestion("Done.\n\nQuestion  for you: Ship it today?"), "Ship it today?");
    },
  );

  test(
    "full-width question mark (？) ends a question",
    { todo: "the fallback only accepts ASCII '?', so CJK questions without the marker are missed" },
    () => {
      assert.equal(detectQuestion("完了しました。\n\nこの変更をマージしてもよいですか？"), "この変更をマージしてもよいですか？");
    },
  );
});

describe("detectQuestion: non-English text with the marker", () => {
  cases([["full-width question mark after the marker", "完了しました。\n\nQuestion for you: この変更をマージしてもよいですか？", "この変更をマージしてもよいですか？"]]);
});

describe("threadGroup", () => {
  const NOW = Date.parse("2026-12-11T12:00:00Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const base: ThreadStateInput = {
    status: "idle",
    requiresAttention: false,
    attentionReason: null,
    backgroundWorkCount: 0,
    lastActivityAt: ago(60_000),
    resolvedAt: undefined,
    question: undefined,
  };
  const groups: Array<[string, Partial<ThreadStateInput>, ReturnType<typeof threadGroup>]> = [
    // Ported from the original script.
    ["idle, no question -> idle", {}, "idle"],
    ["idle with question -> waiting", { question: "Which one?" }, "waiting"],
    ["question + new turn running -> working", { question: "Which one?", status: "running" }, "working"],
    ["question + resolved -> resolved", { question: "Which one?", resolvedAt: ago(0) }, "resolved"],
    ["question + 8 days idle -> resolved", { question: "Which one?", lastActivityAt: ago(8 * 864e5) }, "resolved"],
    ["finished unread, no question -> idle", { requiresAttention: true, attentionReason: "finished" }, "idle"],
    ["permission prompt -> waiting", { status: "running", requiresAttention: true, attentionReason: "permission" }, "waiting"],
    // Edge cases.
    ["error status -> waiting, even when resolved", { status: "error", resolvedAt: ago(0) }, "waiting"],
    ["error attention -> waiting", { requiresAttention: true, attentionReason: "error" }, "waiting"],
    ["question + initializing -> working", { question: "Which one?", status: "initializing" }, "working"],
    ["question + background work -> working", { question: "Which one?", backgroundWorkCount: 1 }, "working"],
    ["whitespace-only question -> idle", { question: "   " }, "idle"],
    ["empty question -> idle", { question: "" }, "idle"],
    ["non-string question -> idle", { question: 42 }, "idle"],
    ["null question -> idle", { question: null }, "idle"],
    ["non-string resolvedAt is not resolved", { question: "Which one?", resolvedAt: 123 }, "waiting"],
    ["exactly 7 days idle is not yet resolved", { question: "Which one?", lastActivityAt: ago(AUTO_RESOLVE_MS) }, "waiting"],
    ["just over 7 days idle -> resolved", { lastActivityAt: ago(AUTO_RESOLVE_MS + 1) }, "resolved"],
    ["unparseable lastActivityAt never auto-resolves", { question: "Which one?", lastActivityAt: "not a date" }, "waiting"],
  ];
  for (const [name, patch, expected] of groups) {
    test(name, () => assert.equal(threadGroup({ ...base, ...patch }, NOW), expected));
  }

  test("defaults `now` to the current time", () => {
    assert.equal(threadGroup({ ...base, question: "Which one?", lastActivityAt: new Date().toISOString() }), "waiting");
  });
});
