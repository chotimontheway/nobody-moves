// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IMarket} from "./interfaces/IMarket.sol";
import {
    CurveLiquiditySnapshot,
    IOpenFourCoreView,
    IOpenFourCurveView,
    IOpenFourTokenView,
    IOpenFourVaultView,
    IPancakeFactoryV2,
    IPancakePairV2
} from "./interfaces/IOpenFour.sol";

/// Reads an OpenFour token: is it the plain, non-tax template, and what is its spot price. No state, no owner.
/// Any plain token passes the check. Only the price needs one fixed quote coin, because the desk trades against it.
contract OpenFourMarket is IMarket {
    uint256 public constant BONDING_V1 = 1778027615722;
    bytes8 public constant TAG_TOKEN_STANDARD = bytes8(keccak256("token.standard")); // 0xb52489072136df05
    uint8 internal constant PHASE_TRADING = 1;
    uint8 internal constant PHASE_MIGRATED = 3;

    IOpenFourCoreView public immutable core;
    IPancakeFactoryV2 public immutable pancakeFactory;
    address public immutable quote;

    error NotStandardToken();
    error OtherQuote(address quote);
    error MarketClosed(uint8 phase);

    constructor(IOpenFourCoreView core_, IPancakeFactoryV2 pancakeFactory_, address quote_) {
        (core, pancakeFactory, quote) = (core_, pancakeFactory_, quote_);
    }

    function requireStandard(address token) external view returns (Info memory i) {
        (i,) = _read(token);
    }

    function _read(address token) internal view returns (Info memory i, address tokenQuote) {
        uint256[20] memory c = core.tokens(token);
        if (c[17] == 0 || c[18] != 0 || c[2] != BONDING_V1) revert NotStandardToken();
        (bytes8 tagId,,) = IOpenFourTokenView(token).descriptor();
        if (tagId != TAG_TOKEN_STANDARD) revert NotStandardToken();
        i = Info(address(uint160(c[1])), address(uint160(c[10])), address(uint160(c[11])), c[6]);
        tokenQuote = address(uint160(c[9]));
    }

    function spot(address token) external view returns (uint256 num, uint256 den) {
        (Info memory i, address tokenQuote) = _read(token);
        if (tokenQuote != quote) revert OtherQuote(tokenQuote);
        IOpenFourVaultView v = IOpenFourVaultView(i.vault);
        uint8 phase = v.phase();
        if (phase == PHASE_TRADING) {
            CurveLiquiditySnapshot memory s =
                IOpenFourCurveView(i.curve).getLiquiditySnapshot(token, v.remainingForSale(), v.totalRaised());
            if (!s.available || s.currentQuoteLiquidity == 0 || s.currentTokenLiquidity == 0) revert MarketClosed(phase);
            return (s.currentQuoteLiquidity, s.currentTokenLiquidity);
        }
        if (phase != PHASE_MIGRATED) revert MarketClosed(phase);
        address pair = pancakeFactory.getPair(token, quote);
        if (pair == address(0) || !IOpenFourTokenView(token).migratedPools(pair)) revert MarketClosed(phase);
        (uint112 r0, uint112 r1,) = IPancakePairV2(pair).getReserves();
        if (r0 == 0 || r1 == 0) revert MarketClosed(phase);
        return IPancakePairV2(pair).token0() == token ? (uint256(r1), uint256(r0)) : (uint256(r0), uint256(r1));
    }
}
