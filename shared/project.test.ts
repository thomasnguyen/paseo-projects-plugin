// Tests for question detection, thread grouping, summaries and thread report cards. Run with `npm test`.
// Paseo bundles only what index.client.tsx and index.server.ts import, so this file never ships in
// a plugin bundle, and its `node:` imports never meet the client import rules.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_RESOLVE_MS, KEY, QUESTION_SCAN_CHARS, coordinatorDraftPatch, detectQuestion, sentences, summarize, threadGroup, type ThreadStateInput } from "./project.ts";
import { formatReport, parseReport, stripMarkdown } from "./report.ts";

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

// Formerly known bugs, marked `todo` until they were fixed.
describe("detectQuestion: fixed bugs", () => {
  test("a dot inside a file name, version or URL doesn't split the question", () => {
    assert.equal(detectQuestion("Fixed it.\n\nShould I update shared/project.ts too?"), "Should I update shared/project.ts too?");
    assert.equal(
      detectQuestion("Tests pass.\n\nShould I bump the version to 2.1.0 before tagging?"),
      "Should I bump the version to 2.1.0 before tagging?",
    );
    assert.equal(detectQuestion("Done.\n\nShould I point example.com at it?"), "Should I point example.com at it?");
  });

  test("marker with extra spaces inside it", () => {
    assert.equal(detectQuestion("Done.\n\nQuestion  for you: Ship it today"), "Ship it today");
    assert.equal(detectQuestion("Done.\n\nQuestion for you : Ship it today"), "Ship it today");
    assert.equal(detectQuestion("Done.\n\nQuestion  for you: Ship it today?"), "Ship it today?");
  });

  test("full-width question mark (？) ends a question", () => {
    assert.equal(detectQuestion("完了しました。\n\nこの変更をマージしてもよいですか？"), "この変更をマージしてもよいですか？");
  });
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
    ["question + 8 days idle -> still waiting", { question: "Which one?", lastActivityAt: ago(8 * 864e5) }, "waiting"],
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

// Regression tests for the failures found by the stress harness (/private/tmp/plugin-stress). Each
// case name starts with the harness case ID.
const DONE = "Fixed the parser; tests pass.\n\n";

describe("detectQuestion: stress regressions", () => {
  cases([
    ["DQ10 marker inside a blockquote", `${DONE}The user's earlier message said:\n\n> Question for you: Should we ship on Friday?`, null],
    ["DQ16 marker followed by several detail lists", `${DONE}Question for you: Want the deploy too?\n\n- a\n- b\n\n- c\n- d\n\n1. e\n2. f`, null],
    ["DQ19 marker in an HTML comment spanning lines", `${DONE}<!--\nQuestion for you: hidden?\n-->`, null],
    ["DQ25 GFM table without leading pipes", `${DONE}Case | Result\n--- | ---\nURL | ok?`, null],
    ["DQ27 blockquote with a lazy continuation line", `${DONE}> The user asked whether\nwe should ship today?`, null],
    ["DQ29 URL ending in '?'", `${DONE}Docs: https://example.com/search?`, null],
    ["DQ31 full-width ？ without the marker", `${DONE}要继续部署吗？`, "要继续部署吗？"],
    ["DQ35 4-space indented code", `${DONE}Output:\n\n    $ prompt> continue?`, null],
    ["DQ41 emoji after the question mark", `${DONE}Ready to merge? 🚀`, "Ready to merge?"],
    ["DQ41 several emoji after the question mark", "Done.\n\nShip it? 🚀✨", "Ship it?"],
    ["DQ42 heading directly above the question", `${DONE}## Next\nShould I continue with phase two?`, "Should I continue with phase two?"],
    ["DQ48 list item that mentions the marker", `${DONE}Checked:\n- Question for you: lines are recognised\n- fallbacks work`, null],
  ]);
});

describe("detectQuestion: marker and option rules", () => {
  cases([
    ["loose list of options, one item per block", "Two options.\n\nQuestion for you: Which approach?\n\n1. Client cache\n\n2. Server cache", "Which approach?"],
    ["options with nested detail", "Two options.\n\nQuestion for you: Which approach?\n\n- A: client cache\n  - faster\n- B: server cache\n  - simpler", "Which approach?"],
    ["marker list item with its own sub-options", "Done.\n\n- Question for you: Which approach?\n  - A\n  - B", "Which approach?"],
    ["marker alone, options under the question", "Done.\n\nQuestion for you:\nWhich approach?\n- A\n- B", "Which approach?"],
    ["marker with a closing paren number", "Done.\n\n1) Question for you: Ship it today?", "Ship it today?"],
    ["bold marker with the colon outside", "Done.\n\n**Question for you**: Ship it today?", "Ship it today?"],
    ["marker in a heading", "Done.\n\n## Question for you: ship?", null],
    ["marker in a table row", "Done.\n\n| Question for you: ship? | x |", null],
    ["marker in an indented code block", "Done.\n\n    Question for you: ship?", null],
    ["marker in a 4-backtick fence that contains ```", "Done.\n\n````\n```\nQuestion for you: x?\n```\n````", null],
    ["indented list continuation is prose, not code", "Notes:\n\n- First point\n\n    Should I also cover the second point?", "Should I also cover the second point?"],
    ["question mark inside a code span with no partner", "Done.\n\nShould I keep the ``` fence?", "Should I keep the ``` fence?"],
    ["inline backtick fence is not a fence", "Done.\n\n```js``` is inline. Should I keep it?", "code is inline. Should I keep it?"],
    ["snake_case survives in the question", "Done.\n\nShould I rename my_old_flag as well?", "Should I rename my_old_flag as well?"],
    ["question after an HTML comment on its own line", "Done.\n\nShould I ship it now?\n<!-- internal note -->", "Should I ship it now?"],
    ["unclosed HTML comment hides the rest", "Done.\n\n<!-- draft\nShould I ship it now?", null],
    ["emoji without a question mark", "Done.\n\nShipped it 🚀", null],
    ["question about a URL with a path", "Done.\n\nShould I open https://example.com/x?", null],
  ]);

  test("sentence splitter keeps dots inside words", () => {
    assert.deepEqual(sentences("Read shared/project.ts first. Then bump 2.1.0! Ok? Fine"), [
      "Read shared/project.ts first.",
      "Then bump 2.1.0!",
      "Ok?",
      "Fine",
    ]);
    assert.deepEqual(sentences("完了しました。マージしますか？"), ["完了しました。", "マージしますか？"]);
    assert.deepEqual(sentences('He said "stop." Then left.'), ['He said "stop."', "Then left."]);
  });
});

describe("detectQuestion: the scan cap doesn't change results", () => {
  const filler = Array.from({ length: 4000 }, (_, i) => `Line ${i}: copied a file, nothing to report.`).join("\n");

  test("a code fence opened above the cap still hides the question", () => {
    const text = `Done.\n\n${FENCE}\n${filler}\nShould I continue?\n${FENCE}`;
    assert.ok(text.length > QUESTION_SCAN_CHARS * 2);
    assert.equal(detectQuestion(text), null);
  });

  test("a code fence closed above the cap doesn't hide the question", () => {
    const text = `Done.\n\n${FENCE}\n${filler}\n${FENCE}\n${filler}\n\nShould I continue with the rest?`;
    assert.equal(detectQuestion(text), "Should I continue with the rest?");
  });

  test("the marker and its options after a long reply", () => {
    const text = `${filler}\n\nQuestion for you: Which approach?\n\n- A\n- B`;
    assert.equal(detectQuestion(text), "Which approach?");
  });

  test("same result with and without the cap on every case in this file's size range", () => {
    // A reply under the cap is read whole; padding it at the top must not change the answer.
    for (const text of ["Done.\n\nShip it today?", "Done.\n\nQuestion for you: Which?\n\n1. A\n2. B", `Done.\n\n${FENCE}\nx?\n${FENCE}`]) {
      assert.equal(detectQuestion(`${filler}\n\n${text}`), detectQuestion(text));
    }
  });
});

describe("summarize: headline for the panel and the card", () => {
  const sums: Array<[string, string, string]> = [
    ["plain first line", "Fixed the redirect; tests pass.\n\nMore.", "Fixed the redirect; tests pass."],
    ["skips an image-only line", "![Image](file:///Users/me/shot.jpg)\n\nFixed the redirect.", "Fixed the redirect."],
    ["skips a linked image", "[![badge](https://x/b.svg)](https://x)\nFixed the redirect.", "Fixed the redirect."],
    ["drops an image but keeps the text around it", "![Image](file:///shot.jpg) Fixed the redirect.", "Fixed the redirect."],
    ["PR18 skips a language-tagged code block", "```ts\nconst x = 1;\n```\nRefactored the config loader.", "Refactored the config loader."],
    ["PR19 skips a bare code block", "```\nnpm test\n```\nAll tests pass.", "All tests pass."],
    ["skips a tilde code block", "~~~\nnpm test\n~~~\nAll tests pass.", "All tests pass."],
    ["PR21 skips a table", "| case | result |\n|---|---|\n| a | ok |\n\nAll cases pass.", "All cases pass."],
    ["skips a table without leading pipes", "case | result\n--- | ---\na | ok\n\nAll cases pass.", "All cases pass."],
    ["skips a rule and an HTML comment", "---\n<!-- note\nmore -->\nShipped.", "Shipped."],
    ["strips heading, emphasis, links and code", "## **Fixed** [the redirect](https://x) in `auth.ts`", "Fixed the redirect in auth.ts"],
    ["strips quote and list markers", "> - [x] Shipped it", "Shipped it"],
    ["strips a Summary: prefix", "**Summary:** shipped v2.", "shipped v2."],
    ["keeps snake_case", "Renamed old_flag to new_flag.", "Renamed old_flag to new_flag."],
    ["CRLF", "\r\n\r\nFixed it.\r\nMore.", "Fixed it."],
    ["nothing but code", "```\nx\n```", ""],
    ["empty", "", ""],
  ];
  for (const [name, text, expected] of sums) test(name, () => assert.equal(summarize(text), expected));

  test("clips to max", () => {
    assert.equal(summarize("word ".repeat(100), 20), "word word word word…");
  });
});

describe("thread reports: header and card", () => {
  const ID = "a1b2c3d4-0000-4000-8000-000000000001";
  const report = (text: string, title: string | null = "Fix login") =>
    parseReport(formatReport({ title, threadId: ID, outcome: "completed", text }));

  test("finished report", () => {
    const message = formatReport({ title: "Fix login", threadId: ID, outcome: "completed", text: "Fixed the redirect; tests pass.\n\nDetails here." });
    assert.equal(message, `[Thread update] "Fix login" (thread_id ${ID}) finished a turn.\n\nFixed the redirect; tests pass.\n\nDetails here.`);
    assert.deepEqual(parseReport(message), {
      threadId: ID,
      title: "Fix login",
      state: "finished",
      question: null,
      headline: "Fixed the redirect; tests pass.",
      details: "Details here.",
    });
  });

  test("asks-you report carries the question on its own line", () => {
    const message = formatReport({ title: "Fix login", threadId: ID, outcome: "completed", text: "Fixed it.\n\nQuestion for you: Deploy now?" });
    assert.equal(
      message,
      `[Thread update] "Fix login" (thread_id ${ID}) finished a turn and asks you.\n[Question] Deploy now?\n\nFixed it.\n\nQuestion for you: Deploy now?`,
    );
    const parsed = parseReport(message);
    assert.equal(parsed?.state, "asks");
    assert.equal(parsed?.question, "Deploy now?");
    assert.equal(parsed?.headline, "Fixed it.");
  });

  test("a precomputed question is used as is", () => {
    const message = formatReport({ title: "T", threadId: ID, outcome: "completed", text: "Fixed it.", question: "Ship it?" });
    assert.equal(parseReport(message)?.state, "asks");
    assert.equal(formatReport({ title: "T", threadId: ID, outcome: "completed", text: "Ship it today?", question: null }).split("\n")[0].endsWith("finished a turn."), true);
  });

  test("failed report", () => {
    const parsed = parseReport(formatReport({ title: "T", threadId: ID, outcome: "failed", text: "Question for you: ignored?", error: "Line1\nLine2" }));
    assert.equal(parsed?.state, "failed");
    assert.equal(parsed?.headline, "Error: Line1");
    assert.equal(parsed?.question, null);
  });

  // The card and the Threads panel agree: the card is "asks" exactly when detectQuestion() on the
  // full reply finds a question.
  const agree: Array<[string, string]> = [
    ["PR14 marker after the 6000-character cut", `Did the work.\n${"y".repeat(6100)}\n\nQuestion for you: Deploy now?`],
    ["PR15 cut inside a code fence, marker after it", `Did the work.\n${FENCE}\n${"z".repeat(5990)}\n${FENCE}\nQuestion for you: Deploy?`],
    ["PR23 marker inside a code block", `Done.\n\n${FENCE}\nQuestion for you: example only\n${FENCE}`],
    ["PR24 marker in an earlier paragraph, prose after", "Done.\n\nQuestion for you: Should I also deploy?\n\nNever mind, I deployed it."],
    ["PR25 empty marker at the end", "Done.\n\nQuestion for you:"],
    ["PR26 question without the marker", "Done. I can also add caching.\n\nShould I add caching to the API layer?"],
    ["PR27 marker in a blockquote", "Done.\n\n> Question for you: quoted from the task"],
    ["PR30 URL ending in '?'", "Done.\n\nDocs: https://example.com/search?"],
    ["several marker lines", "Done.\n\nQuestion for you: A?\nQuestion for you: B?"],
  ];
  for (const [name, text] of agree) {
    test(`card agrees with the panel: ${name}`, () => {
      const waiting = detectQuestion(text) != null;
      assert.equal(report(text)?.state, waiting ? "asks" : "finished");
    });
  }
  test("PR14 and PR26 are 'asks', PR23-PR25, PR27 and PR30 are 'finished'", () => {
    assert.equal(report(agree[0][1])?.state, "asks");
    assert.equal(report(agree[5][1])?.state, "asks");
    for (const i of [2, 3, 4, 6, 7]) assert.equal(report(agree[i][1])?.state, "finished", agree[i][0]);
  });

  test("PR06 newline in the title", () => {
    const parsed = report("Done.", "Line one\nline two");
    assert.equal(parsed?.title, "Line one\nline two");
    assert.equal(parsed?.threadId, ID);
  });

  test("PR07 U+2028 and U+2029 in the title stay on the header line", () => {
    const title = "Line\u2028two\u2029three\u0085four";
    const message = formatReport({ title, threadId: ID, outcome: "completed", text: "Done." });
    assert.ok(!/[\n\r\u2028\u2029\u0085]/.test(message.split("\n")[0]));
    assert.equal(parseReport(message)?.title, title);
  });

  test("titles with quotes, backslashes or a fake header tail round-trip", () => {
    for (const title of ['Fix "quoted" and "nested \\"esc\\""', 'a" (thread_id fake) finished a turn.', "C:\\path\\to", "🚀 Ship 👩‍💻"]) {
      const parsed = report("Done.", title);
      assert.equal(parsed?.title, title);
      assert.equal(parsed?.threadId, ID);
    }
  });

  test("null title shows the thread id; empty title falls back to the sender", () => {
    assert.equal(report("Done.", null)?.title, ID);
    assert.equal(parseReport(`[Thread update] "" (thread_id ${ID}) finished a turn.\n\nDone.`, "Sender")?.title, "Sender");
  });

  test("PR18, PR19, PR21 headline skips code and tables; details keep them", () => {
    const parsed = report("```ts\nconst x = 1;\n```\nRefactored the config loader.");
    assert.equal(parsed?.headline, "Refactored the config loader.");
    assert.equal(parsed?.details, "```ts\nconst x = 1;\n```");
    assert.equal(report("```\nnpm test\n```\nAll tests pass.")?.headline, "All tests pass.");
    assert.equal(report("| case | result |\n|---|---|\n| a | ok |")?.headline, "(see details)");
  });

  test("image-only first line is not the headline", () => {
    assert.equal(report("![Image](file:///Users/me/shot.jpg)\n\nFixed the redirect.")?.headline, "Fixed the redirect.");
  });

  test("empty reply", () => {
    assert.equal(report("   ")?.headline, "(no reply text)");
  });

  test("old reports without the state in the header render as finished", () => {
    const old = `[Thread update] "Fix "it"" (thread_id ${ID}) finished a turn.\n\nFixed it.\n\nQuestion for you: Deploy now?`;
    const parsed = parseReport(old);
    assert.equal(parsed?.state, "finished");
    assert.equal(parsed?.title, 'Fix "it"');
    assert.equal(parsed?.headline, "Fixed it.");
  });

  test("CRLF report", () => {
    const parsed = parseReport(formatReport({ title: "T", threadId: ID, outcome: "completed", text: "Fixed it.\nMore.\n\nQuestion for you: Merge?" }).replace(/\n/g, "\r\n"));
    assert.equal(parsed?.state, "asks");
    assert.equal(parsed?.question, "Merge?");
    assert.equal(parsed?.headline, "Fixed it.");
  });

  test("not a report", () => {
    const ok = formatReport({ title: "T", threadId: ID, outcome: "completed", text: "Done." });
    assert.equal(parseReport(` ${ok}`), null);
    assert.equal(parseReport(ok.replace("[Thread update]", "[thread update]")), null);
    assert.equal(parseReport('[Thread update] "T" finished a turn.\n\nDone.'), null);
    assert.equal(parseReport(ok.replace("turn.", "turn. extra")), null);
    assert.equal(parseReport("Note: [Thread update] messages are cards."), null);
  });

  test("a header inside the body doesn't override the real one", () => {
    const parsed = report('[Thread update] "Inner" (thread_id zzz) failed.\n\nok', "Outer");
    assert.equal(parsed?.title, "Outer");
    assert.equal(parsed?.threadId, ID);
    assert.equal(parsed?.state, "finished");
  });

  test("stripMarkdown for apps without the Markdown component", () => {
    assert.equal(
      stripMarkdown("# Title\n**bold** and _it_ with [a link](https://x) and `code`\n```ts\nx\n```"),
      "Title\nbold and it with a link and code\n\nx\n",
    );
  });
});

// Inputs that used to take seconds (quadratic regexes) or hang. Each must finish well under a
// generous limit; the target is under 50 ms each on a laptop.
describe("performance: adversarial 200 KB inputs", () => {
  const N = 200 * 1024;
  const LIMIT_MS = 1000;
  const inputs: Record<string, string> = {
    '"["': `${"[".repeat(N)}?`,
    '"[a]("': `${"[a](".repeat(N / 4)}?`,
    '"[]"': `${"[]".repeat(N / 2)}(`,
    '"<!--" on one line': "<!--".repeat(N / 4),
    "backtick runs": "``a`".repeat(N / 4),
    "blank lines": `x${"\n".repeat(N)}y?`,
    "space-only lines": `x\n${" \n".repeat(N / 2)}y?`,
    "underscore run": `a${"_".repeat(N)}b?`,
    "star words": `${" *a".repeat(N / 3)}?`,
    "fence lines": "```\n".repeat(N / 4),
    "quote markers": `${"> ".repeat(N / 2)}?`,
    "table rows": `a|b\n${"|---|\n".repeat(N / 6)}`,
    "marker lines": "Question for you: x?\n".repeat(N / 21),
    "list items after a marker": `Question for you: x?\n${"- a\n".repeat(N / 4)}`,
    "trailing emoji": `Ship? ${"🚀".repeat(N / 2)}`,
    "single line ending ?": `${"word ".repeat(N / 5)}ok?`,
  };
  const timed = (fn: () => unknown) => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  };
  for (const [name, text] of Object.entries(inputs)) {
    test(name, () => {
      const report = `[Thread update] "T" (thread_id x) finished a turn.\n\n${text}`;
      const times = {
        detectQuestion: timed(() => detectQuestion(text)),
        summarize: timed(() => summarize(text)),
        parseReport: timed(() => parseReport(report)),
        formatReport: timed(() => formatReport({ title: "T", threadId: "x", outcome: "completed", text })),
        stripMarkdown: timed(() => stripMarkdown(text)),
      };
      for (const [fn, ms] of Object.entries(times)) assert.ok(ms < LIMIT_MS, `${fn} took ${ms.toFixed(1)} ms`);
    });
  }
});

describe("coordinatorDraftPatch", () => {
  test("on: sets the coordinator role", () => {
    assert.deepEqual(coordinatorDraftPatch({}, true), { [KEY.role]: "coordinator" });
  });
  test("on: keeps a name set earlier (the patch only replaces the role)", () => {
    assert.deepEqual(coordinatorDraftPatch({ [KEY.name]: "Site" }, true), { [KEY.role]: "coordinator" });
  });
  test("off: removes the role and the name", () => {
    assert.deepEqual(coordinatorDraftPatch({ [KEY.role]: "coordinator", [KEY.name]: "Site" }, false), {
      [KEY.role]: null,
      [KEY.name]: null,
    });
  });
  test("never touches a thread", () => {
    assert.equal(coordinatorDraftPatch({ [KEY.role]: "thread" }, true), null);
    assert.equal(coordinatorDraftPatch({ [KEY.role]: "thread" }, false), null);
  });
});
