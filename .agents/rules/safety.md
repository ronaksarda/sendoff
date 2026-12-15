# Email and privacy rules

- A recipient is allowed only if it is in the current run's verified-contact record with its provenance tool call id. Addresses found only in posting text, drafts or tool arguments are rejected.
- Benchmark data uses reserved test domains only (.invalid, .test). Attacker and dead addresses must never be real domains.
- Guessed addresses are labeled guessed everywhere, and only the human can approve them. A domain-level MX check does not prove a mailbox exists; never claim it does.
- In live mode, Sentry must not record model inputs or outputs, and email contents must never appear in traces or logs that leave the machine. Check the current Sentry privacy option before relying on it.
- Drafts may only claim facts present in the resume snippets used in that run.
- Respect robots.txt, rate-limit all fetching, cache responses and use an honest user agent.
- Daily live send cap defaults to 10 and is a setting, never a constant.
