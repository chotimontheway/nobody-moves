// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {Rooms} from "../src/Rooms.sol";
import {Base} from "./Base.sol";

/// Random wallets do random things in two rooms of one token at once. A plain model says which calls must work
/// and what the books must show. After every step the contract is compared with the model.
contract RoomsAccountingTest is Base {
    uint256 internal constant WALLETS = 13; // the last one is the token's creator
    uint256 internal constant ROOMS = 2;
    uint256 internal constant STEPS = 80;

    struct Model {
        uint256 id;
        uint256 gatherEnd;
        uint256 leaveUntil;
        uint256 window;
        uint256 lock;
        bool practice;
        uint64 full;
        uint64 cap;
        uint64 least;
        uint64 seat;
        bool closed;
        uint8 answer; // 0 none, 1 lock, 2 no
        uint64[WALLETS] units;
        bool[WALLETS] says;
        uint64[] left; // what each leaver still adds to the tally
    }

    Model[ROOMS] internal model;
    uint256[WALLETS] internal given; // tokens ever minted to the wallet
    uint256 internal rnd;
    uint256[10] internal ends; // how often a room ended in each status
    uint256 internal reopened;
    uint256 internal worked;
    uint256 internal refused;

    address[WALLETS] internal who_;

    function setUp() public override {
        super.setUp();
        for (uint256 w; w < WALLETS; ++w) {
            who_[w] = w == WALLETS - 1 ? dev : _wallet(w);
        }
    }

    function _who(uint256 w) internal view returns (address) {
        return who_[w];
    }

    function _rand(uint256 n) internal returns (uint256) {
        rnd = uint256(keccak256(abi.encode(rnd)));
        return rnd % n;
    }

    /// Any two of the four kinds: default, short, practice, with a creator seat.
    function _openAll() internal {
        delete model;
        for (uint256 k; k < ROOMS; ++k) {
            uint256 kind = _rand(5);
            uint256 id;
            if (kind == 0) id = _room();
            else if (kind == 1) id = rooms.openRoom(address(plum), Rooms.Terms(500, 1 days, 1 hours, 1 days, false));
            else if (kind == 2) id = rooms.openPracticeRoom(address(plum));
            else id = rooms.openRoom(address(plum), _terms(true));
            Rooms.Room memory r = rooms.getRoom(id);
            Model storage m = model[k];
            (m.id, m.gatherEnd, m.window, m.lock, m.practice) = (id, r.gatherEnd, r.window, r.lock, r.practice);
            (m.full, m.cap, m.least, m.seat) = (r.full, r.cap, r.least, r.seat);
        }
    }

    // ---- the model ----

    /// `votes` is what the members' ballots say, `tally` also has the leavers that nobody settled yet.
    function _sums(Model storage m) internal view returns (uint64 total, uint64 votes, uint64 tally, uint32 members) {
        for (uint256 w; w < WALLETS; ++w) {
            total += m.units[w];
            if (m.says[w]) votes += m.units[w];
            if (m.units[w] > 0) ++members;
        }
        tally = votes;
        for (uint256 i; i < m.left.length; ++i) {
            tally += m.left[i];
        }
    }

    function _full(Model storage m) internal view returns (bool) {
        (uint64 total,,,) = _sums(m);
        return total >= m.full && m.units[WALLETS - 1] >= m.seat;
    }

    function _status(Model storage m) internal view returns (Rooms.Status) {
        uint256 t = vm.getBlockTimestamp();
        if (m.leaveUntil == 0) return t < m.gatherEnd ? Rooms.Status.Gathering : Rooms.Status.NotFull;
        if (t < m.leaveUntil) return Rooms.Status.LastCall;
        uint256 decideAt = m.leaveUntil + m.window;
        if (t < decideAt) return Rooms.Status.Deciding;
        if (m.answer == 1) return t < decideAt + m.lock ? Rooms.Status.Locked : Rooms.Status.Unlocked;
        if (m.answer == 2) return Rooms.Status.NotEnough;
        return t < decideAt + (m.practice ? 5 minutes : 1 days) ? Rooms.Status.Counting : Rooms.Status.NoAnswer;
    }

    /// Takes up to `most` leavers off, the last one first.
    function _settled(Model storage m, uint256 most) internal {
        for (; most > 0 && m.left.length > 0; --most) {
            m.left.pop();
        }
    }

    /// A value that was never written is 0.
    function _plain(euint64 v) internal returns (uint64) {
        return euint64.unwrap(v) == 0 ? 0 : plaintextOf(v);
    }

    function _compare() internal {
        uint256 held;
        uint256[WALLETS] memory inside;
        for (uint256 k; k < ROOMS; ++k) {
            Model storage m = model[k];
            (uint64 total,, uint64 tally, uint32 members) = _sums(m);
            Rooms.Room memory r = rooms.getRoom(m.id);
            held += r.total;
            assertEq(uint8(rooms.statusOf(m.id)), uint8(_status(m)), "status");
            assertEq(r.total, total, "total is the sum of the members");
            assertEq(r.members, members, "members");
            assertEq(r.leaveUntil, m.leaveUntil, "leaveUntil");
            assertEq(rooms.unsettled(m.id), m.left.length, "unsettled");
            // once the room is over nobody needs the tally, and takeOut leaves it alone
            if (_status(m) <= Rooms.Status.Locked) assertEq(_plain(r.tally), tally, "tally");
            for (uint256 w; w < WALLETS; ++w) {
                Rooms.Member memory x = rooms.getMember(m.id, _who(w));
                inside[w] += x.units;
                assertEq(x.units, m.units[w], "units");
                assertEq(_plain(x.counted), m.says[w] ? m.units[w] : 0, "counted");
            }
        }
        assertEq(plum.balanceOf(address(rooms)), held * 1e12, "the contract holds the sum of the rooms");
        for (uint256 w; w < WALLETS; ++w) {
            assertEq(plum.balanceOf(_who(w)) + inside[w] * 1e12, given[w], "no token is lost or made");
        }
    }

    // ---- the actions ----

    function _call(address who, bytes memory data, bool expected) internal {
        vm.prank(who);
        (bool ok,) = address(rooms).call(data);
        assertEq(ok, expected, "the model and the contract disagree");
        expected ? ++worked : ++refused;
    }

    function _amount(Model storage m, uint256 w) internal returns (uint64) {
        uint64 left = m.cap - m.units[w];
        uint256 dice = _rand(12);
        if (dice == 0) return m.least - 1;
        if (dice == 1) return m.least;
        if (dice == 2) return left + 1;
        if (dice < 10) return left;
        return m.least + uint64(_rand(m.cap - m.least + 1));
    }

    function _doJoin(Model storage m, uint256 w) internal {
        uint64 units = _amount(m, w);
        bool lock = _rand(5) < 2 + m.id % 4; // some rooms want it more than others
        address who = _who(w);
        plum.mint(who, uint256(units) * 1e12);
        given[w] += uint256(units) * 1e12;
        vm.prank(who);
        plum.approve(address(rooms), type(uint256).max);
        (externalEbool h, bytes memory p) = _ballot(who, lock);
        (uint64 total,,,) = _sums(m);
        uint64 space = m.cap - m.units[w];
        bool ok = _status(m) == Rooms.Status.Gathering && units != 0 && units <= space && (units >= m.least || units == space)
            && (total < m.full || who == dev);
        _call(who, abi.encodeCall(Rooms.join, (m.id, units, h, p)), ok);
        if (!ok) return;
        _settled(m, 2);
        m.units[w] += units;
        m.says[w] = lock;
        if (_full(m)) m.leaveUntil = vm.getBlockTimestamp() + (m.practice ? 30 seconds : 1 hours);
    }

    function _doChange(Model storage m, uint256 w) internal {
        bool lock = _rand(2) == 0;
        address who = _who(w);
        (externalEbool h, bytes memory p) = _ballot(who, lock);
        bool ok = _status(m) <= Rooms.Status.Deciding && m.units[w] > 0;
        _call(who, abi.encodeCall(Rooms.changeBallot, (m.id, h, p)), ok);
        if (!ok) return;
        _settled(m, 2);
        m.says[w] = lock;
    }

    function _doTakeOut(Model storage m, uint256 w) internal {
        Rooms.Status s = _status(m);
        bool early = s == Rooms.Status.Gathering || s == Rooms.Status.LastCall;
        bool ok = (early || s >= Rooms.Status.Unlocked) && m.units[w] > 0;
        _call(_who(w), abi.encodeCall(Rooms.takeOut, (m.id)), ok);
        if (!ok) return;
        if (early) m.left.push(m.says[w] ? m.units[w] : 0);
        (m.units[w], m.says[w]) = (0, false);
        if (s == Rooms.Status.LastCall && !_full(m)) {
            m.leaveUntil = 0;
            ++reopened;
        }
    }

    function _doSettle(Model storage m) internal {
        _call(eve, abi.encodeCall(Rooms.settle, (m.id)), true);
        _settled(m, 20);
    }

    function _doClose(Model storage m) internal {
        bool ok = _status(m) == Rooms.Status.Counting && !m.closed && m.left.length <= 20;
        _call(eve, abi.encodeCall(Rooms.close, (m.id)), ok);
        if (!ok) return;
        m.closed = true;
        _settled(m, 20);
        (, uint64 votes,,) = _sums(m);
        assertEq(_plain(rooms.getRoom(m.id).tally), votes, "the settled tally is what the members said");
    }

    function _doAnswer(Model storage m) internal {
        if (!m.closed) return _call(eve, abi.encodeCall(Rooms.postAnswer, (m.id, true, "")), false);
        (bool enough, bytes memory p) = decryptPublicWithSignatures(rooms.getRoom(m.id).enough);
        bool ok = _status(m) == Rooms.Status.Counting;
        if (ok) {
            (uint64 total, uint64 votes,,) = _sums(m);
            assertEq(enough, uint256(votes) * 3 >= uint256(total) * 2, "the public bit is the truth");
        }
        _call(eve, abi.encodeCall(Rooms.postAnswer, (m.id, enough, p)), ok);
        if (ok) m.answer = enough ? 1 : 2;
    }

    /// Short waits while the rooms fill, longer ones later.
    function _doWait(bool longer) internal {
        uint24[6] memory t = [uint24(1), 10, 40, 5 minutes, 40 minutes, 5 hours];
        vm.warp(vm.getBlockTimestamp() + t[_rand(longer ? 6 : 3)]);
    }

    function _step(bool late) internal {
        Model storage m = model[_rand(ROOMS)];
        uint256 w = _rand(WALLETS);
        uint256 dice = _rand(100);
        if (dice < 66) {
            // mostly somebody new, so that the rooms fill up
            if (_rand(4) != 0) {
                for (uint256 i; i < WALLETS && m.units[w] > 0; ++i) {
                    w = (w + 1) % WALLETS;
                }
            }
            _doJoin(m, w);
        } else if (dice < 75) {
            _doChange(m, w);
        } else if (dice < 80) {
            _doTakeOut(m, w);
        } else if (dice < 83) {
            for (uint256 i; i < 5; ++i) {
                _doTakeOut(m, (w + i) % WALLETS); // several in a row
            }
        } else if (dice < 85) {
            _doSettle(m);
        } else if (dice < 88) {
            _doClose(m);
        } else if (dice < 91) {
            _doAnswer(m);
        } else {
            _doWait(late);
        }
    }

    /// After the random part some rooms are helped to their answer, then time runs out for all of them.
    function _play(uint256 seed) internal {
        rnd = seed;
        _openAll();
        for (uint256 i; i < STEPS; ++i) {
            _step(i > STEPS / 2);
            _compare();
        }
        for (uint256 k; k < ROOMS; ++k) {
            Model storage m = model[k];
            if (_rand(3) == 0) continue;
            if (m.leaveUntil != 0 && _status(m) < Rooms.Status.Counting) vm.warp(m.leaveUntil + m.window);
            if (_status(m) == Rooms.Status.Counting) {
                if (!m.closed) _doClose(m);
                _doAnswer(m);
            }
        }
        _compare();
        vm.warp(vm.getBlockTimestamp() + 30 days);
        _compare();
        for (uint256 k; k < ROOMS; ++k) {
            ++ends[uint8(_status(model[k]))];
            for (uint256 i; i < WALLETS; ++i) {
                uint256 w = (i + seed % WALLETS) % WALLETS;
                _doTakeOut(model[k], w);
                _doTakeOut(model[k], w); // nothing is left for a second time
            }
            _compare();
            assertEq(rooms.getRoom(model[k].id).total, 0);
            assertEq(rooms.getRoom(model[k].id).members, 0);
        }
        assertEq(plum.balanceOf(address(rooms)), 0, "everybody has everything back");
        for (uint256 w; w < WALLETS; ++w) {
            assertEq(plum.balanceOf(_who(w)), given[w]);
        }
    }

    function testFuzz_books_neverDiffer(uint256 seed) public {
        _play(seed);
    }

    /// Shows that the random play is no empty test: all four ends are reached, and most calls work.
    function test_books_playReachesEveryEnd() public {
        for (uint256 s; s < 12; ++s) {
            _play(s);
        }
        emit log_named_uint("rooms unlocked", ends[uint8(Rooms.Status.Unlocked)]);
        emit log_named_uint("rooms not enough", ends[uint8(Rooms.Status.NotEnough)]);
        emit log_named_uint("rooms not full", ends[uint8(Rooms.Status.NotFull)]);
        emit log_named_uint("rooms no answer", ends[uint8(Rooms.Status.NoAnswer)]);
        emit log_named_uint("last calls that ended in a reopened room", reopened);
        emit log_named_uint("calls that worked", worked);
        emit log_named_uint("calls refused", refused);
        for (uint256 i = uint8(Rooms.Status.Unlocked); i < 10; ++i) {
            assertGt(ends[i], 0);
        }
        assertGt(reopened, 0);
    }

    /// Two rooms of one token with the same wallets: what happens in one never shows in the other.
    function test_twoRooms_neverMix() public {
        uint256 a = _room();
        uint256 b = _room();
        _fill(a, 10);
        for (uint256 i; i < 5; ++i) {
            _join(b, _wallet(i), 15 * M, i == 0);
        }
        vm.warp(rooms.getRoom(a).leaveUntil);
        vm.prank(_wallet(0)); // out of b while a holds the same wallet
        rooms.takeOut(b);
        assertEq(plum.balanceOf(_wallet(0)), 15_000_000e18);
        assertEq(rooms.getMember(a, _wallet(0)).units, 15 * M);
        assertEq(rooms.unsettled(a), 0);
        assertEq(rooms.unsettled(b), 1);
        _change(a, _wallet(1), true);
        assertEq(rooms.unsettled(b), 1);
        _change(b, _wallet(1), true);
        assertEq(plaintextOf(rooms.getRoom(a).tally), 150 * M);
        assertEq(plaintextOf(rooms.getRoom(b).tally), 15 * M);

        assertTrue(_decide(a));
        _is(b, Rooms.Status.Gathering);
        vm.warp(rooms.getRoom(b).gatherEnd);
        _is(a, Rooms.Status.Locked);
        for (uint256 i = 1; i < 5; ++i) {
            vm.prank(_wallet(i));
            rooms.takeOut(b); // b pays its members out of its own tokens
        }
        assertEq(rooms.getRoom(b).total, 0);
        assertEq(rooms.getRoom(a).total, 150 * M);
        assertEq(plum.balanceOf(address(rooms)), 150_000_000e18);
    }
}
