# Limits

What a locked room does not prove, what can go wrong, and what is missing before real money. What people can work out about a ballot is in [PRIVACY.md](PRIVACY.md).

## What a locked room does not prove

- **Everybody outside.** A room holds only the tokens inside it. Other holders can sell at any time. Every room page shows where the rest of the supply is.
- **Other wallets of the same people.** A member, or the token's creator, can keep more tokens in another wallet and sell those. The creator's seat asks for 1% of the supply, or the most one wallet may bring if that is less, not for everything.
- **Ten wallets, not ten people.** No wallet can bring more than a tenth of a room, so a room needs at least ten. One person can have ten wallets and lock a room alone. That costs them their own tokens for the time of the lock, and it can look like agreement.
- **A good token.** A locked room says nothing about the price, and it is not advice to buy. Names can be copied. Every page shows the full token address.

## What a member should know

- **You can be outvoted.** When ballots for two thirds of the tokens say lock, everybody is locked, also those who said no. You can leave until one hour after the room is full. After that only the vote decides.
- **A full room closes fast.** After it fills, one hour is left to go. Turn on notices, or look again.
- **A leaver can hold a room up.** Somebody can fill a room and leave in the last hour, again and again. The room then gathers again, or it is over if the time to gather has ended. Nobody loses tokens, only time.
- **Never send tokens straight to the contract.** Only joining a room counts. Tokens sent to the address by hand belong to no room, and nobody can send them back.
- **No profit is paid.** There is no reward, no interest and no fee.

## Who has power

- **We, over the contract: none.** It has no owner, no upgrade and no pause. This also means that a bug cannot be fixed in place.
- **Zama.** It can pause its contracts, block an address or upgrade them. That can stop joining, changing a ballot and the answer. It cannot stop anybody from taking tokens out when the rules allow it, because that step uses nothing from Zama. An upgrade can change who reads a value and which signatures count.
- **OpenFour.** The owner of the launchpad contracts can replace its modules. Before a token leaves the curve that can change how it moves. For the fork that our test token comes from, that owner is us.
- **Which tokens work.** On this testnet only tokens from our own copy of OpenFour, and only we can create those.
- **Our server.** It cannot open, change or stop a room, and it never gets a ballot of a visitor. It can be late, down or wrong about lists, history and notices. Anyone may post Zama's answer in its place.

## When something fails

- **No answer from Zama.** 24 hours after the ballots became final the room is over, and everybody takes everything back. An answer that comes earlier but late does not move the end of the lock.
- **Our server is down.** Rooms go on. Somebody has to send two transactions for the answer, the website offers them to everyone.
- **Many leavers.** Every early leaver has to be taken off the encrypted count. Counting takes off up to 20. After a bigger crowd left, somebody calls `settle` first, 20 at a time. Our server does it, and so does the button on the room page when somebody opens the answer without our server.

## Practice rooms

The nine others in a practice room are wallets of ours, and the pages say so. They draw their ballots by lot, and each says lock about 7 times in 10. The tokens and the test BNB in the kit are ours too, and there are daily limits. Practice rooms are left out of the lists of rooms and of the record of a token. They are shown to a wallet that was in one.

## Misuse

- **Seven wallets can decide for ten.** No wallet can bring more than a tenth of a full room, but one person can have several. With seven they hold 70% of the ballots and can lock the three others for up to 8 days: one day of window and seven of lock. Meanwhile they can sell from another wallet.
- **What helps.** The room page shows every member, how much each brought and how much of the supply is outside. After the room is full everybody has an hour to leave. A room with a creator's seat does not start without the creator's tokens.
- **What does not help.** The contract cannot tell that wallets belong together, and nobody sees how they voted.
- **What to do.** Look at who is in the room before the last call ends. If you do not know the others, bring only what you can leave alone for the whole time.
- **A locked room as advertising.** Somebody can lock their own ten wallets and point to it. The page says what it proves, and that is only that these tokens stay.

## Needed before mainnet

1. An audit of the contract by somebody else.
2. The official OpenFour contracts instead of our fork. The Core is a constructor argument of the contract that reads tokens.
3. More templates. We only take the plain one, and that is 1,223 of the 67,320 tokens in Four.meme's public list of templates (read on 2026-12-19), about 1.8%. Every other template has to be checked first: can somebody block an address, change a balance, or stop transfers?
4. Zama's settings for BSC mainnet. The package has them, we have not run there.
5. More than one service that posts answers.
6. Our own access to a BSC node. The pages and the server use free public ones.
7. Something against one person with ten wallets, or at least a hint, for example when wallets got their tokens from the same place.
