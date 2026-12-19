# Nobody Moves

Holders of a token often wait for each other. Each would hold if the others did, but nobody wants to be the only one, and nobody likes to admit being afraid.

In Nobody Moves they walk into a room. Each brings tokens, in public, and a sealed ballot: lock, or no.
If ballots for two thirds of the tokens say lock, **everybody** in the room is locked until the same moment. If not, everybody takes everything back.
Only that one yes or no is ever opened. Nobody learns who wanted what, or how close it was.

The ballots are encrypted with [Zama's FHEVM](https://docs.zama.org). The tokens are launched with [OpenFour](https://github.com/four-meme-community/openfour-docs), the open launchpad contracts of Four.meme.

**Try it: [nobodymoves.moonshiftlabs.xyz](https://nobodymoves.moonshiftlabs.xyz)**, or go straight to [a practice room](https://nobodymoves.moonshiftlabs.xyz/practice). It takes about ten minutes and needs no wallet.

This is a testnet project on BNB Smart Chain Testnet (chain 97). The tokens have no value and the contract has not been audited.

More: [PRIVACY.md](PRIVACY.md), [LIMITS.md](LIMITS.md), [TESTING.md](TESTING.md)

## How it works

```mermaid
sequenceDiagram
    participant H as Holder's browser
    participant R as Rooms
    participant Z as Zama
    participant E as Everyone
    H->>R: tokens, in public, with a sealed ballot
    Note over R: full at 1.5 times the goal, at most a tenth from one wallet
    R->>E: last call: one hour in which everybody can still leave
    Note over R: the door shuts, ballots can still be replaced
    R->>R: adds up the ballots, still encrypted: two thirds?
    Z->>E: opens only the yes or no, signed
    E->>R: anyone posts the signed answer (our server does it)
    R->>E: yes: everybody is locked. No: everybody takes everything back
```

| Status | Join | Change the ballot | Take tokens out |
| --- | --- | --- | --- |
| Gathering, 1 to 7 days | Yes | Yes | Yes |
| Last call, 1 hour | No | Yes | Yes. Below full, the room gathers again, or it is over if the time to gather has ended |
| Window, 1 to 24 hours | No | Yes | No |
| Counting, usually less than a minute | No | No | No |
| Locked, 1 to 7 days from the end of the window | No | No | No |
| Over: the lock ended, the answer was no, the room did not fill, or no answer came in 24 hours | No | No | Yes, without a deadline |

- **The goal** is 5, 10, 20 or 30% of the supply. Two thirds of a full room are never less than that.
- **At most a tenth of a full room from one wallet.** So one answer never lets one or two members be certain how somebody else voted.
- **A seat for the creator.** Whoever opens a room can ask that it only starts once the creator of the token is in it, with 1% of the supply, or with the most one wallet may bring if that is less. The creator's ballot is as secret as all others.
- `Rooms` has no owner, no upgrade, no pause, no fee and no reward. Taking tokens out uses nothing from Zama, so it works when Zama does not.

## Try it

A [practice room](https://nobodymoves.moonshiftlabs.xyz/practice) is a real room with short times: 30 seconds last call, 90 seconds window, 5 minutes lock. Nine of our bots come in and you are the tenth. The site gives you a practice wallet, test tokens and the gas, so you need nothing.

The bots draw their ballots by lot. Each says lock about 7 times in 10 ([sealer.js](server/sealer.js)), so that a visitor often sees a room being locked. Nine of the ten wallets are ours, so vote there as if we could read your ballot. Some rooms on the site are test runs of ours without a visitor, and the pages say so.

## What is private

| Public | Hidden |
| --- | --- |
| Who is in the room, with how much, since when | What a ballot says |
| That somebody sent a new ballot | Whether it says something else |
| The one answer | How many said lock or no, and how close it was |

Members who compare their own ballots can narrow things down, and every full room shows how many it would take. [PRIVACY.md](PRIVACY.md) has the details and who you still have to trust.

## Where Zama is used

With ordinary votes, the first no is seen by everybody and starts the run that the room should prevent. A ballot that is revealed later needs everybody to come back and reveal it. Here the contract adds up ballots that stay encrypted, and nobody has to come back.

| Where | What |
| --- | --- |
| [Rooms.sol](contracts/src/Rooms.sol), `join` and `changeBallot` | `FHE.fromExternal` accepts the sealed ballot of this wallet for this contract only. `FHE.select` turns it into the wallet's tokens or 0, `FHE.sub` and `FHE.add` replace the old value in the tally. |
| `takeOut` and `settle` | Leaving is plain. The leaver's encrypted value is taken off the tally later, by somebody else's transaction. |
| `close` | `FHE.ge` compares the hidden tally with two thirds. `FHE.makePubliclyDecryptable` opens that one boolean, the only value this contract ever makes public. |
| `postAnswer` | `FHE.checkSignatures` accepts only Zama's signed answer for this room. |
| [zama.js](web/src/zama.js) | Seals the ballot in the browser with `@zama-fhe/sdk`. |
| [runner.js](server/runner.js) | Closes rooms, fetches the signed answer and posts it. |
| [secrecy.js](shared/secrecy.js) | Computes for every full room how many members would have to work together. |

## Where Four.meme OpenFour is used

- **Which tokens count.** [OpenFourMarket.sol](contracts/src/OpenFourMarket.sol) asks the OpenFour Core about a token. Only the plain template on the Bonding V1 preset passes. Tax tokens are refused, because a tax would eat a part of every deposit. The supply, which sets the goal, and the creator, who may have a seat, come from OpenFour too.
- **Where the supply is.** Every room and token page shows how much is in rooms, how much is not sold yet in OpenFour's vault, and how much the creator and everybody else hold outside.
- **Only tokens from our own fork work here.** `OpenFourMarket` asks one fixed Core, and on this testnet that is our copy. Tokens from the contracts of Four.meme are refused until it points at their Core. We use $HUDL here. $PLUM, the test token of our earlier project, comes from the same copy and works too: [0x0124B3eA4e325beaF0470B5592864a432964785D](https://testnet.bscscan.com/address/0x0124B3eA4e325beaF0470B5592864a432964785D).
- **Why a fork.** Creating a token on the official OpenFour testnet contracts needs a signature from their signer. So we deployed a second set on BSC testnet with the fork kit in [openfour-docs](https://github.com/four-meme-community/openfour-docs), which points at the official implementations that are already on this chain. $HUDL was created on it and is not listed on four.meme. Source commit and addresses: [openfour-97.json](deployments/openfour-97.json).

## What is new here, and what is not

A promise that counts only if enough others make it too is an old idea, called an assurance contract. Crowdfunding works like that. Adding up encrypted values and opening only one yes or no has been done by others with Zama as well. We put these together for holders of one token: a secret ballot that counts as much as the deposit, and the same result for everybody in the room.

`OpenFourMarket`, the OpenFour fork and parts of the server and the website's code come from our earlier project [Still Holding](https://github.com/chotimontheway/still-holding). The room contract, the rules, the bots and the design are new.

## Contracts

| Contract | Address on BSC testnet |
| --- | --- |
| Rooms | [0x7B73426b28646E04d3Fda3236f82c6918212d3BD](https://testnet.bscscan.com/address/0x7B73426b28646E04d3Fda3236f82c6918212d3BD) |
| OpenFourMarket | [0xd0FC6d053fD4b0680dCcf7520598B320c9224EF9](https://testnet.bscscan.com/address/0xd0FC6d053fD4b0680dCcf7520598B320c9224EF9) |
| $HUDL, our test token | [0x6918359413133e9bA57606F6805cB9265Ee64a2D](https://testnet.bscscan.com/address/0x6918359413133e9bA57606F6805cB9265Ee64a2D) |
| OpenFour Core, our fork | [0x9a2E5b328387Ab883b51c93503bDa59a8d611517](https://testnet.bscscan.com/address/0x9a2E5b328387Ab883b51c93503bDa59a8d611517) |

The source of `Rooms` and `OpenFourMarket` is verified on Sourcify as an exact match: [Rooms](https://repo.sourcify.dev/97/0x7B73426b28646E04d3Fda3236f82c6918212d3BD), [OpenFourMarket](https://repo.sourcify.dev/97/0xd0FC6d053fD4b0680dCcf7520598B320c9224EF9).

The code reads the addresses from [deployments/97.json](deployments/97.json), which also lists the wallets that are ours.

## Run it

You need Node 24. For the contracts also Foundry, we used 1.7.1.

```sh
npm ci
npm run server      # the API on http://127.0.0.1:8860
npm run dev         # the site on http://127.0.0.1:5191
```

No key is needed to look around. Without keys the server only reads the chain: it posts no answers and opens no practice rooms. [.env.example](.env.example) lists every setting, [docs/API.md](docs/API.md) describes the API.

```sh
npm test            # rules and server
cd contracts
npm ci
forge test          # the contract
```

| Command | What it does |
| --- | --- |
| `node scripts/01-deploy.mjs` | Fills up the tokens and the gas of our small wallets. With `--fresh` it first deploys a new `Rooms`. |
| `node scripts/trial/practice.mjs 7` | Ten wallets play a practice room on the testnet, seven say lock. With `6` it is one short, with `7 recast` one of them changes its ballot in the window. |
| `node scripts/trial/seat.mjs` | Ten wallets and the creator fill a real room with a creator's seat. |
| `node scripts/trial/out.mjs 3` | Takes our wallets' tokens out of room 3. |
| `node scripts/refresh-fhe-key.mjs` | Copies Zama's public key to our site, after checking it against Zama's contract. Only needed when Zama changes the key. |

The scripts and the server use the same wallets. Start the server with `RUNNER=off PRACTICE=off` while a trial runs.

## Structure

| Folder | What is in it |
| --- | --- |
| [contracts/](contracts) | `Rooms`, the reader of OpenFour tokens, and the tests. |
| [server/](server) | Reads the chain, posts Zama's answers, sends notices, runs the practice rooms. |
| [shared/](shared) | The rules for status, limits and secrecy that the pages, the server and the scripts use together. |
| [web/](web) | The pages, plain JavaScript built with Vite. |
| [scripts/](scripts) | Deployment, the local site, and trial runs on the testnet. |
| [deployments/](deployments) | The addresses. |

## Built with

- [Zama](https://docs.zama.org): `@zama-fhe/sdk`, `@fhevm/solidity` and `@fhevm/forge`, BSD-3-Clause-Clear
- [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts), MIT
- `viem`, `vite`, `encrypted-types` and `@noble/hashes`, MIT. `web-push`, MPL-2.0. `forge-std`, Apache-2.0 or MIT
- [OpenFour](https://github.com/four-meme-community/openfour-docs) by Four.meme: [IOpenFour.sol](contracts/src/interfaces/IOpenFour.sol) is written from its published function signatures
- The licence texts of everything inside the built pages: [licences.txt](web/public/licences.txt)
- The typeface Overpass, [SIL Open Font License](web/public/fonts/OFL.txt)

Our own code is under the [MIT License](LICENSE).
