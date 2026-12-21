---
"@narumitw/pi-fleet": patch
---

Keep pending launches tied to the group that started them. Leaving that group during launcher preparation prevents the child from starting. Overlapping session changes now wait for cleanup and keep the newest session active.
