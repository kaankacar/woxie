---
name: ye-olde-guestbook
description: The guestbook from the Stellar docs tutorial. Leave a message onchain. It is free.
---

# Ye Olde Guestbook

The guestbook from the Stellar docs tutorial ("Build a guestbook dapp"). Anyone can write a message. Messages stay onchain. Writing a message costs nothing.

## Functions the agent can call

### write_message

Writes one message.

| Argument | Type    | Meaning                                  |
|----------|---------|------------------------------------------|
| `author` | Address | The wallet address that writes.          |
| `title`  | String  | A short title. It can't be empty.        |
| `text`   | String  | The message. It can't be empty.          |

Returns the id of the new message.

### edit_message

Changes a message that this wallet wrote. Give `""` for the part that stays the same.

| Argument     | Type   | Meaning                         |
|--------------|--------|---------------------------------|
| `message_id` | u32    | The id of the message.          |
| `title`      | String | The new title, or `""`.         |
| `text`       | String | The new message, or `""`.       |

## Read-only functions

- `read_latest()`: the newest message: `{ author, ledger, title, text }`.
- `read_message(message_id)`: one message. Ids start at 1. Message 1 is the owner's welcome note.

## Notes

- A message is public and stays onchain. Write exactly what the user asked for.
- If the user gives no title, make one from the first words of the message (at most 5 words).
- Do not call `claim_donations` or `upgrade`. They are for the guestbook's owner.
