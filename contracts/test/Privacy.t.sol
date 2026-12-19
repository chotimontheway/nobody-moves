// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaBscConfig, ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {FHE, ebool, euint64, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {FheType} from "@fhevm/solidity/lib/FheType.sol";
import {IACL, IFHEVMExecutor} from "@fhevm/solidity/lib/Impl.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/console2.sol";
import {IMarket} from "../src/interfaces/IMarket.sol";
import {Rooms} from "../src/Rooms.sol";
import {Base, IAcl} from "./Base.sol";

/// One public story is played many times with different ballots. Everything an outsider can see (every event of every
/// contract, Zama's included, every return value, revert, getter and storage slot) must come out the same.
contract PrivacyTest is Base {
    /// One bit for each person. `first` and `mid` are ballots that are replaced later, `last` is what counts.
    struct Ballots {
        uint256 first;
        uint256 mid;
        uint256 last;
    }

    bytes32 constant VERIFY_INPUT = keccak256("VerifyInput(address,bytes32,address,bytes,uint8,bytes32)");
    uint256 constant ID = 1;
    uint256 constant PEOPLE = 13; // the first nine are at the cap, the tenth is one unit below it
    uint256 constant SMALL = 10;
    uint256 constant VISITOR = 11; // leaves during the last call for good
    uint256 constant CREATOR = 12; // of the token, with a seat
    uint256 constant ALL = (1 << PEOPLE) - 1;
    bytes NO_PROOF = abi.encodePacked(Rooms.NoProof.selector);

    bytes32[] seen; // all that an outsider saw, word by word, each handle replaced by the number of its first use
    bytes32[] handles;
    mapping(bytes32 handle => uint256) number;
    address[PEOPLE] people;
    uint64[PEOPLE] units;
    address opener = makeAddr("opener");
    address keeper = makeAddr("keeper"); // closes the room and posts the answer
    uint256 refused;
    uint256 beforeAnswer; // length of `seen` just before the answer was posted
    IAcl acl;
    bool loud;

    function setUp() public override {
        super.setUp();
        acl = _acl();
        // Without the visitor 165,000,000 tokens and one unit, which is no multiple of 3.
        for (uint256 i; i < 9; ++i) units[i] = 15 * M;
        units[9] = 15 * M - 1;
        units[SMALL] = 5 * M + 1;
        units[VISITOR] = M;
        units[CREATOR] = 10 * M + 1;
        for (uint256 i; i < PEOPLE; ++i) {
            people[i] = i == CREATOR ? dev : _wallet(i);
            plum.mint(people[i], 30_000_000e18);
            vm.prank(people[i]);
            plum.approve(address(rooms), type(uint256).max);
        }
    }

    // ---- same answer, same trace ----

    function test_yes_looksTheSameWhoeverSaidLock() public {
        Ballots[] memory b = new Ballots[](5);
        b[0] = Ballots(ALL, ALL, ALL); // everybody, always
        b[1] = Ballots(0x0000, 0x0b80, 0x047f); // 110,000,000 tokens and one unit: exactly enough
        b[2] = Ballots(ALL, 0x0000, 0x1ff8);
        b[3] = Ballots(0x15aa, 0x0a55, 0x1bc7);
        b[4] = Ballots(0x0000, 0x0000, 0x1fbf);
        assertEq(_lockUnits(b[1].last), rooms.needed(_total()));
        _allTheSame(b, true);
    }

    function test_no_looksTheSameFromZeroToOneUnitShort() public {
        Ballots[] memory b = new Ballots[](4);
        b[0] = Ballots(0x0000, 0x0000, 0x0000); // nobody, ever
        b[1] = Ballots(ALL, 0x19c0, 0x063f); // 110,000,000 tokens: one unit short
        b[2] = Ballots(ALL, ALL, 0x0000); // everybody changed their mind
        b[3] = Ballots(0x1333, 0x0ccc, 0x19c0);
        assertEq(_lockUnits(b[1].last), rooms.needed(_total()) - 1);
        _allTheSame(b, false);
    }

    /// Ten equal wallets, the fewest that can fill a room. No: nobody said lock, or one vote was missing.
    function test_no_oneVoteShortLooksLikeZeroVotes() public {
        uint256 snapshot = vm.snapshotState();
        bytes32[] memory none = _smallStory(0);
        vm.revertToState(snapshot);
        _same(none, _smallStory(6));
        vm.revertToState(snapshot);
        bytes32[] memory enough = _smallStory(7);
        assertEq(uint8(rooms.getRoom(ID).answer), uint8(Rooms.Answer.Lock));
        assertNotEq(keccak256(abi.encode(none)), keccak256(abi.encode(enough)));
    }

    /// The recorder must be able to see a difference, or the tests above would prove nothing.
    /// And the posted answer is the first thing that differs: one unit decides, nothing earlier gives it away.
    function test_theRecorderSeesADifferentAnswer_andNothingBeforeIt() public {
        uint256 snapshot = vm.snapshotState();
        bytes32[] memory yes = _story(Ballots(0x0000, 0x0b80, 0x047f), true);
        uint256 mark = beforeAnswer;
        vm.revertToState(snapshot);
        bytes32[] memory no = _story(Ballots(ALL, 0x19c0, 0x063f), false);
        assertEq(mark, beforeAnswer);
        uint256 at = _firstDifference(yes, no);
        assertGe(at, mark);
        assertLt(at, mark + 40); // inside the transaction that posted it
    }

    function test_costOfEachStep() public {
        loud = true;
        _story(Ballots(0x15aa, 0x0a55, 0x1bc7), true);
    }

    // ---- nobody can read or reuse a ballot ----

    /// The story checks every handle for `isAllowed`. Here the same is tried for real.
    function test_nobodyCanPublishABallotOrTheTally() public {
        uint256 id = _room();
        _fill(id, 7);
        address member = _wallet(0);
        bytes32[2] memory secret =
            [euint64.unwrap(rooms.getMember(id, member).counted), euint64.unwrap(rooms.getRoom(id).tally)];
        address[4] memory who = [member, _wallet(1), eve, dev];
        for (uint256 i; i < who.length; ++i) {
            for (uint256 j; j < secret.length; ++j) {
                bytes32[] memory list = new bytes32[](1);
                list[0] = secret[j];
                vm.prank(who[i]);
                vm.expectRevert(abi.encodeWithSignature("SenderNotAllowed(address)", who[i]));
                acl.allowForDecryption(list);
                assertFalse(acl.isAllowedForDecryption(secret[j]));
            }
        }
    }

    function test_aBallotOfSomebodyElseCannotBeReused() public {
        uint256 closed = _room();
        _fill(closed, 7);
        assertTrue(_decide(closed));
        uint256 id = _room();

        address nam = people[0];
        (externalEbool h, bytes memory p) = _ballot(nam, true);
        vm.prank(nam);
        rooms.join(id, M, h, p);

        address[2] memory thieves = [eve, address(_smartWallet())];
        _fund(eve);
        for (uint256 i; i < 2; ++i) {
            address thief = thieves[i];
            _refuseAll(id, closed, thief, h, p);
            (externalEbool own, bytes memory ownProof) = _ballot(thief, false);
            _send(thief, abi.encodeCall(rooms.join, (id, M, own, ownProof)), ""); // the own ballot is fine
            _refuseAll(id, closed, thief, h, p);
        }
        assertEq(plaintextOf(rooms.getRoom(id).tally), M); // only nam's ballot says lock
    }

    /// A contract can make encrypted values whose content it can publish. None of them is a ballot, because a ballot
    /// needs a proof, and that only comes from encrypting it outside, for this wallet and for Rooms.
    function test_aContractCannotVoteWithAValueItMadeItself() public {
        uint256 id = _room();
        SmartWallet wallet = _smartWallet();
        externalEbool[4] memory made = wallet.makePublicValues();
        for (uint256 i; i < 3; ++i) {
            assertTrue(acl.isAllowed(externalEbool.unwrap(made[i]), address(rooms)));
            assertTrue(acl.isAllowedForDecryption(externalEbool.unwrap(made[i])));
        }
        // The second time the wallet is in the room, so changing the ballot is tried as well.
        for (uint256 round; round < 2; ++round) {
            (externalEbool h, bytes memory p) = _ballot(address(wallet), true);
            _refuse(id, address(wallet), h, "", NO_PROOF);
            for (uint256 i; i < 4; ++i) {
                _refuse(id, address(wallet), made[i], "", NO_PROOF);
                // A proof for another value: these handles do not even look like an encrypted input.
                bytes32 why = keccak256(i < 3 ? bytes("InvalidIndex()") : bytes("InvalidChainId()"));
                _refuse(id, address(wallet), made[i], p, abi.encodePacked(bytes4(why)));
            }
            for (uint256 i; i < 3; ++i) {
                vm.expectRevert(NO_PROOF);
                wallet.makeAndJoin(id, M, i);
            }
            if (round == 0) _send(address(wallet), abi.encodeCall(rooms.join, (id, M, h, p)), "");
        }
        assertEq(plaintextOf(rooms.getRoom(id).tally), M);
    }

    /// Permissions inside a transaction are wider than after it, so the contract tries everything in the same one.
    function test_aContractCannotPublishOrUseWhatItVoted() public {
        uint256 id = _room();
        SmartWallet wallet = _smartWallet();
        (externalEbool h, bytes memory p) = _ballot(address(wallet), true);
        wallet.voteAndPry(id, M, h, p); // alone in the room: the tally is its own ballot
        _join(id, _wallet(0), M, false);
        (h, p) = _ballot(address(wallet), false);
        wallet.voteAndPry(id, 0, h, p);
        wallet.leaveAndPry(id, h, p);
        assertEq(rooms.unsettled(id), 1);
    }

    function _smartWallet() internal returns (SmartWallet wallet) {
        wallet = new SmartWallet(rooms);
        _fund(address(wallet));
    }

    function _fund(address who) internal {
        plum.mint(who, 10_000_000e18);
        vm.prank(who);
        plum.approve(address(rooms), type(uint256).max);
    }

    function _refuseAll(uint256 id, uint256 closed, address thief, externalEbool h, bytes memory p) internal {
        (, bytes memory ownProof) = _ballot(thief, false);
        _refuse(id, thief, h, p, abi.encodePacked(bytes4(keccak256("InvalidSigner(address)"))));
        _refuse(id, thief, h, ownProof, abi.encodePacked(bytes4(keccak256("InvalidInputHandle()"))));
        bytes32[4] memory stored = [
            externalEbool.unwrap(h),
            euint64.unwrap(rooms.getMember(id, people[0]).counted),
            euint64.unwrap(rooms.getRoom(id).tally),
            ebool.unwrap(rooms.getRoom(closed).enough) // even the public answer
        ];
        for (uint256 i; i < 4; ++i) _refuse(id, thief, externalEbool.wrap(stored[i]), "", NO_PROOF);
    }

    function _refuse(uint256 id, address thief, externalEbool h, bytes memory p, bytes memory why) internal {
        _send(thief, abi.encodeCall(rooms.join, (id, M, h, p)), why);
        if (rooms.getMember(id, thief).units != 0) _send(thief, abi.encodeCall(rooms.changeBallot, (id, h, p)), why);
    }

    /// From a wallet, or through the contract when the thief is one. An empty `why` means it must work,
    /// otherwise it is the name of the error.
    function _send(address thief, bytes memory data, bytes memory why) internal {
        bool ok;
        bytes memory ret;
        if (thief.code.length != 0) {
            (ok, ret) = thief.call(abi.encodeCall(SmartWallet.send, (data)));
        } else {
            vm.prank(thief);
            (ok, ret) = address(rooms).call(data);
        }
        assertEq(ok, why.length == 0);
        if (!ok) assertEq(bytes4(ret), bytes4(why));
    }

    // ---- the story ----

    function _story(Ballots memory b, bool expected) internal returns (bytes32[] memory) {
        _tx("openRoom", opener, abi.encodeCall(rooms.openRoom, (address(plum), _terms(true))));
        _gather(b);
        _lastCalls(b);

        vm.warp(rooms.getRoom(ID).leaveUntil);
        _is(ID, Rooms.Status.Deciding);
        _takeOut("takeOut in the window", 0); // refused
        _ballotTx("join in the window", SMALL, M, b.mid); // refused
        _ballotTx("changeBallot in the window", 1, 0, b.last);
        _ballotTx("changeBallot in the window", 5, 0, b.first);
        for (uint256 i = 5; i < PEOPLE; ++i) if (i != VISITOR) _ballotTx("changeBallot in the window", i, 0, b.last);
        _tx("close too early", keeper, abi.encodeCall(rooms.close, (ID))); // refused

        _answer(b, expected);
        assertEq(rooms.getRoom(ID).total, _total());
        _ending(expected);
        assertEq(refused, expected ? 11 : 10); // so the ballots did flow through every other step
        return seen;
    }

    /// Up to a room that is full but for the creator.
    function _gather(Ballots memory b) internal {
        _ballotTx("join, first in the room", SMALL, units[SMALL], b.first);
        _ballotTx("join", 0, 5 * M, b.first);
        _ballotTx("join", 1, units[1], b.first);
        _ballotTx("join again", 0, units[0] - 5 * M, b.mid);
        _ballotTx("join over the cap", 0, M, b.first); // refused
        _ballotTx("join", 2, units[2], b.last);
        _ballotTx("changeBallot", 1, 0, b.mid);
        _ballotTx("join", VISITOR, units[VISITOR], b.first);
        _takeOut("takeOut while gathering", SMALL);
        _ballotTx("join, settles one", 3, units[3], b.first);
        _ballotTx("join", 4, units[4], b.last);
        _ballotTx("changeBallot", 3, 0, b.mid);
        for (uint256 i = 5; i < 9; ++i) _ballotTx("join", i, units[i], b.first);
        _ballotTx("join, back again", SMALL, units[SMALL], b.mid);
        _ballotTx("changeBallot without tokens", 9, 0, b.first); // refused
        _ballotTx("join, full but for the seat", 9, units[9], b.mid);
        _ballotTx("join while waiting for the creator", SMALL, M, b.first); // refused
        _is(ID, Rooms.Status.Gathering);
        assertGt(rooms.getRoom(ID).total, rooms.getRoom(ID).full);
    }

    /// Three last calls: the creator ends the first, a crowd the second, and the third runs to its end.
    function _lastCalls(Ballots memory b) internal {
        _ballotTx("join, creator with less than the seat", CREATOR, 4 * M, b.first);
        _is(ID, Rooms.Status.Gathering);
        _ballotTx("join, fills the room", CREATOR, units[CREATOR] - 4 * M, b.mid);
        _is(ID, Rooms.Status.LastCall);
        _ballotTx("changeBallot in the last call", 9, 0, b.first);
        _ballotTx("join in the last call", SMALL, M, b.first); // refused
        _takeOut("takeOut, the creator ends the last call", CREATOR);
        _is(ID, Rooms.Status.Gathering);

        skip(10 minutes);
        _ballotTx("join, fills the room again", CREATOR, units[CREATOR], b.first);
        _takeOut("takeOut in the last call, still full", 3);
        _is(ID, Rooms.Status.LastCall);
        _takeOut("takeOut in the last call, reopens", 4);
        _is(ID, Rooms.Status.Gathering);
        _takeOut("takeOut while gathering", CREATOR);
        assertEq(rooms.unsettled(ID), 3);
        _tx("settle", eve, abi.encodeCall(rooms.settle, (ID)));
        assertEq(rooms.unsettled(ID), 0);
        _tx("settle, nothing to do", eve, abi.encodeCall(rooms.settle, (ID)));

        skip(10 minutes);
        _ballotTx("join, back again", 3, units[3], b.last);
        _ballotTx("join, back again", 4, units[4], b.last);
        _ballotTx("join, fills the room again", CREATOR, units[CREATOR], b.mid);
        _ballotTx("changeBallot in the last call", 0, 0, b.last);
        _takeOut("takeOut in the last call, still full", VISITOR);
        _is(ID, Rooms.Status.LastCall);
    }

    /// Ten wallets at the cap, and a visitor who says lock unless nobody does. `close` takes the visitor off the tally.
    function _smallStory(uint256 yes) internal returns (bytes32[] memory) {
        uint256 all = yes == 0 ? 0 : ((1 << yes) - 1) | (1 << VISITOR);
        units[9] = units[0];
        _tx("openRoom", opener, abi.encodeCall(rooms.openRoom, (address(plum), _terms(false))));
        _ballotTx("join", VISITOR, units[VISITOR], all);
        for (uint256 i; i < 10; ++i) _ballotTx("join", i, units[i], all);
        _takeOut("takeOut in the last call, still full", VISITOR);
        assertEq(rooms.unsettled(ID), 1);
        assertEq(rooms.getRoom(ID).total, rooms.getRoom(ID).full);
        _answer(Ballots(all, all, all), yes >= 7);
        _ending(yes >= 7);
        return seen;
    }

    function _answer(Ballots memory b, bool expected) internal {
        vm.warp(rooms.decideAt(ID));
        _ballotTx("changeBallot too late", 2, 0, b.first); // refused
        _tx("close", keeper, abi.encodeCall(rooms.close, (ID)));
        _tx("close again", eve, abi.encodeCall(rooms.close, (ID))); // refused
        _takeOut("takeOut while counting", 0); // refused
        (bool enough, bytes memory proof) = decryptPublicWithSignatures(rooms.getRoom(ID).enough);
        assertEq(enough, expected);
        beforeAnswer = seen.length;
        _tx("postAnswer", keeper, abi.encodeCall(rooms.postAnswer, (ID, enough, proof)));
    }

    function _ending(bool enough) internal {
        if (enough) {
            _takeOut("takeOut while locked", 0); // refused
            vm.warp(rooms.unlockAt(ID));
        }
        for (uint256 i; i < PEOPLE; ++i) {
            if (rooms.getMember(ID, people[i]).units != 0) _takeOut("takeOut at the end", i);
        }
        assertEq(plum.balanceOf(address(rooms)), 0);
        _nobodyWasEverAllowed();
    }

    function _takeOut(string memory name, uint256 i) internal {
        _tx(name, people[i], abi.encodeCall(rooms.takeOut, (ID)));
    }

    /// A join when there are units, otherwise a change.
    function _ballotTx(string memory name, uint256 i, uint64 amount, uint256 ballots) internal {
        (externalEbool h, bytes memory p) = _ballot(people[i], _says(ballots, i));
        bytes memory join = abi.encodeCall(rooms.join, (ID, amount, h, p));
        _tx(name, people[i], amount != 0 ? join : abi.encodeCall(rooms.changeBallot, (ID, h, p)));
    }

    function _says(uint256 ballots, uint256 i) internal pure returns (bool) {
        return ballots >> i & 1 == 1;
    }

    /// The visitor is gone when it counts.
    function _lockUnits(uint256 ballots) internal view returns (uint64 sum) {
        for (uint256 i; i < PEOPLE; ++i) if (i != VISITOR && _says(ballots, i)) sum += units[i];
    }

    function _total() internal view returns (uint64) {
        return _lockUnits(ALL);
    }

    /// Also checks that, between these stories, everybody said lock in one and no in another.
    function _allTheSame(Ballots[] memory b, bool answer) internal {
        uint256 saidLock = 1 << VISITOR;
        uint256 saidNo = 1 << VISITOR;
        bytes32[] memory model;
        uint256 snapshot = vm.snapshotState();
        for (uint256 i; i < b.length; ++i) {
            vm.revertToState(snapshot);
            bytes32[] memory trace = _story(b[i], answer);
            if (i == 0) model = trace;
            else _same(model, trace);
            saidLock |= b[i].last;
            saidNo |= ALL & ~b[i].last;
        }
        assertGt(model.length, 5_000);
        assertEq(saidLock, ALL);
        assertEq(saidNo, ALL);
    }

    function _same(bytes32[] memory a, bytes32[] memory b) internal pure {
        assertEq(a.length, b.length);
        assertEq(_firstDifference(a, b), a.length, "first word that differs");
    }

    function _firstDifference(bytes32[] memory a, bytes32[] memory b) internal pure returns (uint256 i) {
        while (i < a.length && i < b.length && a[i] == b[i]) ++i;
    }

    // ---- the recorder ----

    function _tx(string memory name, address from, bytes memory data) internal {
        vm.recordLogs();
        vm.record();
        vm.prank(from);
        (bool ok, bytes memory ret) = address(rooms).call(data);
        uint256 gasUsed = vm.lastCallGas().gasTotalUsed;
        _storage();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        FhevmHCUMeter memory m;
        // The meter keeps the numbers of the last transaction that used Zama, so ask only after one that did.
        address coprocessor = getCoprocessorConfig(address(rooms)).CoprocessorAddress;
        for (uint256 i; i < logs.length; ++i) if (logs[i].emitter == coprocessor) m = lastHCU();
        assertLt(m.transaction, 20_000_000);
        assertLt(m.maxHandle, 5_000_000);
        seen.push(bytes32(m.transaction));
        seen.push(bytes32(m.maxHandle));
        if (!ok) ++refused;
        else if (loud) console2.log(name, m.transaction, m.maxHandle, gasUsed);
        seen.push(bytes32(uint256(ok ? 1 : 0)));
        _words(ret, ok ? 0 : 4); // a revert starts with 4 bytes of error name
        for (uint256 i; i < logs.length; ++i) {
            seen.push(bytes32(bytes20(logs[i].emitter)));
            for (uint256 j; j < logs[i].topics.length; ++j) _word(logs[i].topics[j]);
            bytes memory log = logs[i].data;
            // An encrypted input: the last field is the ciphertext proof itself, random by nature.
            if (logs[i].topics[0] == VERIFY_INPUT) {
                assembly ("memory-safe") {
                    mstore(log, 160)
                }
            }
            _words(log, 0);
        }
        _getters();
        _onlyTheAnswerIsPublished();
    }

    /// Which slots of Rooms were read and written, and what is in the written ones now.
    function _storage() internal {
        (bytes32[] memory read, bytes32[] memory written) = vm.accesses(address(rooms));
        assertGt(read.length, 0);
        for (uint256 i; i < read.length; ++i) seen.push(read[i]);
        for (uint256 i; i < written.length; ++i) {
            seen.push(written[i]);
            _word(vm.load(address(rooms), written[i]));
        }
    }

    function _getters() internal {
        _view(abi.encodeCall(rooms.getRoom, (ID)));
        _view(abi.encodeCall(rooms.statusOf, (ID)));
        _view(abi.encodeCall(rooms.decideAt, (ID)));
        _view(abi.encodeCall(rooms.unlockAt, (ID)));
        _view(abi.encodeCall(rooms.unsettled, (ID)));
        _view(abi.encodeCall(rooms.roomCount, ()));
        _view(abi.encodeCall(rooms.needed, (rooms.getRoom(ID).total)));
        for (uint256 i; i < PEOPLE; ++i) {
            _view(abi.encodeCall(rooms.getMember, (ID, people[i])));
            seen.push(bytes32(plum.balanceOf(people[i])));
        }
        seen.push(bytes32(plum.balanceOf(address(rooms))));
    }

    /// Every handle that ever appeared, after every transaction.
    function _onlyTheAnswerIsPublished() internal view {
        bytes32 answer = ebool.unwrap(rooms.getRoom(ID).enough); // 0 until close
        uint256 open;
        for (uint256 i; i < handles.length; ++i) {
            bool published = acl.isAllowedForDecryption(handles[i]);
            assertEq(published, handles[i] == answer);
            if (published) ++open;
        }
        assertEq(open, answer == 0 ? 0 : 1);
    }

    /// Members cannot read their own ballots either. Zama has no way to take a permission back, so looking at every
    /// handle once, at the end, covers the whole story.
    function _nobodyWasEverAllowed() internal view {
        for (uint256 i; i < handles.length; ++i) {
            for (uint256 j; j < PEOPLE; ++j) assertFalse(acl.isAllowed(handles[i], people[j]));
            assertFalse(acl.isAllowed(handles[i], eve));
            assertFalse(acl.isAllowed(handles[i], opener));
            assertFalse(acl.isAllowed(handles[i], keeper));
        }
    }

    function _view(bytes memory data) internal {
        (bool ok, bytes memory ret) = address(rooms).staticcall(data);
        assertTrue(ok);
        _words(ret, 0);
    }

    function _words(bytes memory data, uint256 from) internal {
        if (from > 0) _word(bytes32(bytes4(data)));
        for (uint256 i = from; i < data.length; i += 32) {
            bytes32 w;
            assembly ("memory-safe") {
                w := mload(add(add(data, 32), i))
            }
            _word(w);
        }
    }

    function _word(bytes32 w) internal {
        if (_isHandle(w)) {
            if (number[w] == 0) {
                handles.push(w);
                number[w] = handles.length;
            }
            w = bytes32(number[w]);
        }
        seen.push(w);
    }

    /// Zama's handle layout: 21 bytes of hash, 1 byte index, 8 bytes chain id, 1 byte type, 1 byte version.
    function _isHandle(bytes32 w) internal view returns (bool) {
        return uint64(uint256(w) >> 16) == block.chainid && uint256(w) >> 88 != 0 && uint8(uint256(w)) == 0;
    }
}

/// A contract that holds tokens, votes, and tries to show others what it voted.
contract SmartWallet is ZamaBscConfig {
    Rooms immutable rooms;
    IACL immutable acl;
    IFHEVMExecutor immutable zama;

    constructor(Rooms rooms_) {
        rooms = rooms_;
        acl = IACL(ZamaConfig.getBscCoprocessorConfig().ACLAddress);
        zama = IFHEVMExecutor(ZamaConfig.getBscCoprocessorConfig().CoprocessorAddress);
    }

    /// Passes a call on, and its error back.
    function send(bytes calldata data) external {
        (bool ok, bytes memory ret) = address(rooms).call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    /// The last one is the empty handle, which Zama's library would take for a no.
    function makePublicValues() external returns (externalEbool[4] memory made) {
        for (uint256 i; i < 3; ++i) made[i] = FHE.toExternal(_make(i));
    }

    function makeAndJoin(uint256 id, uint64 units, uint256 kind) external {
        rooms.join(id, units, FHE.toExternal(_make(kind)), "");
    }

    function _make(uint256 kind) internal returns (ebool v) {
        if (kind == 0) v = FHE.asEbool(true);
        if (kind == 1) v = FHE.randEbool();
        if (kind == 2) v = FHE.not(FHE.randEbool());
        FHE.allowThis(v);
        FHE.allow(v, address(rooms));
        FHE.makePubliclyDecryptable(v);
    }

    function voteAndPry(uint256 id, uint64 units, externalEbool ballot, bytes calldata proof) external {
        if (units == 0) rooms.changeBallot(id, ballot, proof);
        else rooms.join(id, units, ballot, proof);
        _pry(id, euint64.unwrap(rooms.getMember(id, address(this)).counted), ballot, proof);
    }

    function leaveAndPry(uint256 id, externalEbool ballot, bytes calldata proof) external {
        bytes32 counted = euint64.unwrap(rooms.getMember(id, address(this)).counted);
        rooms.takeOut(id);
        _pry(id, counted, ballot, proof);
    }

    function _pry(uint256 id, bytes32 counted, externalEbool ballot, bytes calldata proof) internal {
        bytes32 h = externalEbool.unwrap(ballot);
        bytes32[3] memory secret = [h, counted, euint64.unwrap(rooms.getRoom(id).tally)];
        for (uint256 i; i < 3; ++i) {
            bytes32 s = secret[i];
            require(s != 0 && !acl.isAllowed(s, address(this)), "allowed");
            bytes32[] memory list = new bytes32[](1);
            list[0] = s;
            _fails(address(acl), abi.encodeCall(acl.allow, (s, address(this))));
            _fails(address(acl), abi.encodeCall(acl.allowTransient, (s, address(this))));
            _fails(address(acl), abi.encodeCall(acl.allowForDecryption, (list)));
            // The result of any calculation would belong to this contract.
            _fails(address(zama), abi.encodeCall(zama.cast, (s, i == 0 ? FheType.Uint8 : FheType.Uint128)));
            _fails(address(zama), abi.encodeCall(zama.fheEq, (s, bytes32(0), bytes1(0x01))));
        }
        // What the room calculated, once more: the same values in the same block give the same handle.
        bytes32 units = euint64.unwrap(FHE.asEuint64(1_000_000e6));
        bytes32 zero = euint64.unwrap(FHE.asEuint64(0));
        _fails(address(zama), abi.encodeCall(zama.fheIfThenElse, (h, units, zero)));
        // Rooms has just had this proof accepted. It still counts for nobody else.
        _fails(address(zama), abi.encodeCall(zama.verifyInput, (h, address(this), proof, FheType.Bool)));
    }

    /// Only for a lack of rights, so that a mistake in this test is not taken for a refusal.
    function _fails(address to, bytes memory data) internal {
        (bool ok, bytes memory why) = to.call(data);
        require(!ok && why.length >= 4, "worked");
        bytes4 e = bytes4(why);
        if (e == bytes4(keccak256("SenderNotAllowed(address)"))) return;
        if (e == bytes4(keccak256("ACLNotAllowed(bytes32,address)"))) return;
        if (e == bytes4(keccak256("InvalidSigner(address)"))) return;
        assembly ("memory-safe") {
            revert(add(why, 32), mload(why))
        }
    }
}

/// A market that can say any supply.
contract AnyMarket is IMarket {
    address immutable creator;
    uint256 supply = 1e27;

    constructor(address creator_) {
        creator = creator_;
    }

    function set(uint256 supply_) external {
        supply = supply_;
    }

    function requireStandard(address) external view returns (Info memory) {
        return Info(creator, address(0), address(0), supply);
    }

    function spot(address) external pure returns (uint256, uint256) {
        return (1, 1);
    }
}

/// The claim behind the cap: in every room that can be decided, and for either answer, any TWO wallets that put their
/// own ballots together cannot be certain about any third one. Three others can be, and that is shown too.
contract AmbiguityTest is Base {
    uint256 constant MOST = 40; // members in a generated room
    AnyMarket any;

    function setUp() public override {
        super.setUp();
        any = new AnyMarket(dev);
        rooms = new Rooms(any);
    }

    /// Any supply, any goal, with or without a seat, after any joining and leaving that the contract would accept.
    function testFuzz_twoWalletsAreNeverCertain(uint256 supply, uint256 dust, uint8 size, uint256 seed) public {
        Rooms.Room memory r = _anyRoom(supply, dust, size, seed & 1 == 1);
        uint64[] memory u = _playAsTheContractWould(r, seed);
        uint64 total = _sum(u);
        uint256 members;
        for (uint256 i; i < MOST; ++i) {
            assertLe(u[i], r.cap);
            if (u[i] != 0) ++members;
        }
        assertGe(total, r.full);
        assertGe(u[0], r.seat);
        assertGe(members, 10);
        uint64 needed = rooms.needed(total);
        bool sure;
        for (uint256 i; i < MOST; ++i) {
            for (uint256 j; j < i; ++j) {
                uint64 two = u[i] + u[j];
                for (uint256 k; k < j; ++k) sure = sure || !_anythingFits(total, needed, two + u[k]);
            }
        }
        assertFalse(sure);
    }

    /// The tightest case: three wallets at the cap in a room that is exactly full or just above. Every goal from the
    /// smallest one up, until full, cap and needed have been rounded in every way they can.
    function test_threeWalletsAtTheCap_everySmallGoal() public {
        for (uint256 goal = 1_000; goal < 1_200; ++goal) {
            Rooms.Room memory r = _roomWithGoal(goal);
            for (uint64 total = r.full; total < r.full + 6; ++total) {
                assertTrue(_anythingFits(total, rooms.needed(total), 3 * r.cap));
            }
        }
    }

    /// The same in rooms of any size. Joining can take the total past full by less than two caps.
    function testFuzz_threeWalletsAtTheCap_anyTotal(uint256 supply, uint256 dust, uint8 size, uint64 over) public {
        Rooms.Room memory r = _anyRoom(supply, dust, size, false);
        assertTrue(_anythingFits(r.full, rooms.needed(r.full), 3 * r.cap));
        uint64 total = r.full + over % (2 * r.cap);
        assertTrue(_anythingFits(total, rooms.needed(total), 3 * r.cap));
    }

    /// No reasoning, only counting: all 1024 ways to vote in rooms of ten, where each wallet weighs most.
    /// For any three members, each of their 8 ballots goes with a yes of the room and with a no.
    /// For four members that is not so any more.
    function test_everyWayToVoteInTheTightestRooms() public {
        for (uint256 goal = 1_000; goal < 1_010; ++goal) {
            Rooms.Room memory r = _roomWithGoal(goal);
            uint64[] memory u = new uint64[](10);
            for (uint256 i; i < 9; ++i) u[i] = r.cap;
            u[9] = r.full - 9 * r.cap; // exactly full
            assertLe(u[9], r.cap);
            assertGe(u[9], r.least);
            bool[] memory yes = _everyAnswer(u);
            for (uint256 a; a < 10; ++a) {
                for (uint256 b; b < a; ++b) {
                    for (uint256 c; c < b; ++c) assertEq(_outcomes(yes, [a, b, c, 0], 3), type(uint16).max);
                }
            }
            // Missing: a yes of the room although all four said no.
            assertEq(_outcomes(yes, [uint256(0), 1, 2, 3], 4), type(uint32).max - (1 << 16));
        }
    }

    /// 0 and 1 know their own ballots and the answer. Number 2 may have said either, the room answers the same.
    function test_twoOthersCannotTell_inRealRooms() public {
        assertTrue(_played(0x3fc)); // 0 and 1 said no, 2 said lock
        assertTrue(_played(0x3f8)); // 2 said no as well
        assertFalse(_played(0x003)); // 0 and 1 said lock, 2 said no
        assertFalse(_played(0x007)); // 2 said lock as well
    }

    /// The limit of the claim. 0, 1 and 2 said no and see a yes: with one more no it would have been a no,
    /// so they know that each of the others said lock.
    function test_threeOthersCanBeCertain_inRealRooms() public {
        assertTrue(_played(0x3f8));
        for (uint256 fourth = 3; fourth < 10; ++fourth) assertFalse(_played(0x3f8 & ~(1 << fourth)));
    }

    /// The numbers that the tests above rely on, as the contract stores them.
    function testFuzz_theRoomHasTheseNumbers(uint256 supply, uint256 dust, uint8 size, bool seat) public {
        Rooms.Room memory r = _anyRoom(supply, dust, size, seat);
        assertEq(r.full, (uint256(r.goal) * 3 + 1) / 2);
        assertEq(r.cap, (uint256(r.full) + 9) / 10);
        assertEq(r.least, r.full / 1_000);
        assertGe(r.least, 1);
        assertEq(r.seat != 0, seat && size % 5 != 0);
        assertLe(r.seat, r.cap);
        assertGe(rooms.needed(r.full), r.goal);
    }

    // ---- helpers ----

    /// `three` is what three wallets have together. If a yes is possible with all three against it, and a no with all
    /// three for it, then every mix of their ballots goes with both answers.
    function _anythingFits(uint64 total, uint64 needed, uint64 three) internal pure returns (bool) {
        return total - three >= needed && three < needed;
    }

    function _sum(uint64[] memory u) internal pure returns (uint64 total) {
        for (uint256 i; i < u.length; ++i) total += u[i];
    }

    /// The answer of the room for each of the 2^n ways to vote.
    function _everyAnswer(uint64[] memory u) internal view returns (bool[] memory yes) {
        uint64 needed = rooms.needed(_sum(u));
        yes = new bool[](1 << u.length);
        for (uint256 ballots; ballots < yes.length; ++ballots) {
            uint64 lock;
            for (uint256 i; i < u.length; ++i) if (ballots >> i & 1 == 1) lock += u[i];
            yes[ballots] = lock >= needed;
        }
    }

    /// One bit for each pair of an answer (the highest digit) and the ballots of the first `count` of these members,
    /// set if it can happen.
    function _outcomes(bool[] memory yes, uint256[4] memory who, uint256 count) internal pure returns (uint256 bits) {
        for (uint256 ballots; ballots < yes.length; ++ballots) {
            uint256 bit = yes[ballots] ? 1 : 0;
            for (uint256 i; i < count; ++i) bit = bit << 1 | (ballots >> who[i] & 1);
            bits |= 1 << bit;
        }
    }

    /// Ten wallets at the cap in a real room, which is then exactly full, decided with Zama's signatures.
    function _played(uint256 ballots) internal returns (bool) {
        uint256 id = _room();
        Rooms.Room memory r = rooms.getRoom(id);
        for (uint256 i; i < 10; ++i) _join(id, _wallet(i), r.cap, ballots >> i & 1 == 1);
        assertEq(rooms.getRoom(id).total, r.full);
        return _decide(id);
    }

    function _roomWithGoal(uint256 goal) internal returns (Rooms.Room memory r) {
        any.set(goal * 20 * 1e12);
        r = rooms.getRoom(rooms.openRoom(address(plum), Rooms.Terms(500, 1 days, 1 hours, 1 days, false)));
        assertEq(r.goal, goal);
    }

    function _anyRoom(uint256 supply, uint256 dust, uint8 size, bool seat) internal returns (Rooms.Room memory) {
        uint16 bps = [1, 500, 1000, 2000, 3000][size % 5];
        // Half of the runs near the smallest supply that can open a room, where rounding matters most.
        uint256 low = uint256(9_990_000) / bps + 1;
        supply = bound(supply, low, supply % 2 == 0 ? low * 3 : type(uint64).max);
        any.set(supply * 1e12 + bound(dust, 0, 1e12 - 1));
        if (bps == 1) return rooms.getRoom(rooms.openPracticeRoom(address(plum)));
        return rooms.getRoom(rooms.openRoom(address(plum), Rooms.Terms(bps, 1 days, 1 hours, 1 days, seat)));
    }

    /// Joins and leaves in the order of the seed until a last call runs to its end. Member 0 is the creator.
    function _playAsTheContractWould(Rooms.Room memory r, uint256 seed) internal pure returns (uint64[] memory u) {
        u = new uint64[](MOST);
        uint256 total;
        uint256 crowd = 10 + (seed >> 8) % (MOST - 9); // small crowds are the tight ones
        for (uint256 k;; ++k) {
            uint256 x = uint256(keccak256(abi.encode(seed, k)));
            uint256 i = (x >> 8) % (k < 300 ? crowd : MOST); // more people if ten do not get there
            bool lastCall = total >= r.full && u[0] >= r.seat;
            if (lastCall && (k > 300 || x % 4 == 0)) return u;
            bool waiting = !lastCall && total >= r.full; // only the creator can join
            if (waiting) i = 0;
            uint256 space = r.cap - u[i];
            if (lastCall || (k < 300 && x % 16 == 0)) {
                total -= u[i];
                u[i] = 0;
                continue;
            }
            if (space == 0) continue;
            uint256 add = space < r.least || k > 300 || (x >> 16) % 3 == 0 ? space : r.least + (x >> 24) % (space - r.least + 1);
            u[i] += uint64(add);
            total += add;
        }
    }
}
