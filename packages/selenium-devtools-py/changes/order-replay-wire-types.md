---
patch
---

The generated wire types carry ordered replay's additions: an order event's `made` place, and the order a replayed rerun's recording may include (`ReplayOrder`, `OrderedCommand`). The adapter replays responses without their order.
