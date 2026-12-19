// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {console2} from "forge-std/console2.sol";
import {Rooms} from "../src/Rooms.sol";
import {Base, Coin, MockMarket} from "./Base.sol";

interface IHostErrors {
    error InvalidSigner(address signerRecovered); // ballot: signed for another wallet or contract
    error KMSInvalidSigner(address invalidSigner); // answer: signed for another bit or handle
}

/// What Zama can do to everybody, or to one contract.
interface IAclAdmin {
    error EnforcedPause();
    error SenderDenied(address sender);
    function owner() external view returns (address);
    function pause() external;
    function unpause() external;
    function blockAccount(address account) external;
    function unblockAccount(address account) external;
}

/// Makes its own encrypted value, which it can read, and tries to use it as a ballot.
contract OwnHandle is ZamaBscConfig {
    function attack(Rooms rooms, uint256 id, uint64 units, bool again) external {
        ebool mine = FHE.asEbool(true);
        FHE.allowThis(mine);
        externalEbool h = externalEbool.wrap(ebool.unwrap(mine));
        again ? rooms.changeBallot(id, h, "") : rooms.join(id, units, h, "");
    }

    function join(Rooms rooms, uint256 id, uint64 units, externalEbool h, bytes calldata p) external {
        Coin(rooms.getRoom(id).token).approve(address(rooms), type(uint256).max);
        rooms.join(id, units, h, p);
    }
}

contract RoomsTest is Base {
    uint64 internal constant CAP = 15 * M;
    uint64 internal constant LEAST = 150_000e6;
    uint64 internal constant FULL = 150 * M;

    bytes internal BAD_AMOUNT = abi.encodeWithSelector(Rooms.BadAmount.selector);
    bytes internal NOT_IN_ROOM = abi.encodeWithSelector(Rooms.NotInRoom.selector);
    bytes internal NO_PROOF = abi.encodeWithSelector(Rooms.NoProof.selector);
    bytes internal WAITING = abi.encodeWithSelector(Rooms.WaitingForCreator.selector);
    bytes internal NOT_SETTLED = abi.encodeWithSelector(Rooms.NotSettled.selector);

    // ---- helpers ----

    function _wrong(Rooms.Status s) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Rooms.WrongStatus.selector, s);
    }

    function _leave(uint256 id, address who) internal {
        vm.prank(who);
        rooms.takeOut(id);
    }

    function _leaveFails(uint256 id, address who, bytes memory why) internal {
        vm.prank(who);
        vm.expectRevert(why);
        rooms.takeOut(id);
    }

    function _changeFails(uint256 id, address who, bytes memory why) internal {
        (externalEbool h, bytes memory p) = _ballot(who, true);
        vm.prank(who);
        vm.expectRevert(why);
        rooms.changeBallot(id, h, p);
    }

    function _joinFails(uint256 id, address who, uint64 units, bytes memory why) internal {
        plum.mint(who, uint256(units) * 1e12);
        vm.prank(who);
        plum.approve(address(rooms), type(uint256).max);
        (externalEbool h, bytes memory p) = _ballot(who, true);
        vm.prank(who);
        vm.expectRevert(why);
        rooms.join(id, units, h, p);
    }

    function _closeFails(uint256 id, bytes memory why) internal {
        vm.prank(eve);
        vm.expectRevert(why);
        rooms.close(id);
    }

    function _answerFails(uint256 id, bytes memory why) internal {
        vm.prank(eve);
        vm.expectRevert(why);
        rooms.postAnswer(id, true, "");
    }

    /// The room's books, with the encrypted tally in plain.
    function _books(uint256 id, uint64 total, uint32 members, uint64 tally) internal {
        Rooms.Room memory r = rooms.getRoom(id);
        assertEq(r.total, total, "total");
        assertEq(r.members, members, "members");
        assertEq(plaintextOf(r.tally), tally, "tally");
    }

    function _member(uint256 id, address who, uint64 units, uint64 counted) internal {
        Rooms.Member memory m = rooms.getMember(id, who);
        assertEq(m.units, units, "units");
        assertEq(plaintextOf(m.counted), counted, "counted");
    }

    function _open(uint16 bps, uint32 gather, uint32 window, uint32 lock, bool seat) internal returns (uint256) {
        return rooms.openRoom(address(plum), Rooms.Terms(bps, gather, window, lock, seat));
    }

    /// a / b, rounded up
    function _up(uint256 a, uint256 b) internal pure returns (uint256) {
        return (a + b - 1) / b;
    }

    function _badTerms(uint16 bps, uint32 gather, uint32 window, uint32 lock) internal {
        vm.expectRevert(abi.encodeWithSelector(Rooms.BadTerms.selector));
        rooms.openRoom(address(plum), Rooms.Terms(bps, gather, window, lock, false));
    }

    /// A market with this supply in units. Everything after it uses the new contract.
    function _supply(uint256 units) internal {
        market = new MockMarket(dev, units * 1e12);
        market.setGood(address(plum));
        rooms = new Rooms(market);
    }

    /// A room in the status asked for. holder0 is in it with the cap, except for None.
    function _reach(Rooms.Status s) internal returns (uint256 id) {
        if (s == Rooms.Status.None) return 999;
        id = _room();
        if (s == Rooms.Status.Gathering || s == Rooms.Status.NotFull) {
            _join(id, _wallet(0), CAP, true);
            if (s == Rooms.Status.NotFull) vm.warp(rooms.getRoom(id).gatherEnd);
        } else {
            _fill(id, s == Rooms.Status.NotEnough ? 6 : 7);
            uint256 decideAt = rooms.decideAt(id);
            if (s == Rooms.Status.Deciding) vm.warp(rooms.getRoom(id).leaveUntil);
            if (s == Rooms.Status.Counting) vm.warp(decideAt);
            if (s == Rooms.Status.NoAnswer) vm.warp(decideAt + 24 hours);
            if (s == Rooms.Status.Locked || s == Rooms.Status.Unlocked || s == Rooms.Status.NotEnough) _decide(id);
            if (s == Rooms.Status.Unlocked) vm.warp(rooms.unlockAt(id));
        }
        _is(id, s);
    }

    function _isExit(Rooms.Status s) internal pure returns (bool) {
        return s == Rooms.Status.Gathering || s == Rooms.Status.LastCall || s >= Rooms.Status.Unlocked;
    }

    /// Eleven wallets: nine with the cap, holder9 with `small` and holder10 with `last`, who fills the room.
    /// holder0 to holder5 and holder9 say lock.
    function _fillOver(uint256 id, uint64 small, uint64 last) internal {
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), CAP, i < 6);
        }
        _join(id, _wallet(9), small, true);
        _join(id, _wallet(10), last, false);
        _is(id, Rooms.Status.LastCall);
    }

    /// A full room of ten wallets that `n` others, who said lock, left during the last call.
    function _crowdLeaves(uint256 id, uint256 n, uint256 yes) internal {
        for (uint256 i; i < n; ++i) {
            _join(id, _wallet(100 + i), LEAST, true);
        }
        _fill(id, yes);
        for (uint256 i; i < n; ++i) {
            _leave(id, _wallet(100 + i));
        }
        _is(id, Rooms.Status.LastCall);
        assertEq(rooms.unsettled(id), n);
    }

    // ---- the two ends ----

    function test_enough_locksEverybodyUntilTheSameMoment() public {
        uint256 id = _room();
        for (uint256 i; i < 6; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _join(id, _wallet(6), 10 * M, true); // 100,000,000 of 150,000,000 say lock: exactly two thirds
        for (uint256 i = 7; i < 10; ++i) {
            _join(id, _wallet(i), CAP, false);
        }
        _join(id, _wallet(10), 5 * M, false);
        assertTrue(_decide(id));
        for (uint256 i; i < 11; ++i) {
            _leaveFails(id, _wallet(i), _wrong(Rooms.Status.Locked));
        }
        vm.warp(rooms.unlockAt(id));
        for (uint256 i; i < 11; ++i) {
            _leave(id, _wallet(i));
        }
        assertEq(plum.balanceOf(_wallet(0)), 15_000_000e18);
        assertEq(plum.balanceOf(_wallet(6)), 10_000_000e18);
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    function test_oneBallotShort_everybodyTakesEverythingBack() public {
        uint256 id = _room();
        _fill(id, 7);
        _change(id, _wallet(0), false);
        assertFalse(_decide(id));
        _is(id, Rooms.Status.NotEnough);
        for (uint256 i; i < 10; ++i) {
            _leave(id, _wallet(i));
            assertEq(plum.balanceOf(_wallet(i)), 15_000_000e18);
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    // ---- open: terms ----

    function test_terms_everyGoodValue() public {
        uint16[4] memory bps = [uint16(500), 1000, 2000, 3000];
        uint32[3] memory spans = [uint32(1 days), 3 days, 7 days];
        uint32[3] memory windows = [uint32(1 hours), 12 hours, 24 hours];
        for (uint256 n; n < 216; ++n) {
            uint32 gather = spans[n / 4 % 3];
            uint32 window = windows[n / 12 % 3];
            uint32 lock = spans[n / 36 % 3];
            bool seat = n >= 108;
            uint256 id = _open(bps[n % 4], gather, window, lock, seat);
            assertEq(id, n + 1);
            Rooms.Room memory r = rooms.getRoom(id);
            assertEq(r.goalBps, bps[n % 4]);
            assertEq(r.goal, uint64(bps[n % 4]) * M / 10); // of 1,000 million tokens
            assertEq(r.gatherEnd, vm.getBlockTimestamp() + gather);
            assertEq(r.window, window);
            assertEq(r.lock, lock);
            // 1% of the supply, but a 5% room fills at 7.5% and has a cap of 0.75%
            assertEq(r.seat, !seat ? 0 : r.goalBps == 500 ? 75 * M / 10 : 10 * M);
        }
        assertEq(rooms.roomCount(), 216);
    }

    function test_terms_everyBadValue() public {
        uint16[10] memory bps = [uint16(0), 1, 499, 501, 999, 1001, 1999, 2001, 3001, type(uint16).max];
        for (uint256 i; i < bps.length; ++i) {
            _badTerms(bps[i], 3 days, 12 hours, 7 days);
        }
        uint32[9] memory d =
            [uint32(0), 1, 12 hours, 1 days - 1, 1 days + 1, 2 days, 3 days + 1, 7 days + 1, type(uint32).max];
        for (uint256 i; i < d.length; ++i) {
            _badTerms(1000, d[i], 12 hours, 7 days);
            _badTerms(1000, 3 days, 12 hours, d[i]);
        }
        uint32[8] memory w =
            [uint32(0), 1 hours - 1, 1 hours + 1, 2 minutes, 12 hours + 1, 24 hours - 1, 3 days, type(uint32).max];
        for (uint256 i; i < w.length; ++i) {
            _badTerms(1000, 3 days, w[i], 7 days);
        }
        assertEq(rooms.roomCount(), 0);
    }

    function test_open_defaultRoom() public {
        uint256 id = _room();
        Rooms.Room memory r = rooms.getRoom(id);
        assertEq(id, 1);
        assertEq(r.token, address(plum));
        assertEq(r.creator, dev);
        assertEq(r.goalBps, 1000);
        assertFalse(r.practice);
        assertEq(uint8(r.answer), uint8(Rooms.Answer.None));
        assertEq(r.goal, 100 * M);
        assertEq(r.full, FULL);
        assertEq(r.cap, CAP);
        assertEq(r.least, LEAST);
        assertEq(r.seat, 0);
        assertEq(r.total, 0);
        assertEq(r.members, 0);
        assertEq(r.leaveUntil, 0);
        assertEq(euint64.unwrap(r.tally), 0);
        assertEq(ebool.unwrap(r.enough), 0);
        assertEq(rooms.decideAt(id), 0);
        assertEq(rooms.unlockAt(id), 0);
        assertEq(rooms.unsettled(id), 0);
        _is(id, Rooms.Status.Gathering);
        _is(0, Rooms.Status.None);
        _is(2, Rooms.Status.None);
        assertEq(rooms.unlockAt(2), 0);
    }

    function test_open_onlyStandardTokens() public {
        Coin other = new Coin("TAX", 18);
        vm.expectRevert(abi.encodeWithSelector(MockMarket.NotStandardToken.selector));
        rooms.openRoom(address(other), _terms(false));
        vm.expectRevert(abi.encodeWithSelector(MockMarket.NotStandardToken.selector));
        rooms.openPracticeRoom(address(other));
    }

    function test_open_smallestAndBiggestSupply() public {
        _supply(19_980); // 5% is 999 units
        _badTerms(500, 1 days, 1 hours, 1 days);
        _supply(19_981); // 5% is 999.05, rounded up to 1,000
        Rooms.Room memory r = rooms.getRoom(_open(500, 1 days, 1 hours, 1 days, true));
        assertEq(r.goal, 1000);
        assertEq(r.least, 1);
        assertEq(r.full, 1500);
        assertEq(r.cap, 150);
        assertEq(r.seat, 150); // 1% of the supply would be 200

        _supply(uint256(type(uint64).max) + 1);
        _badTerms(500, 1 days, 1 hours, 1 days);
        _supply(type(uint64).max);
        r = rooms.getRoom(_open(3000, 1 days, 1 hours, 1 days, true));
        uint256 goal = (uint256(type(uint64).max) * 3 + 9) / 10;
        assertEq(r.goal, goal);
        assertEq(r.full, (goal * 3 + 1) / 2);
        _supply(0);
        _badTerms(3000, 1 days, 1 hours, 1 days);
    }

    /// Any supply that can open a room: every rounding, and how the limits fit together.
    function testFuzz_open_limits(uint64 supply, uint8 pick, bool practice) public {
        uint16[4] memory all = [uint16(500), 1000, 2000, 3000];
        uint16 bps = practice ? 1 : all[pick % 4];
        supply = uint64(bound(supply, practice ? 9_990_001 : 19_981, type(uint64).max));
        _supply(supply);
        uint256 id = practice ? rooms.openPracticeRoom(address(plum)) : _open(bps, 1 days, 1 hours, 1 days, true);
        Rooms.Room memory r = rooms.getRoom(id);
        (uint256 goal, uint256 full, uint256 cap) = (r.goal, r.full, r.cap);

        assertEq(goal, _up(uint256(supply) * bps, 10_000));
        assertEq(full, _up(goal * 3, 2));
        assertEq(cap, _up(full, 10));
        assertEq(r.least, full / 1000);
        uint256 onePercent = _up(supply, 100);
        assertEq(r.seat, practice ? 0 : onePercent < cap ? onePercent : cap);

        assertLe(full, supply);
        assertGe(r.least, 1);
        assertLe(r.least, cap);
        assertGe(rooms.needed(r.full), goal);
        assertGe(cap * 10, full); // ten wallets can fill any room, nine never can
        assertLt(cap * 9, full);
        assertLe(cap * 3, full - rooms.needed(r.full)); // three wallets can say no without stopping a lock
    }

    // ---- practice ----

    function _fillPractice() internal returns (uint256 id) {
        id = rooms.openPracticeRoom(address(plum));
        for (uint256 i; i < 10; ++i) {
            _join(id, _wallet(i), 15_000e6, i < 7);
        }
    }

    function test_practice_terms() public {
        Rooms.Room memory r = rooms.getRoom(rooms.openPracticeRoom(address(plum)));
        assertTrue(r.practice);
        assertEq(r.goalBps, 1);
        assertEq(r.goal, 100_000e6);
        assertEq(r.full, 150_000e6);
        assertEq(r.cap, 15_000e6);
        assertEq(r.least, 150e6);
        assertEq(r.seat, 0);
        assertEq(r.gatherEnd, vm.getBlockTimestamp() + 30 minutes);
        assertEq(r.window, 90 seconds);
        assertEq(r.lock, 5 minutes);
    }

    function test_practice_everySecondOfTheStory() public {
        uint256 t = vm.getBlockTimestamp();
        uint256 id = _fillPractice();
        assertEq(rooms.getRoom(id).leaveUntil, t + 30);
        assertEq(rooms.decideAt(id), t + 120);
        assertEq(rooms.unlockAt(id), t + 420);
        vm.warp(t + 29);
        _is(id, Rooms.Status.LastCall);
        vm.warp(t + 30);
        _is(id, Rooms.Status.Deciding);
        vm.warp(t + 119);
        _is(id, Rooms.Status.Deciding);
        vm.warp(t + 120);
        _is(id, Rooms.Status.Counting);
        assertTrue(_decide(id));
        vm.warp(t + 419);
        _is(id, Rooms.Status.Locked);
        vm.warp(t + 420);
        _is(id, Rooms.Status.Unlocked);
        for (uint256 i; i < 10; ++i) {
            _leave(id, _wallet(i));
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    /// The answer must come within the lock time: nobody waits longer for it than the lock would have lasted.
    function test_practice_withoutAnswer_endsWhenTheLockWould() public {
        uint256 id = _fillPractice();
        uint256 end = rooms.unlockAt(id);
        vm.warp(end - 1);
        _is(id, Rooms.Status.Counting);
        rooms.close(id);
        (bool enough, bytes memory p) = decryptPublicWithSignatures(rooms.getRoom(id).enough);
        uint256 snap = vm.snapshotState();
        rooms.postAnswer(id, enough, p);
        _is(id, Rooms.Status.Locked);
        vm.warp(end);
        _is(id, Rooms.Status.Unlocked);
        vm.revertToState(snap);

        vm.warp(end);
        _is(id, Rooms.Status.NoAnswer);
        vm.expectRevert(_wrong(Rooms.Status.NoAnswer));
        rooms.postAnswer(id, enough, p);
        _leave(id, _wallet(0));
    }

    // ---- join: amounts ----

    function test_amount_leastAndCap_exact() public {
        uint256 id = _room();
        _joinFails(id, _wallet(0), 0, BAD_AMOUNT);
        _joinFails(id, _wallet(0), LEAST - 1, BAD_AMOUNT);
        _join(id, _wallet(0), LEAST, true);
        _joinFails(id, _wallet(1), CAP + 1, BAD_AMOUNT);
        _joinFails(id, _wallet(1), type(uint64).max, BAD_AMOUNT);
        _join(id, _wallet(1), CAP, true);
        _books(id, LEAST + CAP, 2, LEAST + CAP);
        assertEq(plum.balanceOf(address(rooms)), uint256(LEAST + CAP) * 1e12);
    }

    function test_amount_capOverSeveralJoins() public {
        uint256 id = _room();
        _join(id, _wallet(0), 5 * M, true);
        _join(id, _wallet(0), 5 * M, true);
        _joinFails(id, _wallet(0), 5 * M + 1, BAD_AMOUNT);
        _join(id, _wallet(0), 5 * M, true);
        _joinFails(id, _wallet(0), LEAST, BAD_AMOUNT);
        _joinFails(id, _wallet(0), 0, BAD_AMOUNT);
        _books(id, CAP, 1, CAP);
        // less than the least amount is left under the cap: only exactly that can still come in
        _join(id, _wallet(1), CAP - LEAST + 2, true);
        _joinFails(id, _wallet(1), LEAST, BAD_AMOUNT);
        _joinFails(id, _wallet(1), LEAST - 3, BAD_AMOUNT);
        _join(id, _wallet(1), LEAST - 2, true);
        _member(id, _wallet(1), CAP, CAP);
        // leaving gives the whole allowance back
        _leave(id, _wallet(1));
        _join(id, _wallet(1), CAP, false);
        _member(id, _wallet(1), CAP, 0);
    }

    function test_join_withoutApprovalOrTokens_changesNothing() public {
        uint256 id = _room();
        address a = _wallet(0);
        (externalEbool h, bytes memory p) = _ballot(a, true);
        plum.mint(a, uint256(LEAST) * 1e12);
        vm.prank(a);
        vm.expectPartialRevert(IERC20Errors.ERC20InsufficientAllowance.selector);
        rooms.join(id, LEAST, h, p);
        vm.prank(a);
        plum.approve(address(rooms), type(uint256).max);
        vm.prank(a);
        vm.expectPartialRevert(IERC20Errors.ERC20InsufficientBalance.selector);
        rooms.join(id, LEAST + 1, h, p);
        assertEq(rooms.getRoom(id).total, 0);
        assertEq(rooms.getRoom(id).members, 0);
        _leaveFails(id, a, NOT_IN_ROOM);
    }

    // ---- ballots and the books ----

    function test_joinAgain_replacesTheBallotForEverything() public {
        uint256 id = _room();
        _join(id, _wallet(0), 3 * M, true);
        _member(id, _wallet(0), 3 * M, 3 * M);
        _join(id, _wallet(0), 4 * M, false);
        _member(id, _wallet(0), 7 * M, 0);
        _books(id, 7 * M, 1, 0);
        _join(id, _wallet(0), 5 * M, true);
        _member(id, _wallet(0), 12 * M, 12 * M);
        _join(id, _wallet(0), M, true);
        _member(id, _wallet(0), 13 * M, 13 * M);
        _books(id, 13 * M, 1, 13 * M);
    }

    function test_leaveAndJoinAgain() public {
        uint256 id = _room();
        _join(id, _wallet(0), 8 * M, true);
        _join(id, _wallet(1), 5 * M, true);
        _leave(id, _wallet(0));
        assertEq(plum.balanceOf(_wallet(0)), 8_000_000e18);
        Rooms.Member memory m = rooms.getMember(id, _wallet(0));
        assertEq(m.units, 0);
        assertEq(euint64.unwrap(m.counted), 0);
        _changeFails(id, _wallet(0), NOT_IN_ROOM);
        _join(id, _wallet(0), 2 * M, false);
        _books(id, 7 * M, 2, 5 * M);
        _change(id, _wallet(0), true);
        _books(id, 7 * M, 2, 7 * M);
        _leave(id, _wallet(0));
        _leave(id, _wallet(1));
        _join(id, _wallet(2), LEAST, true); // an emptied room starts over
        _books(id, LEAST, 1, LEAST);
    }

    function test_books_throughTheWholeStory() public {
        uint256 id = _room();
        _join(id, _wallet(0), 10 * M, true);
        _join(id, _wallet(1), CAP, false);
        _join(id, _wallet(2), CAP, true);
        _books(id, 40 * M, 3, 25 * M);
        _change(id, _wallet(1), true);
        _change(id, _wallet(1), true); // the same ballot again counts once
        _books(id, 40 * M, 3, 40 * M);
        _change(id, _wallet(1), false);
        _change(id, _wallet(1), false);
        _books(id, 40 * M, 3, 25 * M);
        for (uint256 i = 3; i < 10; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _join(id, _wallet(10), 5 * M, false);
        _books(id, 150 * M, 11, 130 * M);
        _change(id, _wallet(3), false); // in the last call
        vm.warp(rooms.getRoom(id).leaveUntil);
        _change(id, _wallet(4), false); // and in the window
        _books(id, 150 * M, 11, 100 * M);
        assertTrue(_decide(id));
        vm.warp(rooms.unlockAt(id));
        _leave(id, _wallet(1));
        _leave(id, _wallet(2));
        Rooms.Room memory r = rooms.getRoom(id);
        assertEq(r.total, 120 * M);
        assertEq(r.members, 9);
        _is(id, Rooms.Status.Unlocked);
    }

    /// Nobody may read a ballot or the tally, not even their owner. Only `enough` is public, after close.
    function test_onlyOneValueIsEverPublic() public {
        uint256 id = _room();
        _fill(id, 7);
        bytes32 counted = euint64.unwrap(rooms.getMember(id, _wallet(0)).counted);
        bytes32 tally = euint64.unwrap(rooms.getRoom(id).tally);
        _decide(id);
        assertTrue(_acl().isAllowed(counted, address(rooms)));
        assertFalse(_acl().isAllowed(counted, _wallet(0)));
        assertFalse(_acl().isAllowed(tally, _wallet(0)));
        assertFalse(_acl().isAllowedForDecryption(counted));
        assertFalse(_acl().isAllowedForDecryption(tally));
        assertTrue(_acl().isAllowedForDecryption(ebool.unwrap(rooms.getRoom(id).enough)));
    }

    function test_ballot_forAnotherWalletOrContract_refused() public {
        uint256 id = _room();
        address a = _wallet(0);
        _join(id, a, LEAST, false);
        plum.mint(a, 1_000_000e18);

        (externalEbool h, bytes memory p) = _ballot(_wallet(1), true); // copied from another wallet
        _ballotRefused(id, a, h, p);
        (h, p) = encryptBool(true, address(new Rooms(market)), a); // made for another contract
        _ballotRefused(id, a, h, p);
        _books(id, LEAST, 1, 0);
    }

    function _ballotRefused(uint256 id, address who, externalEbool h, bytes memory p) internal {
        vm.prank(who);
        vm.expectPartialRevert(IHostErrors.InvalidSigner.selector);
        rooms.changeBallot(id, h, p);
        vm.prank(who);
        vm.expectPartialRevert(IHostErrors.InvalidSigner.selector);
        rooms.join(id, LEAST, h, p);
    }

    /// The library takes an empty proof for a plain value, here the zero handle, which means no.
    function test_ballot_withoutProof_refused() public {
        uint256 id = _room();
        address a = _wallet(0);
        _join(id, a, LEAST, true);
        (externalEbool good,) = _ballot(a, false);
        externalEbool[2] memory handles = [externalEbool.wrap(0), good];
        for (uint256 i; i < 2; ++i) {
            vm.prank(a);
            vm.expectRevert(NO_PROOF);
            rooms.join(id, LEAST, handles[i], "");
            vm.prank(a);
            vm.expectRevert(NO_PROOF);
            rooms.changeBallot(id, handles[i], "");
        }
        _books(id, LEAST, 1, LEAST);
    }

    /// The library also takes a value that the sender can read. A contract could prove to anybody how it voted.
    function test_ballot_contractsOwnHandle_refused() public {
        uint256 id = _room();
        OwnHandle c = new OwnHandle();
        plum.mint(address(c), uint256(CAP) * 1e12);
        vm.expectRevert(NO_PROOF);
        c.attack(rooms, id, LEAST, false);
        (externalEbool h, bytes memory p) = _ballot(address(c), false);
        c.join(rooms, id, LEAST, h, p); // with a proof it is a member like any other
        vm.expectRevert(NO_PROOF);
        c.attack(rooms, id, LEAST, true);
        _member(id, address(c), LEAST, 0);
    }

    // ---- full ----

    function test_full_exactlyAtTheBoundary() public {
        uint256 id = _room();
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _join(id, _wallet(9), CAP - LEAST, true);
        _is(id, Rooms.Status.Gathering);
        uint48 leaveUntil = uint48(vm.getBlockTimestamp() + 1 hours);
        plum.mint(_wallet(10), uint256(LEAST) * 1e12);
        vm.prank(_wallet(10));
        plum.approve(address(rooms), type(uint256).max);
        (externalEbool h, bytes memory p) = _ballot(_wallet(10), true);
        vm.expectEmit(address(rooms));
        emit Rooms.Joined(id, _wallet(10), LEAST, LEAST, FULL);
        vm.expectEmit(address(rooms));
        emit Rooms.RoomFull(id, FULL, leaveUntil);
        vm.prank(_wallet(10));
        rooms.join(id, LEAST, h, p);
        _is(id, Rooms.Status.LastCall);
        assertEq(rooms.getRoom(id).leaveUntil, leaveUntil);
        assertEq(rooms.decideAt(id), uint256(leaveUntil) + 12 hours);
        assertEq(rooms.unlockAt(id), uint256(leaveUntil) + 12 hours + 7 days);
    }

    function test_full_oneUnitShort_isNotFull() public {
        uint256 id = _room();
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _join(id, _wallet(9), CAP - 1, true);
        assertEq(rooms.getRoom(id).total, FULL - 1);
        _is(id, Rooms.Status.Gathering);
        _join(id, _wallet(10), CAP, false); // the most a room without a seat can hold
        assertEq(rooms.getRoom(id).total, FULL - 1 + CAP);
        _is(id, Rooms.Status.LastCall);
    }

    function test_full_countsOnlyWhatIsHereNow() public {
        uint256 id = _room();
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _leave(id, _wallet(0));
        _join(id, _wallet(9), CAP, true); // 150 million came in, 135 million are here
        _is(id, Rooms.Status.Gathering);
        _join(id, _wallet(10), CAP, true);
        _is(id, Rooms.Status.LastCall);
    }

    // ---- last call ----

    /// As long as `full` is still there, leaving changes nothing for the others. One unit less, and the room reopens.
    function test_lastCall_reopensOnlyBelowFull() public {
        uint256 id = _room();
        uint256 snap = vm.snapshotState();
        _fillOver(id, 14 * M, CAP); // 164 million
        uint48 leaveUntil = rooms.getRoom(id).leaveUntil;
        _leave(id, _wallet(9));
        assertEq(rooms.getRoom(id).total, FULL);
        assertEq(rooms.getRoom(id).leaveUntil, leaveUntil);
        _is(id, Rooms.Status.LastCall);
        vm.revertToState(snap);

        _fillOver(id, 14 * M, CAP - 1);
        vm.expectEmit(address(rooms));
        emit Rooms.TakenOut(id, _wallet(9), 14 * M, true, FULL - 1);
        vm.expectEmit(address(rooms));
        emit Rooms.RoomReopened(id, FULL - 1);
        _leave(id, _wallet(9));
        _is(id, Rooms.Status.Gathering);
        assertEq(rooms.getRoom(id).leaveUntil, 0);
        assertEq(rooms.decideAt(id), 0);
        assertEq(rooms.unlockAt(id), 0);
    }

    function test_lastCall_nobodyCanJoin() public {
        uint256 id = _room();
        _fillOver(id, 14 * M, CAP);
        _joinFails(id, _wallet(9), LEAST, _wrong(Rooms.Status.LastCall)); // a member below the cap
        _joinFails(id, _wallet(11), LEAST, _wrong(Rooms.Status.LastCall));
        _joinFails(id, dev, LEAST, _wrong(Rooms.Status.LastCall));
    }

    /// Members can fill the reopened room again. Everybody gets a whole new hour, and only the last ballots count.
    function test_lastCall_refilledByMembers() public {
        uint256 id = _room();
        _fillOver(id, 14 * M, 2 * M); // 151 million
        uint256 t = vm.getBlockTimestamp();
        vm.warp(t + 40 minutes);
        _leave(id, _wallet(0));
        _join(id, _wallet(10), 13 * M, true);
        _is(id, Rooms.Status.Gathering); // 149 million
        vm.warp(t + 2 hours);
        _join(id, _wallet(9), M, true);
        _is(id, Rooms.Status.LastCall);
        assertEq(rooms.getRoom(id).leaveUntil, t + 3 hours);
        _books(id, FULL, 10, 7 * CAP);
        assertTrue(_decide(id));
    }

    /// A room that fills near the end of the gathering has its last call after it. Reopened then, it is over.
    function test_lastCall_reopenedAfterTheGathering_isNotFull() public {
        uint256 id = _room();
        uint256 end = rooms.getRoom(id).gatherEnd;
        vm.warp(end - 10 minutes);
        _fill(id, 7);
        uint256 snap = vm.snapshotState();
        vm.warp(end - 1);
        _leave(id, _wallet(0));
        _is(id, Rooms.Status.Gathering); // one second to fill it again
        _join(id, _wallet(0), CAP, true);
        assertEq(rooms.getRoom(id).leaveUntil, end - 1 + 1 hours);
        vm.revertToState(snap);

        vm.warp(end);
        _is(id, Rooms.Status.LastCall);
        _leave(id, _wallet(0));
        _is(id, Rooms.Status.NotFull);
        _joinFails(id, _wallet(0), CAP, _wrong(Rooms.Status.NotFull));
        for (uint256 i = 1; i < 10; ++i) {
            _leave(id, _wallet(i));
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    // ---- creator seat ----

    /// 164 million of eleven wallets, like _fillOver, but the creator is missing.
    function _fillWithoutCreator() internal returns (uint256 id) {
        id = rooms.openRoom(address(plum), _terms(true));
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _join(id, _wallet(9), 14 * M, true);
        _join(id, _wallet(10), CAP, true);
        _is(id, Rooms.Status.Gathering);
    }

    function test_seat_fullTheMomentTheCreatorHasOnePercent() public {
        uint256 id = rooms.openRoom(address(plum), _terms(true));
        assertEq(rooms.getRoom(id).seat, 10 * M);
        _fill(id, 10);
        uint256 snap = vm.snapshotState();
        _join(id, dev, 10 * M - 1, true); // one unit short
        _is(id, Rooms.Status.Gathering);
        vm.revertToState(snap);

        _join(id, dev, 10 * M - LEAST, true);
        _is(id, Rooms.Status.Gathering);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _join(id, dev, LEAST, true);
        _is(id, Rooms.Status.LastCall);
        assertEq(rooms.getRoom(id).leaveUntil, vm.getBlockTimestamp() + 1 hours);
        _books(id, 160 * M, 11, 160 * M);
    }

    function test_seat_creatorThere_lastWalletFills() public {
        uint256 id = rooms.openRoom(address(plum), _terms(true));
        _join(id, dev, 10 * M, true);
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _is(id, Rooms.Status.Gathering); // 145 million
        _join(id, _wallet(9), 5 * M, true);
        _is(id, Rooms.Status.LastCall);
        vm.warp(rooms.getRoom(id).leaveUntil);
        _leaveFails(id, dev, _wrong(Rooms.Status.Deciding));
    }

    /// Full but for the creator: the others can change their ballots and leave, and only the creator can join.
    function test_seat_fullRoomWaitsForTheCreator() public {
        uint256 id = _fillWithoutCreator();
        _joinFails(id, _wallet(9), LEAST, WAITING); // a member below the cap
        _joinFails(id, _wallet(11), LEAST, WAITING);
        _change(id, _wallet(0), false);
        _leave(id, _wallet(9));
        _joinFails(id, _wallet(11), LEAST, WAITING); // still exactly full
        _leave(id, _wallet(10));
        _join(id, _wallet(11), LEAST, true); // below full everybody can join
        _join(id, _wallet(12), CAP, true);
        _joinFails(id, _wallet(13), LEAST, WAITING);
        _join(id, dev, LEAST, true);
        _joinFails(id, _wallet(13), LEAST, WAITING); // the creator came with less than the seat
        _join(id, dev, 10 * M - LEAST, true);
        _is(id, Rooms.Status.LastCall);
    }

    /// Without the creator the room is not full, however much is in it.
    function test_seat_creatorLeavesInTheLastCall_reopens() public {
        uint256 id = _fillWithoutCreator();
        _join(id, dev, 10 * M, true);
        _is(id, Rooms.Status.LastCall);
        _leave(id, _wallet(9)); // 160 million with the creator
        _is(id, Rooms.Status.LastCall);
        vm.expectEmit(address(rooms));
        emit Rooms.RoomReopened(id, FULL);
        _leave(id, dev);
        _is(id, Rooms.Status.Gathering);
        _joinFails(id, _wallet(9), LEAST, WAITING);
        vm.warp(vm.getBlockTimestamp() + 5 hours);
        _join(id, dev, 10 * M, false);
        _is(id, Rooms.Status.LastCall);
        assertEq(rooms.getRoom(id).leaveUntil, vm.getBlockTimestamp() + 1 hours);
    }

    /// In a 5% room the seat is the cap. A creator less than the least deposit below it has to start over.
    function test_seat_creatorJustBelowTheCap_addsTheRest() public {
        uint256 id = _open(500, 1 days, 1 hours, 1 days, true);
        Rooms.Room memory r = rooms.getRoom(id);
        assertEq(r.seat, r.cap);
        for (uint256 i; i < 10; ++i) {
            _join(id, _wallet(i), r.cap, true);
        }
        _join(id, dev, r.cap - 1, true);
        _joinFails(id, dev, r.least, BAD_AMOUNT);
        _join(id, dev, 1, true);
        _is(id, Rooms.Status.LastCall);
    }

    function test_seat_neverTaken_isNotFull() public {
        uint256 id = rooms.openRoom(address(plum), _terms(true));
        _fill(id, 10);
        vm.warp(rooms.getRoom(id).gatherEnd);
        _is(id, Rooms.Status.NotFull);
        _joinFails(id, dev, 10 * M, _wrong(Rooms.Status.NotFull));
        for (uint256 i; i < 10; ++i) {
            _leave(id, _wallet(i));
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    // ---- wallets that left, and the tally ----

    /// The tally contains a leaver until somebody settles. Each join and each change takes two of them off.
    function test_left_joinAndChangeSettleTwo() public {
        uint256 id = _room();
        for (uint256 i; i < 5; ++i) {
            _join(id, _wallet(100 + i), LEAST, i != 2);
        }
        for (uint256 i; i < 5; ++i) {
            _leave(id, _wallet(100 + i));
        }
        assertEq(rooms.unsettled(id), 5);
        _books(id, 0, 0, 4 * LEAST);
        _join(id, _wallet(0), CAP, true);
        assertEq(rooms.unsettled(id), 3);
        _books(id, CAP, 1, CAP + 2 * LEAST);
        _change(id, _wallet(0), false);
        assertEq(rooms.unsettled(id), 1);
        _books(id, CAP, 1, LEAST);
        _join(id, _wallet(1), CAP, true);
        assertEq(rooms.unsettled(id), 0);
        _books(id, 2 * CAP, 2, CAP);
    }

    function test_left_settleTakesTwenty() public {
        uint256 id = _room();
        _crowdLeaves(id, 25, 7);
        _books(id, FULL, 10, 7 * CAP + 25 * LEAST);
        vm.prank(eve);
        rooms.settle(id);
        assertEq(rooms.unsettled(id), 5);
        _books(id, FULL, 10, 7 * CAP + 5 * LEAST);
        vm.warp(rooms.getRoom(id).leaveUntil); // also while nobody can leave any more
        rooms.settle(id);
        assertEq(rooms.unsettled(id), 0);
        _books(id, FULL, 10, 7 * CAP);
        rooms.settle(id); // nothing left to do
        _books(id, FULL, 10, 7 * CAP);
        assertTrue(_decide(id));
    }

    function test_left_closeSettlesTwenty_refusesMore() public {
        uint256 id = _room();
        _crowdLeaves(id, 21, 7);
        vm.warp(rooms.decideAt(id));
        _closeFails(id, NOT_SETTLED);
        assertEq(rooms.unsettled(id), 21);
        rooms.settle(id);
        assertEq(rooms.unsettled(id), 1);
        rooms.close(id);
        assertEq(rooms.unsettled(id), 0);
        _books(id, FULL, 10, 7 * CAP);

        id = _room();
        _crowdLeaves(id, 20, 7);
        assertTrue(_decide(id));
        assertEq(rooms.unsettled(id), 0);
        _books(id, FULL, 10, 7 * CAP);
    }

    /// 104 of 164 million say lock and 14 of them leave: 90 of 150 is a no, 104 of 150 would have been a yes.
    function test_left_ballotOfALeaverDoesNotCount() public {
        uint256 id = _room();
        _fillOver(id, 14 * M, CAP);
        _leave(id, _wallet(9));
        _books(id, FULL, 10, 104 * M);
        assertFalse(_decide(id));
        _books(id, FULL, 10, 90 * M);
    }

    function test_left_onlyThoseWhoLeaveEarly() public {
        for (uint8 i = uint8(Rooms.Status.Unlocked); i <= uint8(Rooms.Status.NoAnswer); ++i) {
            uint256 id = _reach(Rooms.Status(i));
            _leave(id, _wallet(0));
            assertEq(rooms.unsettled(id), 0);
        }
    }

    // ---- wrong status, wrong wallet ----

    function test_everyFunctionInEveryStatus() public {
        for (uint8 i; i <= uint8(Rooms.Status.NoAnswer); ++i) {
            Rooms.Status s = Rooms.Status(i);
            uint256 id = _reach(s);
            bytes memory why = _wrong(s);
            if (s != Rooms.Status.Gathering) {
                _joinFails(id, _wallet(0), LEAST, why);
                _joinFails(id, _wallet(10), LEAST, why);
            }
            if (i == 0 || i > uint8(Rooms.Status.Deciding)) _changeFails(id, _wallet(0), why);
            else _change(id, _wallet(0), true);
            if (!_isExit(s)) _leaveFails(id, _wallet(0), why);
            if (s != Rooms.Status.Counting) {
                _closeFails(id, why);
                _answerFails(id, why);
            }
            rooms.settle(id); // never refused, and never changes a status
            _is(id, s);
        }
    }

    function test_strangers_areNotInTheRoom() public {
        for (uint8 i = 1; i <= uint8(Rooms.Status.NoAnswer); ++i) {
            Rooms.Status s = Rooms.Status(i);
            uint256 id = _reach(s);
            if (i <= uint8(Rooms.Status.Deciding)) _changeFails(id, eve, NOT_IN_ROOM);
            if (_isExit(s)) _leaveFails(id, eve, NOT_IN_ROOM);
        }
    }

    function test_takeOut_twice() public {
        for (uint8 i = 1; i <= uint8(Rooms.Status.NoAnswer); ++i) {
            if (!_isExit(Rooms.Status(i))) continue;
            uint256 id = _reach(Rooms.Status(i));
            uint64 left = rooms.getRoom(id).total - CAP;
            address a = _wallet(0);
            uint256 before = plum.balanceOf(a);
            vm.expectEmit(address(rooms));
            emit Rooms.TakenOut(id, a, CAP, i <= uint8(Rooms.Status.LastCall), left);
            _leave(id, a);
            assertEq(plum.balanceOf(a) - before, 15_000_000e18);
            _leaveFails(id, a, NOT_IN_ROOM);
            assertEq(rooms.getRoom(id).total, left);
        }
    }

    // ---- every second that matters ----

    function test_seconds_endOfTheGathering() public {
        uint256 id = _room();
        uint256 end = rooms.getRoom(id).gatherEnd;
        assertEq(end, vm.getBlockTimestamp() + 3 days);
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        vm.warp(end - 1);
        _is(id, Rooms.Status.Gathering);
        uint256 snap = vm.snapshotState();
        _join(id, _wallet(9), CAP, true); // fills in the last second and gets its whole last call
        assertEq(rooms.getRoom(id).leaveUntil, end - 1 + 1 hours);
        vm.warp(end);
        _is(id, Rooms.Status.LastCall);
        vm.revertToState(snap);

        _leave(id, _wallet(0));
        vm.warp(end);
        _is(id, Rooms.Status.NotFull);
        _joinFails(id, _wallet(9), CAP, _wrong(Rooms.Status.NotFull));
        _changeFails(id, _wallet(1), _wrong(Rooms.Status.NotFull));
        _leave(id, _wallet(1));
    }

    function test_seconds_endOfTheLastCall() public {
        uint256 id = _room();
        _fill(id, 7);
        uint256 end = rooms.getRoom(id).leaveUntil;
        assertEq(end, vm.getBlockTimestamp() + 1 hours);
        vm.warp(end - 1);
        _is(id, Rooms.Status.LastCall);
        uint256 snap = vm.snapshotState();
        _leave(id, _wallet(0));
        vm.revertToState(snap);
        vm.warp(end);
        _is(id, Rooms.Status.Deciding);
        _leaveFails(id, _wallet(0), _wrong(Rooms.Status.Deciding));
        _change(id, _wallet(0), false);
    }

    function test_seconds_endOfTheWindow() public {
        uint256 id = _room();
        _fill(id, 7);
        uint256 decideAt = rooms.decideAt(id);
        assertEq(decideAt, vm.getBlockTimestamp() + 13 hours);
        vm.warp(decideAt - 1);
        _is(id, Rooms.Status.Deciding);
        _closeFails(id, _wrong(Rooms.Status.Deciding));
        _change(id, _wallet(0), false);
        vm.warp(decideAt);
        _is(id, Rooms.Status.Counting);
        _changeFails(id, _wallet(0), _wrong(Rooms.Status.Counting));
        assertFalse(_decide(id)); // the ballot of the last second counted
    }

    function test_seconds_endOfTheAnswerWindow() public {
        uint256 id = _room();
        _fill(id, 7);
        uint256 end = rooms.decideAt(id) + 24 hours;
        vm.warp(end - 1);
        _is(id, Rooms.Status.Counting);
        rooms.close(id); // late, but in time
        (bool enough, bytes memory p) = decryptPublicWithSignatures(rooms.getRoom(id).enough);
        uint256 snap = vm.snapshotState();
        rooms.postAnswer(id, enough, p);
        _is(id, Rooms.Status.Locked);
        assertEq(rooms.unlockAt(id), end - 1 days + 7 days); // a late answer does not move the end
        vm.warp(end);
        _is(id, Rooms.Status.Locked);
        vm.revertToState(snap);

        vm.warp(end);
        _is(id, Rooms.Status.NoAnswer);
        vm.expectRevert(_wrong(Rooms.Status.NoAnswer));
        rooms.postAnswer(id, enough, p);
        for (uint256 i; i < 10; ++i) {
            _leave(id, _wallet(i));
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    function test_seconds_neverClosed_isNoAnswer() public {
        uint256 id = _room();
        _fill(id, 7);
        uint256 end = rooms.decideAt(id) + 24 hours;
        vm.warp(end - 1);
        _leaveFails(id, _wallet(0), _wrong(Rooms.Status.Counting));
        vm.warp(end);
        _closeFails(id, _wrong(Rooms.Status.NoAnswer));
        for (uint256 i; i < 10; ++i) {
            _leave(id, _wallet(i));
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    function test_seconds_endOfTheLock() public {
        uint256 id = _reach(Rooms.Status.Locked);
        uint256 end = rooms.decideAt(id) + 7 days;
        assertEq(rooms.unlockAt(id), end);
        vm.warp(end - 1);
        _leaveFails(id, _wallet(5), _wrong(Rooms.Status.Locked));
        vm.warp(end);
        _is(id, Rooms.Status.Unlocked);
        _leave(id, _wallet(5));
    }

    /// The shortest lock ends in the second in which the answer window ends.
    function test_seconds_oneDayLock_lastSecondAnswer() public {
        uint256 id = _open(1000, 1 days, 1 hours, 1 days, false);
        _fill(id, 10);
        uint256 end = rooms.decideAt(id) + 24 hours;
        vm.warp(end - 1);
        rooms.close(id);
        (bool enough, bytes memory p) = decryptPublicWithSignatures(rooms.getRoom(id).enough);
        rooms.postAnswer(id, enough, p);
        _is(id, Rooms.Status.Locked);
        vm.warp(end);
        _is(id, Rooms.Status.Unlocked);
    }

    // ---- the answer ----

    function test_close_twice_andAnswerOnce() public {
        uint256 id = _reach(Rooms.Status.Counting);
        _answerFails(id, abi.encodeWithSelector(Rooms.NotCounting.selector));
        rooms.close(id);
        _is(id, Rooms.Status.Counting);
        _closeFails(id, abi.encodeWithSelector(Rooms.AlreadyCounting.selector));
        _leaveFails(id, _wallet(0), _wrong(Rooms.Status.Counting));
        (bool enough, bytes memory p) = decryptPublicWithSignatures(rooms.getRoom(id).enough);
        vm.expectEmit(address(rooms));
        emit Rooms.Answered(id, true);
        rooms.postAnswer(id, enough, p);
        vm.expectRevert(_wrong(Rooms.Status.Locked));
        rooms.postAnswer(id, enough, p);
        _closeFails(id, _wrong(Rooms.Status.Locked));
    }

    function test_answer_flipped_refused() public {
        for (uint256 yes = 6; yes <= 7; ++yes) {
            uint256 id = _room();
            _fill(id, yes);
            vm.warp(rooms.decideAt(id));
            rooms.close(id);
            (bool enough, bytes memory p) = decryptPublicWithSignatures(rooms.getRoom(id).enough);
            assertEq(enough, yes == 7);
            vm.expectPartialRevert(IHostErrors.KMSInvalidSigner.selector);
            rooms.postAnswer(id, !enough, p);
            vm.expectRevert();
            rooms.postAnswer(id, enough, "");
            _is(id, Rooms.Status.Counting);
            rooms.postAnswer(id, enough, p);
            _is(id, enough ? Rooms.Status.Locked : Rooms.Status.NotEnough);
        }
    }

    function test_answer_forAnotherRoom_refused() public {
        uint256 a = _room();
        uint256 b = _room();
        uint256 c = _room();
        _fill(a, 7);
        _fill(b, 6);
        _fill(c, 7);
        vm.warp(rooms.decideAt(a));
        rooms.close(a);
        rooms.close(b);
        rooms.close(c);
        (bool enough, bytes memory p) = decryptPublicWithSignatures(rooms.getRoom(a).enough);
        assertTrue(enough);
        vm.expectPartialRevert(IHostErrors.KMSInvalidSigner.selector);
        rooms.postAnswer(b, true, p);
        vm.expectPartialRevert(IHostErrors.KMSInvalidSigner.selector);
        rooms.postAnswer(c, true, p); // refused even where it would be true
        rooms.postAnswer(a, true, p);
        _is(a, Rooms.Status.Locked);
        _is(b, Rooms.Status.Counting);
        _is(c, Rooms.Status.Counting);
    }

    function testFuzz_needed_isTwoThirdsRoundedUp(uint64 total) public view {
        uint256 n = rooms.needed(total);
        assertGe(n * 3, uint256(total) * 2);
        if (total > 0) assertLt((n - 1) * 3, uint256(total) * 2);
        assertLe(n, total);
    }

    function test_needed_smallAndLargest() public view {
        uint64[7] memory want = [uint64(0), 1, 2, 2, 3, 4, 4];
        for (uint64 i; i < 7; ++i) {
            assertEq(rooms.needed(i), want[i]);
        }
        assertEq(rooms.needed(FULL), 100 * M);
        assertEq(rooms.needed(type(uint64).max), 12_297_829_382_473_034_410);
    }

    /// 99,999,999.999999 of exactly 150,000,000 is a no. The test at the top has the one unit more.
    function test_answer_oneUnitShort_isNo() public {
        uint256 id = _room();
        for (uint256 i; i < 6; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _join(id, _wallet(6), 10 * M - 1, true);
        for (uint256 i = 7; i < 10; ++i) {
            _join(id, _wallet(i), CAP, false);
        }
        _join(id, _wallet(10), 5 * M + 1, false);
        _books(id, FULL, 11, 100 * M - 1);
        assertFalse(_decide(id));
    }

    /// Supplies where the goal, the cap and two thirds are no whole numbers. The public bit is always the true one.
    function testFuzz_oddSupply_answerIsTheTruth(uint256 supply, uint16 ballots, uint256 seed) public {
        _supply(bound(supply, 19_981, type(uint64).max));
        uint256 id = _open(500, 1 days, 1 hours, 1 days, false);
        uint64 cap = rooms.getRoom(id).cap;
        uint256 yes;
        uint256 n;
        for (; n < 12 && rooms.decideAt(id) == 0; ++n) {
            bool lock = ballots >> n & 1 == 1;
            uint64 units = cap - uint64(uint256(keccak256(abi.encode(seed, n))) % (cap / 8));
            _join(id, _wallet(n), units, lock);
            if (lock) yes += units;
        }
        uint256 total = rooms.getRoom(id).total;
        assertEq(plaintextOf(rooms.getRoom(id).tally), yes);
        assertEq(_decide(id), yes * 3 >= total * 2);
        vm.warp(rooms.unlockAt(id));
        for (uint256 i; i < n; ++i) {
            _leave(id, _wallet(i));
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
    }

    /// A goal of 1,001 units: full at 1,502, where two thirds are 1,001.33 and 1,002 are needed.
    function test_oddGoal_exactNumbers() public {
        _supply(10_010);
        uint256 id = _open(1000, 1 days, 1 hours, 1 days, false);
        Rooms.Room memory r = rooms.getRoom(id);
        assertEq(r.goal, 1001);
        assertEq(r.full, 1502);
        assertEq(r.cap, 151);
        assertEq(r.least, 1);
        for (uint256 i; i < 9; ++i) {
            _join(id, _wallet(i), 151, i < 6); // 906 of 1,359
        }
        _join(id, _wallet(9), 96, true);
        _join(id, _wallet(10), 46, false);
        _is(id, Rooms.Status.Gathering); // one unit short
        uint256 snap = vm.snapshotState();
        _join(id, _wallet(11), 1, false);
        _books(id, 1502, 12, 1002);
        assertTrue(_decide(id));
        vm.revertToState(snap);

        _leave(id, _wallet(9));
        _join(id, _wallet(9), 95, true);
        _join(id, _wallet(11), 2, false);
        _books(id, 1502, 12, 1001);
        assertFalse(_decide(id));
    }

    // ---- when Zama does not work ----

    function _pause(bool on) internal {
        IAclAdmin acl = IAclAdmin(address(_acl()));
        vm.startPrank(acl.owner());
        on ? acl.pause() : acl.unpause();
        vm.stopPrank();
    }

    function _deny(bool on) internal {
        IAclAdmin acl = IAclAdmin(address(_acl()));
        vm.startPrank(acl.owner());
        on ? acl.blockAccount(address(rooms)) : acl.unblockAccount(address(rooms));
        vm.stopPrank();
    }

    /// Zama paused, this contract on the deny list, or no Zama at all.
    function test_zamaDown_everyWayOutWorks() public {
        for (uint8 i = 1; i <= uint8(Rooms.Status.NoAnswer); ++i) {
            if (!_isExit(Rooms.Status(i))) continue;
            uint256 id = _reach(Rooms.Status(i));
            uint256 before = plum.balanceOf(_wallet(0));
            uint256 snap = vm.snapshotState();
            for (uint256 how; how < 3; ++how) {
                if (how == 0) _pause(true);
                if (how == 1) _deny(true);
                if (how == 2) {
                    vm.etch(getCoprocessorConfig(address(rooms)).CoprocessorAddress, hex"fe");
                    vm.etch(address(_acl()), hex"fe");
                }
                _leave(id, _wallet(0));
                assertEq(plum.balanceOf(_wallet(0)) - before, 15_000_000e18);
                vm.revertToState(snap);
            }
        }
    }

    /// Ballots and the count wait until Zama is back. Who left meanwhile is taken off the tally as always.
    function test_zamaDown_theRestGoesOnLater() public {
        uint256 id = _room();
        _fillOver(id, 14 * M, CAP);
        _pause(true);
        _leave(id, _wallet(9));
        bytes memory paused = abi.encodeWithSelector(IAclAdmin.EnforcedPause.selector);
        _changeFails(id, _wallet(0), paused);
        vm.expectRevert(paused);
        rooms.settle(id);
        _pause(false);

        _deny(true);
        bytes memory denied = abi.encodeWithSelector(IAclAdmin.SenderDenied.selector, address(rooms));
        _changeFails(id, _wallet(0), denied);
        vm.warp(rooms.decideAt(id));
        _closeFails(id, denied);
        _deny(false);

        assertFalse(_decide(id));
        _books(id, FULL, 10, 90 * M);
    }

    // ---- costs: name, HCU of the transaction, HCU depth, gas ----

    /// Calls and prints. The cheats that encrypt and decrypt leave gas metering off, so it is switched on first.
    function _measure(string memory name, address who, bytes memory data) internal {
        vm.resumeGasMetering();
        vm.prank(who);
        (bool ok,) = address(rooms).call(data);
        require(ok, name);
        _report(name);
    }

    function _measureJoin(string memory name, uint256 id, address who, uint64 units) internal {
        plum.mint(who, uint256(units) * 1e12);
        vm.prank(who);
        plum.approve(address(rooms), type(uint256).max);
        (externalEbool h, bytes memory p) = _ballot(who, true);
        _measure(name, who, abi.encodeCall(Rooms.join, (id, units, h, p)));
    }

    /// For calls without encrypted operations, where lastHCU would show the call before.
    function _measureGas(string memory name, address who, bytes memory data) internal {
        vm.resumeGasMetering();
        vm.prank(who);
        (bool ok,) = address(rooms).call(data);
        require(ok, name);
        console2.log(name, "no HCU", vm.lastCallGas().gasTotalUsed);
    }

    function test_costs_oneRoom() public {
        uint256 id = _room();
        bytes memory takeOut = abi.encodeCall(Rooms.takeOut, (id));
        _measureJoin("join, first in the room", id, _wallet(0), CAP);
        _measureJoin("join, first of a wallet", id, _wallet(1), CAP - LEAST);
        _measureJoin("join, again", id, _wallet(1), LEAST);
        (externalEbool h, bytes memory p) = _ballot(_wallet(1), false);
        _measure("changeBallot", _wallet(1), abi.encodeCall(Rooms.changeBallot, (id, h, p)));
        _join(id, _wallet(2), CAP, true);
        _join(id, _wallet(3), CAP, true);
        _measureGas("takeOut, early", _wallet(0), takeOut);
        _leave(id, _wallet(1));
        _measureJoin("join, with two leavers to settle", id, _wallet(4), CAP - LEAST);
        _leave(id, _wallet(2));
        _leave(id, _wallet(3));
        _measureJoin("join, again, with two leavers to settle", id, _wallet(4), LEAST);
        for (uint256 i = 5; i < 13; ++i) {
            _join(id, _wallet(i), CAP, true);
        }
        _measureJoin("join, fills the room", id, _wallet(13), CAP);
        uint256 snap = vm.snapshotState();
        _measureGas("takeOut, reopens the room", _wallet(13), takeOut);
        vm.revertToState(snap);
        vm.warp(rooms.decideAt(id));
        _measure("close", eve, abi.encodeCall(Rooms.close, (id)));
        bool enough;
        (enough, p) = decryptPublicWithSignatures(rooms.getRoom(id).enough);
        _measureGas("postAnswer", eve, abi.encodeCall(Rooms.postAnswer, (id, enough, p)));
        vm.warp(rooms.unlockAt(id));
        _measureGas("takeOut, at the end", _wallet(4), takeOut);
    }

    function test_costs_twentyLeavers() public {
        uint256 id = _room();
        _crowdLeaves(id, 20, 7);
        uint256 snap = vm.snapshotState();
        _measure("settle, 20 leavers", eve, abi.encodeCall(Rooms.settle, (id)));
        vm.revertToState(snap);
        vm.warp(rooms.decideAt(id));
        _measure("close, 20 leavers", eve, abi.encodeCall(Rooms.close, (id)));
    }
}
