// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// Minimal views, signatures from https://github.com/four-meme-community/openfour-docs (contracts/interfaces).
interface IOpenFourCoreView {
    /// The 20 head words of the public getter, read as an array because two of them are string offsets.
    /// 1 creator, 2 presetId, 6 maxSupply, 9 quoteAsset, 10 vault, 11 curveModule, 17 exists, 18 paused.
    function tokens(address token) external view returns (uint256[20] memory head);
}

interface IOpenFourVaultView {
    function phase() external view returns (uint8);
    function totalRaised() external view returns (uint256);
    function remainingForSale() external view returns (uint256);
}

struct CurveLiquiditySnapshot {
    bool available;
    uint256 initialQuoteLiquidity;
    uint256 initialTokenLiquidity;
    uint256 currentQuoteLiquidity;
    uint256 currentTokenLiquidity;
    uint256 remainingForSale;
    uint256 totalRaised;
    uint256 lastPrice;
}

interface IOpenFourCurveView {
    function getLiquiditySnapshot(address token, uint256 remainingForSale, uint256 totalRaised)
        external
        view
        returns (CurveLiquiditySnapshot memory);
}

interface IOpenFourTokenView {
    function descriptor() external view returns (bytes8 tagId, string memory tag, string memory version);
    function migratedPools(address pool) external view returns (bool);
}

interface IPancakeFactoryV2 {
    function getPair(address tokenA, address tokenB) external view returns (address pair);
}

interface IPancakePairV2 {
    function token0() external view returns (address);
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
}
