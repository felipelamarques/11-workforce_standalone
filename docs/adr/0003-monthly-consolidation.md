# ADR 0003 — Monthly consolidation

Build a 36-column monthly store from the retained, normalized source stores. Use the
confirmed common competence, based on source dates rather than filenames. Only records
with an unambiguous selected month are included; unresolved records remain in their
original stores and are reported. Availability and allocation are aggregated by
normalized employee identifier within the selected month.

Use the leading numeric Profit Center code as the area key and project names mapped
by the project table for the seven internal-code slots. Do not apply a staff filter,
employee overrides, or suggestions. Missing area maps to `SemArea-DePara`. Conflicting
Conflicting targets for one Profit Center or project prevent consolidation and are
reported as a broken De-Para with the key, destinations and source rows. Identical
repeated mappings have no additive effect. An allocation project whose IC category
is not recognized contributes to the residual Other ICs amount.

No matching availability or internal-code record yields zero for an identified
employee. Matching records with only missing numeric values remain null. Capacity
is the sum of known availability, scheduled hours and scheduled IC hours. Other ICs
is scheduled IC hours from Overview minus the six specifically mapped categories.
Missing inputs keep Other ICs null, and a negative residual is preserved and reported.
Exact duplicate rows in Overview, Availability and Allocation are ignored after the
first occurrence. Distinct Overview rows remain, even for the same employee, and
supplemental rows are summed only when their dates fall inside that Overview row's
start/end interval. Overlapping intervals are kept and warned about because their
supplements may be counted in more than one output row. Rows missing an identifier
are retained but cannot receive matching values.

The implementation uses columnar storage, a deterministic checksum, and cooperative
cancellation with periodic event-loop yields. Source revisions and the confirmed
competence identify the output; changing them discards the prior result. No raw
files are reread or persisted. The operational build loads local category labels and
aliases separately from the generic code. The private configuration and operational
HTML are excluded from public distribution. Pivot, export and historical multi-month
reporting are separate steps.
