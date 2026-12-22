# API of the server

Base address: `http://127.0.0.1:8860` while developing. JSON only. A refusal is `{ "error": "a plain sentence" }` with a fitting HTTP code. Amounts are strings of units (a millionth of a token). Times are unix seconds. Addresses are checksummed. Every answer carries `contract`, the address of the room contract (not called `rooms`, because that is the name of the lists), because room numbers mean nothing without it, and lists and rooms carry `now`, the time of the chain that the answer belongs to.

Requests that change something need `content-type: application/json` (415) and, from a browser, one of our own pages (403). One visitor may ask 300 times a minute and send 30 (429). Daily limits count an IPv4 address or an IPv6 /48 network.

The server never sees the ballot of a visitor. It reads public events, posts the one public answer, sends notices and plays the bots of practice rooms. Of the practice rooms it answers only those that it opened itself. Whoever opens one without it posts the answer too.

## Shapes

`Token`: `{ address, name, symbol, creator, supplyUnits, createdAt }`. Names come from strangers. `createdAt` is null while no node can tell it.

`Room`: `{ id, token: Token, opener, openedAt, gatherEnd, leaveUntil, window, lock, goalBps, practice, answer, goal, full, cap, least, seat, total, members, status, creatorUnits, fullTotal, fullMembers, answeredAt, onlyOurs }`
The limits (`goal` to `seat`) are those of the contract. `leaveUntil` is 0 while the room is not full; `shared/status.js` gives every other time from it. `answer` is 0 none, 1 lock, 2 no. `status` is a name from `shared/status.js` at `now`; a page recomputes it with `statusAt`. `total` and `members` are what is inside now. `fullTotal` and `fullMembers` are what was inside when the last call ended (null before that), so a room that ended still shows what it was. `answeredAt` is null without an answer. `onlyOurs` is true when every wallet that was ever in the room is one of ours in [97.json](../deployments/97.json). `creatorUnits` is what the token's creator has inside. `opener` and `openedAt` can be null for a moment, right after the room was opened.

`Member`: `{ wallet, units, joinedAt, lastBallotAt, ballots, left }`. `ballots` counts how many sealed ballots this wallet sent, `left` is null or the time it took everything out. Its units stay as they were before it left. A wallet that left and came back is one member: `joinedAt` is the first time, `left` is null again, and the events tell the rest.

`Event`: `{ kind, at, tx, wallet, units, data }`. Kinds: `opened`, `joined` (units added, `data.holds` is what the wallet has now), `ballot`, `full` (`data.leaveUntil`), `reopened`, `counting`, `answered` (`data.locked`), `left` (early), `takenOut`. `data.total` is what the room holds after `joined`, `full`, `reopened`, `left` and `takenOut`. Otherwise `units`, `wallet` and `data` are null.

`Split`: where the supply is right now: `{ inRoom, otherRooms, unsold, creator, others }`, units as strings that add up to the supply. `unsold` is still in OpenFour's vault for the launch, `creator` is in the wallet of the creator, `others` is everybody else.

## Addresses

| | |
|---|---|
| `GET /v1/health` | `{ ok, block, blockTime, lagSeconds, relayerOk, problems: [sentence] }` |
| `GET /v1/rooms?filter=open\|locked\|over\|all&token=0x&practice=1&cursor=` | `{ now, rooms: [Room], next }`, 24 at a time. `open` is gathering, last call, deciding or counting, fullest first. Others newest first. With `practice=1` the list holds practice rooms and nothing else, without it none. `next` goes into `cursor`, null at the end. |
| `GET /v1/rooms/:id` | `{ now, room, members: [Member], events: [Event], split: Split or null }`, members in the order they came, the newest 500 events, oldest first. `split` is null when the chain does not answer, or when this visitor caused too many reads from it |
| `GET /v1/wallets/:address` | `{ now, rooms: [{ room: Room, units, left }] }` rooms this wallet is or was in, newest first, practice rooms included, at most 100 |
| `GET /v1/tokens?q=` | `{ now, tokens: [Token] }` up to 8, by name, symbol or address. An address we do not know yet is looked up on the chain; nothing is returned when it is not a plain token from our copy of OpenFour. Without `q`: tokens with rooms, most rooms first. |
| `GET /v1/tokens/:address` | `{ now, token, split, rooms: [Room], record: { opened, filled, locked, notEnough, kept } }` without practice rooms, the newest first, at most 50. When there are more, rooms that somebody joined come before empty ones. Nobody asks from inside one room here, so `split.inRoom` is 0 and `split.otherRooms` is everything in rooms. `filled` counts rooms whose last call ended full, `kept` those that were locked to the end. |
| `GET /v1/practice` | `{ now, roomId or null, kitsLeft, roomsLeft, kit: { units, gasWei } }` the practice room that still waits for a player. `kitsLeft` and `roomsLeft` are 0 when our test wallets run dry. Kits use at most half of the spare test BNB in one day. |
| `POST /v1/practice/room` `{}` | `{ roomId }` gives the waiting practice room or opens one. Nine bots walk in within about a minute, and the tenth place is for the player. The answer comes when `GET /v1/rooms/:id` knows the room, which takes a few seconds for a new one. 429 when a daily limit is reached. |
| `POST /v1/practice/kit` `{ wallet }` | `{ tx, units, gasWei }` test tokens and a little test BNB for one wallet, with daily limits (429). 503 when we have no test tokens or test BNB to give. `gasWei` is 0 when the wallet has enough of its own. A wallet that got its kit in the last 24 hours, still has the tokens and is out of gas gets the gas alone: `units` is 0 then, and it counts as one more kit. Every other second kit in 24 hours is refused. Takes some seconds, up to 90 when the chain is slow. |
| `GET /v1/push/key` | `{ key }` |
| `POST /v1/push/subscribe` `{ subscription, roomId }` | 204. 429 after 100 new ones a day from one network, 503 when a room or the server has too many. |
| `DELETE /v1/push/subscribe` `{ subscription, roomId }` | 204 |

Notices of a followed room: it is full and can be left until a given time, it gathers again, ballots close in an hour (only if the window is longer than two hours), the answer, the lock has ended, and that everything can be taken out when it ended another way.
