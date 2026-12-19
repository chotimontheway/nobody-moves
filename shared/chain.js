// The chain and the parts of each contract that this project uses.
import { createPublicClient, http, parseAbi } from 'viem';
import { bscTestnet } from 'viem/chains';

export * from './addresses.js';
export const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com';

export const publicClient = (rpcUrl = RPC_URL) =>
  createPublicClient({ chain: bscTestnet, transport: http(rpcUrl, { retryCount: 3, timeout: 10_000 }) });

// Encrypted values (ebool, euint64) are bytes32 handles in every ABI. Errors are listed so that viem can name them.
export const ABI = {
  rooms: /* @__PURE__ */ parseAbi([
    'struct Terms { uint16 goalBps; uint32 gather; uint32 window; uint32 lock; bool creatorSeat; }',
    'struct Room { address token; uint48 gatherEnd; uint48 leaveUntil; address creator; uint32 window; uint32 lock; uint16 goalBps; bool practice; uint8 answer; uint64 goal; uint64 full; uint64 cap; uint64 least; uint64 seat; uint64 total; uint32 members; bytes32 tally; bytes32 enough; }',
    'struct Member { uint64 units; bytes32 counted; }',
    'function openRoom(address token, Terms t) returns (uint256 id)',
    'function openPracticeRoom(address token) returns (uint256 id)',
    'function join(uint256 id, uint64 units, bytes32 ballot, bytes proof)',
    'function changeBallot(uint256 id, bytes32 ballot, bytes proof)',
    'function takeOut(uint256 id)',
    'function settle(uint256 id)',
    'function close(uint256 id)',
    'function postAnswer(uint256 id, bool enough, bytes decryptionProof)',
    'function roomCount() view returns (uint256)',
    'function getRoom(uint256 id) view returns (Room)',
    'function getMember(uint256 id, address wallet) view returns (Member)',
    'function statusOf(uint256 id) view returns (uint8)',
    'function unsettled(uint256 id) view returns (uint256)',
    'event RoomOpened(uint256 indexed id, address indexed token, address indexed opener, Room room)',
    'event Joined(uint256 indexed id, address indexed wallet, uint64 added, uint64 units, uint64 total)',
    'event BallotChanged(uint256 indexed id, address indexed wallet)',
    'event RoomFull(uint256 indexed id, uint64 total, uint48 leaveUntil)',
    'event RoomReopened(uint256 indexed id, uint64 total)',
    'event CountStarted(uint256 indexed id, bytes32 enough)',
    'event Answered(uint256 indexed id, bool locked)',
    'event TakenOut(uint256 indexed id, address indexed wallet, uint64 units, bool early, uint64 total)',
    'error BadTerms()',
    'error BadAmount()',
    'error WrongStatus(uint8 status)',
    'error NotInRoom()',
    'error AlreadyCounting()',
    'error NotCounting()',
    'error NoProof()',
    'error WaitingForCreator()',
    'error NotSettled()',
    'error NotStandardToken()',
    'error SafeERC20FailedOperation(address token)',
    'error SenderNotAllowedToUseHandle(bytes32 handle, address sender)',
    'error KMSInvalidSigner(address invalidSigner)',
    'error KMSSignatureThresholdNotReached(uint256 numSignatures)',
    'error InvalidKMSSignatures()',
  ]),
  erc20: /* @__PURE__ */ parseAbi([
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function totalSupply() view returns (uint256)',
    'function balanceOf(address account) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
    'function transfer(address to, uint256 amount) returns (bool)',
    'function mint(address to, uint256 amount)',
    'event Transfer(address indexed from, address indexed to, uint256 value)',
  ]),
  /** Our reader of OpenFour tokens, and the part of OpenFour's own record that we show. */
  market: /* @__PURE__ */ parseAbi([
    'struct Info { address creator; address vault; address curve; uint256 maxSupply; }',
    'function requireStandard(address token) view returns (Info)',
    'function core() view returns (address)',
    'error NotStandardToken()',
  ]),
  core: /* @__PURE__ */ parseAbi(['function tokens(address token) view returns (uint256[20])']),
};
