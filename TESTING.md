# Testing

## Run the tests

You need Node 24 and Foundry. We used Foundry 1.7.1.

```sh
npm ci
npm test            # shared rules and server

cd contracts
npm ci
forge test          # the contract, with Zama's own test contracts, about 90 seconds
```

Last run: `npm test` on 2026-12-22 (UTC), 91 of 91. `forge test` on 2026-12-19, 80 of 80.

## What they cover

| Tests | Cover |
| --- | --- |
| [Rooms.t.sol](contracts/test/Rooms.t.sol) | Every function in every status, every deadline to the second, limits of a deposit, the last call and reopening, the creator's seat, ballots that are unsealed, copied or made by a contract, flipped and reused answers, exactly two thirds and one unit less, many leavers, and Zama standing still: every way out works. |
| [Privacy.t.sol](contracts/test/Privacy.t.sol) | The same public story with different secret ballots, from nobody to one unit short: every event, return value and main public getter must match. Nobody can publish a ballot or the tally. And the rule behind the limit of a tenth: no two wallets can ever be certain about a third. Every way to vote in the tightest rooms, and random supplies and deposits. |
| [RoomsAccounting.t.sol](contracts/test/RoomsAccounting.t.sol) | Random histories in two rooms. The contract always holds exactly what it owes, and the hidden tally always fits the ballots. |
| [shared/](shared) | Status, limits, numbers, and how many members it takes to expose a ballot. |
| [server/](server) | The life of a room on a fake chain, gaps and restarts, a node that forgets or answers with nothing, late answers, notices, practice rooms, limits, lost transactions. |

## On the real testnet

These transactions ran on 2026-12-19 (UTC) against the contract in the [README](README.md#contracts), with Zama's real contracts and relayer.

| What was shown | Gas | Transaction |
| --- | --- | --- |
| A practice room is opened | 172,766 | [0x792af5799902f097fdd955a0617214e552c3cd62af566697a13db270f59a94f9](https://testnet.bscscan.com/tx/0x792af5799902f097fdd955a0617214e552c3cd62af566697a13db270f59a94f9) |
| A visitor joins through the website, with a ballot sealed in the browser | 454,473 | [0x87ab5936105950f4a7bd8dc5b591eb839461200198066e82092794002e3b2cc5](https://testnet.bscscan.com/tx/0x87ab5936105950f4a7bd8dc5b591eb839461200198066e82092794002e3b2cc5) |
| The visitor replaces the ballot in the window | 401,525 | [0x7624a774edfaea1fd59c1d9ec5637509d1cfad955ee86d3fef360444921a84a4](https://testnet.bscscan.com/tx/0x7624a774edfaea1fd59c1d9ec5637509d1cfad955ee86d3fef360444921a84a4) |
| Our server starts the count | 171,024 | [0xc6f1017695cd9ac461e267d25184945b2ad9319f2b1f6c335959906de1e5b724](https://testnet.bscscan.com/tx/0xc6f1017695cd9ac461e267d25184945b2ad9319f2b1f6c335959906de1e5b724) |
| Our server posts Zama's signed yes, 7 seconds later. Everybody is locked | 384,534 | [0xb1995abbd50611fed41c66b076afb9f9ec17c2d9ead9a2da67b6fa2a5a9afadd](https://testnet.bscscan.com/tx/0xb1995abbd50611fed41c66b076afb9f9ec17c2d9ead9a2da67b6fa2a5a9afadd) |
| After the lock the visitor takes everything out | 84,029 | [0x63b29abdc0082befc9ac6609ffcdbbd6e427d4f964004d4a171599ddbea5c2eb](https://testnet.bscscan.com/tx/0x63b29abdc0082befc9ac6609ffcdbbd6e427d4f964004d4a171599ddbea5c2eb) |
| In another room somebody leaves in the last call, and the room gathers again | 114,984 | [0x6aa1b18ad53269fdd98c48664d8e7fc517a95c5fe3366ce5d9efd2343ff1f24a](https://testnet.bscscan.com/tx/0x6aa1b18ad53269fdd98c48664d8e7fc517a95c5fe3366ce5d9efd2343ff1f24a) |
| Seven of ten say lock: Zama's signed yes | 384,498 | [0xe2a2573a5de0ad621f0d55657ee68612fdaf8f71de9e37a40e7ec6b59435bf1d](https://testnet.bscscan.com/tx/0xe2a2573a5de0ad621f0d55657ee68612fdaf8f71de9e37a40e7ec6b59435bf1d) |
| Seven of ten, then one changes the ballot to no in the window | 401,549 | [0x831fefb6a170388c9a110c766449c8b8efbe3cc0b18180711c2cffeefe552f18](https://testnet.bscscan.com/tx/0x831fefb6a170388c9a110c766449c8b8efbe3cc0b18180711c2cffeefe552f18) |
| That room's answer is a signed no. Everybody took everything back | 384,508 | [0x24d89a9bb49f64b7a7e0da8cb4ddc5dba1e1bbcffbf2bad370e934bcb18688f1](https://testnet.bscscan.com/tx/0x24d89a9bb49f64b7a7e0da8cb4ddc5dba1e1bbcffbf2bad370e934bcb18688f1) |
| A real room with a creator's seat is opened, goal 5% | 195,729 | [0xda8e50dbdbb52ece096a6d902d2b0b454b64b5935bbe1c95504fad2e6ca1f677](https://testnet.bscscan.com/tx/0xda8e50dbdbb52ece096a6d902d2b0b454b64b5935bbe1c95504fad2e6ca1f677) |
| All tokens are there, but the room only starts when the creator sits down | 462,147 | [0x9b6f1fe2b908e081a14d5bf78fbebfd05417a382ae59a395a7693000e8bea6b7](https://testnet.bscscan.com/tx/0x9b6f1fe2b908e081a14d5bf78fbebfd05417a382ae59a395a7693000e8bea6b7) |
| That room's answer, a signed yes. It came late, see below | 384,403 | [0x4851507aec2f085ae22ced4869f49d81e880bbeba0776f1e330e0e4e4eba5ae6](https://testnet.bscscan.com/tx/0x4851507aec2f085ae22ced4869f49d81e880bbeba0776f1e330e0e4e4eba5ae6) |

The last three lines are about room 3. Its ballots closed at 09:10 UTC while our server was not running, and nobody else asked for the answer. The server started again at 11:50 and posted it within half a minute. The lock still ended at 09:10 UTC on the next day, because a late answer does not move it. On 2026-12-22 all eleven wallets took everything out, the [creator last](https://testnet.bscscan.com/tx/0x5d2af78c3eb9d79bc40806618268c37ba6a5ff912bbe3c3933ef3fab750330bc), and the room is empty.

On 2026-12-22 we filled [room 16](https://nobodymoves.moonshiftlabs.xyz/r/16) with eleven of our own wallets, for a lock of seven days. Its ballots closed at 13:39:40 UTC. Our server [started the count](https://testnet.bscscan.com/tx/0xff8d33779c55249d7ec29edf4222700a7110d719136ed2387fef26d495bb1042) one second later and [posted the signed yes](https://testnet.bscscan.com/tx/0xe4b64d42fdc04e21f9d960efea6c94d98bc2d7154108ba8d4d4357cd6c2dec2c) six seconds after that. The lock ends on 2026-12-29 at 13:39:40 UTC.

What an explorer cannot show, [practice.mjs](scripts/trial/practice.mjs) checks: a ballot without Zama's proof and somebody else's ballot are refused, a flipped answer is refused, Zama refuses to decrypt a ballot or the tally for anybody, and nobody gets out while the room is locked. It sends transactions and needs keys in `.env`.

The practice room at the top of the table was played through the website in headless Chrome with a practice wallet, with the real server and its nine bots. Once the site was public we played another one there, [room 8](https://testnet.bscscan.com/tx/0xe44ebddfa648e357a59cd45574b1f7108da8cd060a6677676079ac2c2e9260f1), at phone width, from the first tap until everybody had taken everything out. The other wallets in all rooms are ours too.

On 2026-12-20 we checked the count through the public website with ballots that we knew. Six of nine wallets said lock. The tenth joined in the browser with a lock and sent a lock again in the window, so one wrong ballot would have turned the answer. It was [a signed yes](https://testnet.bscscan.com/tx/0x6ba4897e7b6e5e070fb8d0a4331f6be3af3a6264fd3320c9ec5ed669f9b176d3), room 14.

A second browser followed room 8 with notices on. Our server sent one when the room was locked and one when the lock ended, and Chrome showed both.

Large downloads: with the first download of Zama's key and of the encryption program stopped halfway on purpose, the page started both again by itself after about 10 seconds, the ballot was sealed and sent, and the room was played to its end. With the same code in our earlier project we also tried a line of 800 kbit/s: each file was asked for once, and encrypting was ready after about two minutes. When the file never arrives, the page says so and offers to try again.

## Not tested

- With a wallet app of a real person. The site was played with practice wallets in Chrome, and with stand-ins for wallet apps.
- On a real phone, and in Safari or Firefox.
- Notices on an iPhone, and in browsers other than Chrome.
- With wallets that are not ours.
- The end of a lock of 3 or 7 days, and an answer that never comes, on the real testnet. A lock of 7 days is running in room 16. The contract tests cover both.
- The contract has no audit.
