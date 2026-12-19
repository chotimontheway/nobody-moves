// A small chain in memory for the tests: the rules of Rooms.sol, real encoded events, and wallets that send to it.
import {
  ContractFunctionExecutionError, ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, encodeEventTopics, getAbiItem, getAddress, zeroHash,
} from 'viem';
import { ABI, ADDR, START_BLOCK } from '../shared/chain.js';
import { PRACTICE, USUAL, limitsOf } from '../shared/rules.js';
import { LAST_CALL, PRACTICE_LAST_CALL, STATUS, statusAt } from '../shared/status.js';
import { openStore } from './store.js';

export const START = START_BLOCK;
export const T0 = 1_800_000_000; // the time of START
export const DAY = 86_400, HOUR = 3_600, M = 10n ** 6n;
export const SUPPLY = 1_000_000_000n * M;
export const who = (n) => getAddress(`0x${BigInt(n).toString(16).padStart(40, 'a')}`);
export const TOKEN = getAddress(ADDR.token), ROOMS = getAddress(ADDR.rooms), CREATOR = who(0xc1), VAULT = who(0xb1), CORE = who(0xb2), OPENER = who(0xc2);

const hash = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;

/** An error as viem gives it when a contract refuses. */
export const refused = (errorName, args) => new ContractFunctionExecutionError(
  new ContractFunctionRevertedError({ abi: ABI.rooms, data: encodeErrorResult({ abi: ABI.rooms, errorName, args }), functionName: 'roomCount' }),
  { abi: ABI.rooms, functionName: 'roomCount', args: [] },
);

export function fakeChain() {
  const logs = [], rooms = [], members = [], left = [], ballots = [];
  const chain = {
    block: START, logs, rooms, left,
    reads: 0, // getLogs requests
    silent: false, // answers every getLogs with nothing, as a public node may do
    down: false,
    balances: {}, // token wei
    gas: {}, // wei
    allowances: new Set(),

    time: (block = chain.block) => T0 + (block - START),
    /** Moves the chain by some seconds. One block is one second here. */
    wait(seconds) { chain.block += seconds; },
    status: (id) => statusAt(rooms[id - 1], chain.time()),

    /** Adds an event to the current block. */
    emit(eventName, args) {
      const { inputs } = getAbiItem({ abi: ABI.rooms, name: eventName }), hidden = inputs.filter((input) => !input.indexed);
      logs.push({
        address: ROOMS, topics: encodeEventTopics({ abi: ABI.rooms, eventName, args }), data: encodeAbiParameters(hidden, hidden.map(({ name }) => args[name])),
        blockNumber: BigInt(chain.block), blockTimestamp: BigInt(chain.time()), logIndex: logs.length, transactionHash: hash(chain.tx ?? logs.length + 1),
      });
    },

    // ---- the contract ----

    open(terms = USUAL, opener = OPENER) {
      const id = rooms.length + 1, practice = terms === PRACTICE;
      rooms.push({
        token: TOKEN, gatherEnd: chain.time() + terms.gather, leaveUntil: 0, creator: CREATOR, window: terms.window, lock: terms.lock, goalBps: terms.goalBps,
        practice, answer: 0, ...limitsOf(SUPPLY, terms), total: 0n, members: 0, tally: zeroHash, enough: zeroHash,
      });
      members.push(new Map());
      left.push(0);
      chain.emit('RoomOpened', { id: BigInt(id), token: TOKEN, opener, room: { ...rooms[id - 1] } });
      return id;
    },
    join(id, wallet, units = rooms[id - 1].cap) {
      const room = rooms[id - 1], had = members[id - 1].get(wallet) ?? 0n;
      need(id, 'Gathering');
      if (units < room.least || had + units > room.cap) throw refused('BadAmount');
      if (!had) room.members++;
      members[id - 1].set(wallet, had + units);
      room.total += units;
      chain.emit('Joined', { id: BigInt(id), wallet, added: units, units: had + units, total: room.total });
      if (isFull(id)) {
        room.leaveUntil = chain.time() + (room.practice ? PRACTICE_LAST_CALL : LAST_CALL);
        chain.emit('RoomFull', { id: BigInt(id), total: room.total, leaveUntil: room.leaveUntil });
      }
    },
    vote: (id, wallet) => chain.emit('BallotChanged', { id: BigInt(id), wallet }),
    takeOut(id, wallet) {
      const room = rooms[id - 1], status = chain.status(id), early = ['Gathering', 'LastCall'].includes(status), units = members[id - 1].get(wallet);
      if (!early && STATUS.indexOf(status) < STATUS.indexOf('Unlocked')) throw refused('WrongStatus', [STATUS.indexOf(status)]);
      if (!units) throw refused('NotInRoom');
      if (early) left[id - 1]++;
      members[id - 1].delete(wallet);
      room.total -= units;
      room.members--;
      chain.emit('TakenOut', { id: BigInt(id), wallet, units, early, total: room.total });
      if (status === 'LastCall' && !isFull(id)) {
        room.leaveUntil = 0;
        chain.emit('RoomReopened', { id: BigInt(id), total: room.total });
      }
    },
    settle(id) { left[id - 1] -= Math.min(20, left[id - 1]); },
    close(id) {
      const room = rooms[id - 1];
      need(id, 'Counting');
      if (room.enough !== zeroHash) throw refused('AlreadyCounting');
      if (left[id - 1] > 20) throw refused('NotSettled');
      left[id - 1] = 0;
      room.enough = hash(7_000 + id);
      chain.emit('CountStarted', { id: BigInt(id), enough: room.enough });
    },
    answer(id, locked = true) {
      need(id, 'Counting');
      rooms[id - 1].answer = locked ? 1 : 2;
      chain.emit('Answered', { id: BigInt(id), locked });
    },

    // ---- shortcuts ----

    /** A room that got full just now: ten wallets with as much as one may bring. */
    full(terms, opener) {
      const id = chain.open(terms, opener);
      for (let n = 1; n <= 10; n++) chain.join(id, who(n));
      return id;
    },
    /** To the first second in which the ballots are final. */
    toCount(id) { chain.wait(rooms[id - 1].leaveUntil + rooms[id - 1].window - chain.time()); },

    /** The wallet of ours with this address, as wallet.js makes it. `ballots` collects what was sent with each join. */
    ballots,
    wallet: (address) => ({
      address, sent: [], fail: null,
      async send({ functionName, args }) {
        alive();
        if (this.fail) throw this.fail;
        const before = logs.length;
        ({
          openPracticeRoom: () => chain.open(PRACTICE, address),
          join: ([id, units, ballot]) => {
            if (!chain.allowances.has(address)) throw refused('SafeERC20FailedOperation', [TOKEN]);
            chain.join(Number(id), address, units);
            ballots.push(ballot);
          },
          takeOut: ([id]) => chain.takeOut(Number(id), address),
          settle: ([id]) => chain.settle(Number(id)),
          close: ([id]) => chain.close(Number(id)),
          postAnswer: ([id, enough]) => chain.answer(Number(id), enough),
          approve: () => chain.allowances.add(address),
          transfer: ([to, wei]) => {
            if ((chain.balances[address] ?? 0n) < wei) throw refused('SafeERC20FailedOperation', [TOKEN]);
            chain.balances[address] -= wei;
            chain.balances[to] = (chain.balances[to] ?? 0n) + wei;
          },
        })[functionName](args);
        this.sent.push([functionName, ...args]);
        return { transactionHash: hash(9_000 + logs.length), logs: logs.slice(before) };
      },
      async pay(to, wei) {
        alive();
        if (this.fail) throw this.fail;
        chain.gas[to] = (chain.gas[to] ?? 0n) + wei;
        chain.gas[address] -= wei;
        this.sent.push(['pay', to, wei]);
        return { transactionHash: hash(1) };
      },
    }),
  };

  const need = (id, status) => { if (chain.status(id) !== status) throw refused('WrongStatus', [STATUS.indexOf(chain.status(id))]); };
  const isFull = (id) => rooms[id - 1].total >= rooms[id - 1].full && (members[id - 1].get(CREATOR) ?? 0n) >= rooms[id - 1].seat;
  const alive = () => { if (chain.down) throw new Error('the node is down'); };

  const answers = {
    roomCount: () => BigInt(rooms.length),
    getRoom: ([id]) => ({ ...rooms[Number(id) - 1] }),
    getMember: ([id, wallet]) => ({ units: members[Number(id) - 1].get(wallet) ?? 0n, counted: zeroHash }),
    unsettled: ([id]) => BigInt(left[Number(id) - 1]),
    requireStandard: ([token]) => {
      if (getAddress(token) !== TOKEN) throw refused('NotStandardToken');
      return { creator: CREATOR, vault: VAULT, curve: CORE, maxSupply: SUPPLY * 10n ** 12n };
    },
    core: () => CORE,
    tokens: () => Array(20).fill(BigInt(START)),
    name: () => 'Plum <b>\u202e\n', symbol: () => 'PLUM',
    balanceOf: ([owner]) => chain.balances[getAddress(owner)] ?? 0n,
    allowance: ([owner]) => (chain.allowances.has(owner) ? 2n ** 256n - 1n : 0n),
  };
  chain.client = {
    async getBlock({ blockNumber } = {}) { alive(); const number = blockNumber ?? BigInt(chain.block); return { number, timestamp: BigInt(chain.time(Number(number))) }; },
    async getBalance({ address }) { alive(); return chain.gas[address] ?? 0n; },
    async readContract({ functionName, args }) { alive(); return answers[functionName](args); },
    async multicall({ contracts }) { alive(); return contracts.map(({ functionName, args }) => answers[functionName](args)); },
    async getLogs({ fromBlock, toBlock }) {
      alive();
      chain.reads++;
      return chain.silent ? [] : logs.filter((entry) => entry.blockNumber >= fromBlock && entry.blockNumber <= toBlock);
    },
  };
  return chain;
}

export const emptyStore = () => openStore(':memory:');

/** Puts the clock of the server on the time of the chain, and keeps its log out of the test report. @returns {string[]} the lines of the log */
export function useClock(t, chain) {
  const lines = [], { wait } = chain;
  t.mock.timers.enable({ apis: ['Date'], now: chain.time() * 1000 });
  t.mock.method(console, 'log', (...parts) => lines.push(parts.slice(1).join(' ')));
  chain.wait = (seconds) => { wait(seconds); t.mock.timers.setTime(chain.time() * 1000); };
  return lines;
}
