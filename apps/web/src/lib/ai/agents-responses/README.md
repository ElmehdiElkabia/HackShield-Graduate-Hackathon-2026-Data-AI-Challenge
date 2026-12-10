Real job responses from the agents service (`apps/agents`, commit `fc73d3a`), captured on 2026-12-10 by
posting synthetic kit dossiers to `POST /claims` and reading `GET /claims/jobs/{id}`. Used by
`agents.test.ts` to check the web validators and evidence views against the actual wire format.

- `clm-syn-003.json`: official case CLM-SYN-003 (fraud review, signals with evidence details).
- `covered-human-review.json`: CLM-SYN-001's files with a 6000 EUR estimate: covered, routed to a person above the payout limit.
- `vision-unavailable.json`: a synthetic test image with no vision model running.
