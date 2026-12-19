// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {ebool, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {console2} from "forge-std/console2.sol";
import {IMarket} from "../src/interfaces/IMarket.sol";
import {Rooms} from "../src/Rooms.sol";

interface IAcl {
    function allowForDecryption(bytes32[] memory handlesList) external;
    function isAllowed(bytes32 handle, address account) external view returns (bool);
    function isAllowedForDecryption(bytes32 handle) external view returns (bool);
}

contract Coin is ERC20 {
    uint8 internal immutable d;
    constructor(string memory n, uint8 d_) ERC20(n, n) { d = d_; }
    function decimals() public view override returns (uint8) { return d; }
    function mint(address to, uint256 a) external { _mint(to, a); }
}

/// Price is settable. Default 0.0001 USDC a token: num 100 raw USDC for 1e18 wei.
contract MockMarket is IMarket {
    address public good;
    uint256 public num = 1e8;
    uint256 public den = 1e24;
    address public immutable creator;
    uint256 public supply;
    error NotStandardToken();
    constructor(address creator_, uint256 supply_) { creator = creator_; supply = supply_; }
    function setGood(address t) external { good = t; }
    function setPrice(uint256 n, uint256 d) external { (num, den) = (n, d); }
    function requireStandard(address t) external view returns (Info memory) {
        if (t != good) revert NotStandardToken();
        return Info(creator, address(0), address(0), supply);
    }
    function spot(address) external view returns (uint256, uint256) { return (num, den); }
}

/// PLUM as it is on the testnet: 1,000,000,000 tokens. The default room wants 10%, so it fills at 150,000,000
/// and one wallet can bring 15,000,000.
abstract contract Base is TestFhevm {
    uint64 internal constant M = 1_000_000e6; // a million tokens in units
    Coin internal plum;
    MockMarket internal market;
    Rooms internal rooms;
    address internal dev = makeAddr("dev"); // created the token
    address internal eve = makeAddr("eve"); // an outsider

    function setUp() public virtual override {
        super.setUp();
        vm.warp(1_800_000_000);
        plum = new Coin("PLUM", 18);
        market = new MockMarket(dev, 1e27);
        market.setGood(address(plum));
        rooms = new Rooms(market);
    }

    function _terms(bool seat) internal pure returns (Rooms.Terms memory) {
        return Rooms.Terms(1000, 3 days, 12 hours, 7 days, seat);
    }

    function _room() internal returns (uint256) {
        return rooms.openRoom(address(plum), _terms(false));
    }

    function _wallet(uint256 i) internal returns (address) {
        return makeAddr(string.concat("holder", vm.toString(i)));
    }

    function _ballot(address who, bool lock) internal returns (externalEbool h, bytes memory p) {
        return encryptBool(lock, address(rooms), who);
    }

    /// Gives the wallet these tokens and joins with them.
    function _join(uint256 id, address who, uint64 units, bool lock) internal {
        plum.mint(who, uint256(units) * 1e12);
        vm.prank(who);
        plum.approve(address(rooms), type(uint256).max);
        (externalEbool h, bytes memory p) = _ballot(who, lock);
        vm.prank(who);
        rooms.join(id, units, h, p);
    }

    function _change(uint256 id, address who, bool lock) internal {
        (externalEbool h, bytes memory p) = _ballot(who, lock);
        vm.prank(who);
        rooms.changeBallot(id, h, p);
    }

    /// Ten wallets with 15,000,000 each fill the default room. The first `yes` of them vote lock: 7 are enough, 6 are not.
    function _fill(uint256 id, uint256 yes) internal {
        for (uint256 i; i < 10; ++i) _join(id, _wallet(i), 15 * M, i < yes);
    }

    /// Waits for the end of the last call and of the window, closes, and posts the true answer as an outsider.
    function _decide(uint256 id) internal returns (bool enough) {
        vm.warp(rooms.decideAt(id));
        vm.prank(eve);
        rooms.close(id);
        bytes memory proof;
        (enough, proof) = decryptPublicWithSignatures(rooms.getRoom(id).enough);
        vm.prank(eve);
        rooms.postAnswer(id, enough, proof);
    }

    function _is(uint256 id, Rooms.Status s) internal view {
        assertEq(uint8(rooms.statusOf(id)), uint8(s));
    }

    function _acl() internal view returns (IAcl) {
        return IAcl(getCoprocessorConfig(address(rooms)).ACLAddress);
    }

    /// Prints what the last call cost and checks Zama's limits for one transaction.
    function _report(string memory name) internal {
        uint256 gasUsed = vm.lastCallGas().gasTotalUsed; // first: lastHCU is itself a call
        FhevmHCUMeter memory m = lastHCU();
        console2.log(name, m.transaction, m.maxHandle, gasUsed);
        assertLt(m.transaction, 20_000_000);
        assertLt(m.maxHandle, 5_000_000);
    }
}
