// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IMarket} from "./interfaces/IMarket.sol";

/// @title Rooms: holders of one token gather in public, vote in secret, and are locked together or not at all.
/// Deposits are ordinary ERC-20 transfers that everyone can see. Each comes with an encrypted ballot, lock or no.
/// Only one bit is ever made public per room: whether ballots for two thirds of the tokens said lock.
/// If so, every token in the room stays until the same moment. If not, everybody takes everything back.
/// Leaving never needs Zama, and it is possible until an hour after the room filled up.
/// No owner, no upgrade, no pause, no fee, no reward.
contract Rooms is ZamaBscConfig, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// Everything but `answer` follows from the clock: no transaction is needed to expire or to unlock.
    enum Status {
        None,
        Gathering, // join, change the ballot, leave
        LastCall, // full, and everybody can still leave. Below full again, the room goes back to gathering
        Deciding, // ballots can still change, tokens cannot leave
        Counting, // ballots are final, waiting for the one public answer
        Locked,
        Unlocked, // the lock was kept to its end
        NotEnough, // the answer was no
        NotFull, // the gathering ended first
        NoAnswer // nobody posted an answer in time
    }
    enum Answer {
        None,
        Lock,
        No
    }

    struct Terms {
        uint16 goalBps; // share of the supply: 500, 1000, 2000 or 3000
        uint32 gather; // 1, 3 or 7 days
        uint32 window; // last chance to change a ballot, after the last call: 1, 12 or 24 hours
        uint32 lock; // 1, 3 or 7 days, counted from the end of the window
        bool creatorSeat; // the room cannot fill without the token's creator in it
    }

    struct Room {
        address token;
        uint48 gatherEnd;
        uint48 leaveUntil; // end of the last call, 0 while the room is not full
        address creator; // of the token, as OpenFour records it
        uint32 window;
        uint32 lock;
        uint16 goalBps;
        bool practice; // tiny goal, short times, for trying the product
        Answer answer;
        uint64 goal; // all amounts are units of 1e-6 token
        uint64 full;
        uint64 cap; // most that one wallet can have in the room, a tenth of full
        uint64 least; // smallest deposit, unless it is all the space that the cap leaves
        uint64 seat; // what the creator must bring: 1% of the supply, at most cap. 0 without a seat
        uint64 total;
        uint32 members;
        euint64 tally; // tokens whose ballot says lock, never made public
        ebool enough; // the only value that is ever made public, set by close
    }

    struct Member {
        uint64 units;
        euint64 counted; // units when the ballot says lock, otherwise 0. Nobody can read it, not even the member.
    }

    uint256 public constant UNIT = 1e12; // token wei in one unit
    uint256 public constant LAST_CALL = 1 hours;
    uint256 public constant ANSWER_WINDOW = 24 hours;
    uint256 public constant SEAT_BPS = 100;
    uint256 public constant SETTLE_AT_ONCE = 20;

    IMarket public immutable market;
    uint256 public roomCount; // ids start at 1
    mapping(uint256 id => Room) internal _rooms;
    mapping(uint256 id => mapping(address wallet => Member)) internal _members;
    mapping(uint256 id => euint64[]) internal _left; // `counted` of wallets that left, still to be taken off the tally

    event RoomOpened(uint256 indexed id, address indexed token, address indexed opener, Room room);
    event Joined(uint256 indexed id, address indexed wallet, uint64 added, uint64 units, uint64 total);
    event BallotChanged(uint256 indexed id, address indexed wallet);
    event RoomFull(uint256 indexed id, uint64 total, uint48 leaveUntil);
    /// Somebody left during the last call and the room is not full any more. It gathers again, or it has ended if the
    /// gathering time is over.
    event RoomReopened(uint256 indexed id, uint64 total);
    event CountStarted(uint256 indexed id, ebool enough);
    event Answered(uint256 indexed id, bool locked);
    /// `early` means the wallet left before the room could not be left any more.
    event TakenOut(uint256 indexed id, address indexed wallet, uint64 units, bool early, uint64 total);

    error BadTerms();
    error BadAmount();
    error WrongStatus(Status status);
    error NotInRoom();
    error AlreadyCounting();
    error NotCounting();
    error NoProof();
    error WaitingForCreator();
    error NotSettled();

    constructor(IMarket market_) {
        market = market_;
    }

    // ---- open ----

    function openRoom(address token, Terms calldata t) external returns (uint256 id) {
        if (t.goalBps != 500 && t.goalBps != 1000 && t.goalBps != 2000 && t.goalBps != 3000) revert BadTerms();
        if (t.gather != 1 days && t.gather != 3 days && t.gather != 7 days) revert BadTerms();
        if (t.window != 1 hours && t.window != 12 hours && t.window != 24 hours) revert BadTerms();
        if (t.lock != 1 days && t.lock != 3 days && t.lock != 7 days) revert BadTerms();
        return _open(token, t, false);
    }

    /// The whole story in a few minutes, with one ten-thousandth of the supply.
    function openPracticeRoom(address token) external returns (uint256 id) {
        return _open(token, Terms(1, 30 minutes, 90 seconds, 5 minutes, false), true);
    }

    function _open(address token, Terms memory t, bool practice) internal returns (uint256 id) {
        IMarket.Info memory info = market.requireStandard(token); // a plain OpenFour token, nothing with a tax
        uint256 supply = info.maxSupply / UNIT;
        uint256 goal = (supply * t.goalBps + 9_999) / 10_000;
        if (supply > type(uint64).max || goal < 1_000) revert BadTerms();

        id = ++roomCount;
        Room storage r = _rooms[id];
        r.token = token;
        r.gatherEnd = uint48(block.timestamp + t.gather);
        r.creator = info.creator;
        r.window = t.window;
        r.lock = t.lock;
        r.goalBps = t.goalBps;
        r.practice = practice;
        r.goal = uint64(goal);
        r.full = uint64((goal * 3 + 1) / 2);
        // A third of the room can vote against a yes, and more than a third against a no. With a tenth for each wallet,
        // three wallets fit into that on either side: from the answer, no two together can be certain about the ballot
        // of a third.
        r.cap = (r.full + 9) / 10;
        r.least = r.full / 1_000;
        if (t.creatorSeat) {
            uint256 seat = (supply * SEAT_BPS + 9_999) / 10_000;
            r.seat = seat < r.cap ? uint64(seat) : r.cap;
        }
        emit RoomOpened(id, token, msg.sender, r);
    }

    // ---- join, change, leave ----

    /// Deposit and ballot travel in one transaction, so a wallet never shows that it came without an opinion.
    /// Joining again adds tokens and replaces the ballot, which then speaks for everything this wallet has here.
    function join(uint256 id, uint64 units, externalEbool ballot, bytes calldata proof) external nonReentrant {
        _need(id, Status.Gathering);
        Room storage r = _rooms[id];
        Member storage m = _members[id][msg.sender];
        uint64 space = r.cap - m.units;
        if (units == 0 || units > space || (units < r.least && units != space)) revert BadAmount();
        if (r.total >= r.full && msg.sender != r.creator) revert WaitingForCreator(); // the only way to be full and gathering

        if (m.units == 0) ++r.members;
        m.units += units;
        r.total += units;
        _count(id, r, m, ballot, proof);
        emit Joined(id, msg.sender, units, m.units, r.total);

        if (_isFull(id, r)) {
            r.leaveUntil = uint48(block.timestamp + (r.practice ? 30 seconds : LAST_CALL));
            emit RoomFull(id, r.total, r.leaveUntil);
        }
        IERC20(r.token).safeTransferFrom(msg.sender, address(this), units * UNIT);
    }

    function changeBallot(uint256 id, externalEbool ballot, bytes calldata proof) external nonReentrant {
        Status s = statusOf(id);
        if (s < Status.Gathering || s > Status.Deciding) revert WrongStatus(s);
        Member storage m = _members[id][msg.sender];
        if (m.units == 0) revert NotInRoom();
        _count(id, _rooms[id], m, ballot, proof);
        emit BallotChanged(id, msg.sender);
    }

    /// Always the whole deposit: leaving before the last call ends, and once the room is over for whatever reason.
    /// Nothing here touches encrypted values, so every way out works even if Zama does not.
    function takeOut(uint256 id) external nonReentrant {
        Status s = statusOf(id);
        bool early = s == Status.Gathering || s == Status.LastCall;
        if (!early && s < Status.Unlocked) revert WrongStatus(s);
        Room storage r = _rooms[id];
        Member storage m = _members[id][msg.sender];
        uint64 units = m.units;
        if (units == 0) revert NotInRoom();
        if (early) _left[id].push(m.counted);
        delete _members[id][msg.sender];
        r.total -= units;
        --r.members;
        emit TakenOut(id, msg.sender, units, early, r.total);
        if (s == Status.LastCall && !_isFull(id, r)) {
            r.leaveUntil = 0;
            emit RoomReopened(id, r.total);
        }
        IERC20(r.token).safeTransfer(msg.sender, units * UNIT);
    }

    /// Takes wallets that left off the tally. Joining does some of it and `close` the rest, so this is only needed
    /// after a crowd left. Each call needs its own transaction: two do not fit under Zama's limit for one.
    function settle(uint256 id) external {
        _settle(id, _rooms[id], SETTLE_AT_ONCE);
    }

    // ---- the one public answer ----

    /// Anyone, once the ballots are final. Two thirds of what is in the room must say lock.
    function close(uint256 id) external {
        _need(id, Status.Counting);
        Room storage r = _rooms[id];
        if (ebool.unwrap(r.enough) != 0) revert AlreadyCounting();
        _settle(id, r, SETTLE_AT_ONCE);
        if (_left[id].length != 0) revert NotSettled();
        ebool enough = FHE.ge(r.tally, needed(r.total));
        r.enough = enough;
        FHE.allowThis(enough);
        FHE.makePubliclyDecryptable(enough);
        emit CountStarted(id, enough);
    }

    /// Anyone, with Zama's signatures. The handle comes from storage, so an answer for another room is refused.
    function postAnswer(uint256 id, bool enough, bytes calldata decryptionProof) external {
        _need(id, Status.Counting);
        Room storage r = _rooms[id];
        if (ebool.unwrap(r.enough) == 0) revert NotCounting();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(r.enough);
        FHE.checkSignatures(handles, abi.encode(enough), decryptionProof);
        r.answer = enough ? Answer.Lock : Answer.No;
        emit Answered(id, enough);
    }

    // ---- views ----

    /// Two thirds, rounded up. Never below the goal in a full room.
    function needed(uint64 total) public pure returns (uint64) {
        return uint64((uint256(total) * 2 + 2) / 3);
    }

    function getRoom(uint256 id) external view returns (Room memory) {
        return _rooms[id];
    }

    function getMember(uint256 id, address wallet) external view returns (Member memory) {
        return _members[id][wallet];
    }

    /// Wallets that left and are not off the tally yet.
    function unsettled(uint256 id) external view returns (uint256) {
        return _left[id].length;
    }

    /// When the ballots become final, 0 while the room is not full. A reopening during the last call moves it.
    function decideAt(uint256 id) public view returns (uint256) {
        Room storage r = _rooms[id];
        return r.leaveUntil == 0 ? 0 : uint256(r.leaveUntil) + r.window;
    }

    /// When a locked room opens, 0 while the room is not full. Fixed once the last call is over: a late answer does not
    /// move it. It is never later than gatherEnd + last call + window + lock.
    function unlockAt(uint256 id) public view returns (uint256) {
        uint256 at = decideAt(id);
        return at == 0 ? 0 : at + _rooms[id].lock;
    }

    function statusOf(uint256 id) public view returns (Status) {
        Room storage r = _rooms[id];
        if (r.token == address(0)) return Status.None;
        if (r.leaveUntil == 0) return block.timestamp < r.gatherEnd ? Status.Gathering : Status.NotFull;
        if (block.timestamp < r.leaveUntil) return Status.LastCall;
        uint256 at = decideAt(id);
        if (block.timestamp < at) return Status.Deciding;
        if (r.answer == Answer.No) return Status.NotEnough;
        if (r.answer == Answer.Lock) return block.timestamp < at + r.lock ? Status.Locked : Status.Unlocked;
        // A missing answer never holds anybody longer than a lock would.
        return block.timestamp < at + (r.practice ? r.lock : ANSWER_WINDOW) ? Status.Counting : Status.NoAnswer;
    }

    // ---- internal ----

    function _need(uint256 id, Status s) internal view {
        Status now_ = statusOf(id);
        if (now_ != s) revert WrongStatus(now_);
    }

    function _isFull(uint256 id, Room storage r) internal view returns (bool) {
        return r.total >= r.full && _members[id][r.creator].units >= r.seat;
    }

    /// Replaces what this member adds to the tally.
    function _count(uint256 id, Room storage r, Member storage m, externalEbool ballot, bytes calldata proof) internal {
        // Without a proof the library takes a plain value or a value that the sender can read. Such a ballot would not
        // be secret, could be sold, and would tell something about all the others.
        if (proof.length == 0) revert NoProof();
        _settle(id, r, 2);
        euint64 counted = FHE.select(FHE.fromExternal(ballot, proof), FHE.asEuint64(m.units), FHE.asEuint64(0));
        euint64 tally = r.tally;
        if (euint64.unwrap(m.counted) != 0) tally = FHE.sub(tally, m.counted);
        tally = FHE.add(tally, counted); // an empty tally counts as 0
        (m.counted, r.tally) = (counted, tally);
        FHE.allowThis(counted);
        FHE.allowThis(tally);
    }

    function _settle(uint256 id, Room storage r, uint256 most) internal {
        euint64[] storage left = _left[id];
        uint256 n = left.length < most ? left.length : most;
        if (n == 0) return;
        euint64 tally = r.tally;
        for (; n != 0; --n) {
            tally = FHE.sub(tally, left[left.length - 1]);
            left.pop();
        }
        r.tally = tally;
        FHE.allowThis(tally);
    }
}
