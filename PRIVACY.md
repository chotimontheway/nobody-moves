# Privacy

Nobody Moves hides two things: how a wallet voted, and how close the vote was. Wallets, tokens, deposits and times are public on purpose, because a room is only worth something when everybody can see who came with how much.

## Step by step

| Step | Everyone sees | Hidden | What can be worked out |
| --- | --- | --- | --- |
| Join | Wallet, amount, time, that a ballot came along | The ballot | Nothing. Every join carries a ballot, also a no. |
| Bring more | The amount added, and that the ballot was replaced | The ballot | Nothing |
| Change the ballot | Wallet, time | The ballot, and whether it says something else now | That somebody thought about it again, or wants it to look like that |
| Leave in time | Wallet, amount, time | The ballot. It stays sealed | Nothing for sure. Somebody who leaves probably did not want the lock. |
| Counting | One yes or no for the whole room | Every ballot, and how many said lock or no | See below |
| Take out at the end | Wallet, amount | The ballot. It stays sealed | Nothing |

Nobody can read a ballot or the count through the contract: not the voter, not the opener of the room, not the creator of the token, not us. The contract never gives anybody the permission. It makes one value per room public, the answer.

## What the answer tells

A yes means that ballots for at least two thirds of the tokens said lock. A no means that they did not. It does not say how far from two thirds the room was.

Somebody who knows some ballots can combine them with the answer. Take three wallets that voted no and together hold just under a third of the room. If the answer is yes, they know that a fourth of the same size voted lock, because four would have been too many. After a no it takes more: wallets with almost two thirds of the tokens, at least six others, and all of them voted lock. So:

- **One or two wallets can never be certain about a third.** No wallet can bring more than a tenth of a full room, which is the reason for that rule. Our tests check it for every goal, and for many random supplies and deposits.
- **Three can be, in the worst case.** It needs wallets that are close to the limit and voted against the result. A room page shows the number for each member, computed by [secrecy.js](shared/secrecy.js): at least this many others would have to put their ballots together.
- **Certain is not the only thing.** Two wallets that know their own ballots can still say that something has become more or less likely. No vote with a public result can avoid that.
- **Several wallets of one person count as several.** A person with three wallets in a room knows three ballots, and could be certain alone.
- **Several rooms add up.** When the same wallets vote in many rooms, the answers together say more than one.
- **When everybody talks, nothing is hidden.** If all the others tell their ballots, yours may follow from them.

## A ballot is sealed, but it is no secret from yourself

The website forgets your choice as soon as it is sealed, and nobody gets a receipt. But a person who changes the program on their own device could keep what is needed to prove a ballot later. Ballots can be replaced until the count starts, but that is public: a buyer can check at the end whether the proven ballot was the last one. So this protects somebody who wants to keep a ballot secret. It does not protect somebody who sells the vote or is forced.

## Practice rooms are not private from us

The nine other wallets in a practice room are ours. Their ballots are drawn by lot inside the server and not written down, but whoever runs nine of ten wallets could keep them. With equal deposits the tenth ballot follows from the answer when exactly six of the nine said lock. Our bots say lock about 7 times in 10, so that is about one room in four. Vote there as if we could read it. In test runs of ours we set the ballots of all ten wallets ourselves.

## Who you trust

- **Zama's key holders.** The key is split between several parties. Enough of them together could read every ballot, also old ones, and could sign a false answer.
- **Zama's upgrade power.** Zama can upgrade the contracts that decide who may read a value and which signatures count.
- **The website.** The ballot is sealed in code that we serve. A changed page could read your choice. The code is here to compare, and the headers in [vercel.json](vercel.json) limit which hosts a page may contact.

## Where data goes

| To | What |
| --- | --- |
| Your browser | It saves the rooms you follow and which wallet app you used last. For a practice wallet it also saves that wallet's key, in this browser and without a password. The page says so. Your choice on a ballot is never saved. |
| The host of the pages | Which pages you open. |
| Zama's relayer | The sealed ballot, with your wallet address and the address of the contract. |
| The public RPC nodes | What the page reads from BNB testnet, and from Ethereum Sepolia, where it checks the key of Zama. Both are run by PublicNode. Your wallet sends transactions through its own node. |
| Our server | The rooms, wallets and tokens that you look at or search for, the wallet that asks for a practice kit, and the push address of your browser when you turn on notices, together with the rooms you follow. It is never sent a ballot, also not a sealed one, and its [database](server/store.js) has no field for one. |
| The push service of your browser | Only with notices on: that our server sent you one, and when. What it says is encrypted for your browser, and the mark by which a new one replaces the last one does not name the room. |

All of them also see your IP address, as every host does. To keep the daily limits of the practice rooms and of new notices, our server saves a scrambled form of the network you come from.

Privacy is tested: the same public story is played with different secret ballots, and every event, return value and main public getter must match. See [TESTING.md](TESTING.md).
