---
name: daily-streak
description: Check in once a day and build a streak. It is free.
---

# Daily Streak

A sample app. The wallet checks in once per day (UTC). Days in a row build a streak. It costs nothing.

## Functions the agent can call

### check_in

Checks the wallet in for today.

| Argument | Type    | Meaning                              |
|----------|---------|--------------------------------------|
| `player` | Address | The wallet address that checks in.   |

Returns the streak in days after this check-in.

A second check-in on the same day is refused.

## Read-only functions

- `streak_of(player)`: `{ current, best, last_day }`. `current` is `0` when a day was missed.

## Notes

- Use `streak_of` to answer "what is my streak".
