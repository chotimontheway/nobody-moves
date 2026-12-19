// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

interface IMarket {
    struct Info {
        address creator;
        address vault;
        address curve;
        uint256 maxSupply;
    }

    /// Reverts unless `token` is a standard, non-tax OpenFour token.
    function requireStandard(address token) external view returns (Info memory);

    /// Spot price as a fraction: raw quote units / token wei. Reverts when there is no open market against our quote coin.
    function spot(address token) external view returns (uint256 num, uint256 den);
}
