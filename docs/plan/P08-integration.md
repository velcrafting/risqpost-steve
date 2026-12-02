# P08: Integration

**Wave 4. Suggested model: GPT Sol (high, Fast). Kind: integration. Needs every other package merged.**

## Goal

One test proves the six beats work together, shared code has one home, and the evidence the project promised is written down.

## Allowed files

`tests/e2e/**`, `tests/support/**`, `agent/lib/slack-post.ts` and `agent/lib/slack-dm.ts` (only to merge the two), `docs/evidence.md` (new), `README.md` (the "Status", "Run and check" and "Next action" sections only).

This is an integration package. If you find a defect in another package's code, write a test that fails because of it, mark it as an expected failure that names the defect, and report it. Do not fix it, except for the merge of the two Slack helpers.

## Build

1. **One Slack helper.** P04 wrote `slack-post.ts` and P05 wrote `slack-dm.ts`. Merge them into `slack-post.ts`, update the imports, and keep both packages' tests passing.
2. **The end-to-end test** (`tests/e2e/six-beats.test.ts`): one stand-in, one fake Slack, the unchanged risqpost fixture, a fixed clock, and the real handlers. In order:
   1. `sendDigests`: the reviewer gets one message with 3 waiting.
   2. The reviewer opens `c-103` from the digest's button and decides with choice `a`.
   3. The reviewer clicks Edit on `c-101`: one turn starts in that thread (the model is not called; assert the hand-off). Then, standing in for the approved result, `decideCard` is called through the desk client, first with a failing text (`checks_failed`, nothing recorded), then with a passing text (recorded).
   4. The reviewer escalates `c-102` to Legal. Steve restarts (fresh channel and handlers; the stand-in keeps running). The Legal member opens and decides.
   5. The Legal member is refused on `c-101`; the reviewer can't open `c-201`.
   6. Every write above left exactly one receipt line, equal to the desk's summary.
   Then run steps 1, 2, 4 and 6 again on the invoices fixture, with that fixture's own cards and people and no code change.
3. **Checks across the whole repository,** as tests:
   - no file contains a Slack token, a bearer token or a signing secret (search for their known shapes);
   - no file outside `desks/`, `docs/` and `README.md` names a subject (use P07's word list);
   - the manifest's scopes equal the architecture's list;
   - `eve info` reports no error and no tool beyond the desk's and the question tool.
4. **`docs/evidence.md`.** For each item, say **shown**, **not shown** or **open**, and point to the test or file that shows it:
   - attribution: each action carries who triggered it, from the chat platform's signed request, and Steve never holds a person's token;
   - eve's release status, terms, retention and support policy (from eve's own documents; say what they do and don't state);
   - hosting: where this can run, including self-hosting;
   - data paths: everything Steve sends anywhere, including eve's traces and telemetry, and how each is turned off;
   - the Slack scopes Steve runs on, against eve's default list;
   - the six beats, each with its test.
   State only what a test or a document shows. Where you could not check something, say so.
5. **README.** Update the status, the run commands and the next action to match what now exists.

## Acceptance tests

- `tests/e2e/six-beats.test.ts` passes on both fixtures.
- The repository-wide checks pass.
- `pnpm run check` passes, and its output is in the end message.

## Out of scope

New features. Fixing other packages' defects. Any claim in `docs/evidence.md` that nothing in the repository supports.
