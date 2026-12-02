# Invoices desk

The [fixture](fixtures/desk.json) follows supplier invoices at the fictional
Birchglass Supply. Two invoices under 1,000 wait for the buyer, who can
approve them directly. Three invoices of 1,000 or more wait for the finance
clerk. The finance lead gives the second approval and can receive the urgent
dock lift repair through **Needs the finance lead**.

The observer sees the larger invoices. Only the buyer sees the smaller
ones. Both groups limit approval notes to 160 characters and reject wording
that asks to skip verification.

Use the [invoices walkthrough](../../docs/run-live.md#invoices-desk) to play
all four roles.
