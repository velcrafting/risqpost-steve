# Desks

A desk supplies decisions through the [desk contract](../contract/desk.openapi.json).
It owns visibility, roles, wording checks, escalation routes and receipts.
Steve uses the same contract for every desk. The local stand-in serves one
fixture at a time.

## Fixture fields

| Field | Meaning |
| --- | --- |
| `desk.id`, `desk.label`, `desk.group_word` | Desk identifier, display label and the desk's word for a group. |
| `people[].id`, `display_name`, `role` | Person identifier, name for cards and receipts, and role wording for refusals. The group lists below control access. |
| `checks[].id`, `kind`, `message` | Check identifier, either `max_length` or `banned_phrase`, and wording to show if it fails. |
| `checks[].limit` or `phrases` | Maximum Unicode character count for `max_length`, or a list of case-insensitive substrings for `banned_phrase`. |
| `groups[].id`, `label` | Group identifier and the label shown on its cards. |
| `groups[].visible_to` | `"all"` or a list of person IDs who can see these cards. The current assignee can also see the card. |
| `groups[].deciders`, `approvers` | Person IDs who can decide when assigned, and person IDs who can complete a second approval. Include an approver in `deciders` so they can finish a card assigned to them. |
| `groups[].second_approval` | Boolean. A decision from outside the approver list goes to its first approver when this is true. |
| `groups[].checks` | Check IDs to run on edited wording. |
| `groups[].escalation_reasons` | List of reasons with `id`, display `label` and a `to` person ID. Use an empty list when escalation is unavailable. |
| `cards[].id`, `group`, `waiting_on` | Card identifier, group ID and initial assignee's person ID. |
| `cards[].priority`, `due_in_minutes` | `urgent` or `normal`, and minutes from stand-in startup to the deadline. |
| `cards[].arrived_minutes_ago` | Optional minutes before stand-in startup that the item came in. It becomes `item.at` when the item has none. |
| `cards[].title`, `item`, `why` | Title, source item and why a decision is needed. The item has `text` and optional `author`, `at` and `link`. |
| `cards[].details` | Optional list of `name` and `value` pairs the desk shows with the card, such as the team that owns it. Steve shows the first four, in order. |
| `cards[].choices` | Drafts with an `id`, `text` and optional `label`. Choice IDs are unique within a card. |

## Add a desk

1. Copy a sample to `desks/<name>/fixtures/desk.json`. Give the desk its own
   ID and write synthetic items, people and choices. Keep IDs unique within
   each list and make every reference point to an entry in the fixture.
2. Set `STANDIN_FIXTURE` to the new file and restart the stand-in. For each
   demo role, map your Slack actor to a person ID from that fixture.
3. Run `pnpm run check`. Follow the [live run](../docs/run-live.md) to exercise
   the desk in Slack.

The [risqpost](risqpost/README.md) and [invoices](invoices/README.md) fixtures
use the same stand-in. A stand-in restart resets decisions to the fixture.
