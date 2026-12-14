---
"@narumitw/pi-sync": minor
---

Defer startup transfers that need local writes while another Pi uses the agent directory. Allow one fresh attempt at an eligible idle event within 30 seconds of deferral. Refuse blocked manual two-way sync before publishing, without queuing approval.
