// Creates a token on our own OpenFour set (Bonding V1) and trades it on the curve.
import fs from 'node:fs';
import { join } from 'node:path';
import { encodeAbiParameters, encodePacked, keccak256, parseAbi, parseAbiParameters, parseUnits, zeroAddress, zeroHash } from 'viem';
import { ABI } from '../shared/chain.js';
import { ROOT, USDC, artifact, logsOf, read, send } from './lib.mjs';

export const openfour = JSON.parse(fs.readFileSync(join(ROOT, 'deployments/openfour-97.json'), 'utf8')).addresses;
const BONDING_V1 = 1778027615722n;
const coreAbi = parseAbi([
  'function createToken(bytes createArgs, bytes signature) payable returns (address token)',
  'function buy(address token, uint256 amount, uint256 maxPayAmount, uint256 options, bytes proof) payable',
  'event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)',
  'error CoreErrRequestExpired()', 'error CoreErrRequestAlreadyUsed()', 'error CoreErrBadConfig()', 'error CoreErrBadPhase()',
  'error CoreErrSlippage()', 'error CoreErrBudgetNotExecutable()', 'error CoreErrCurveRejected()',
]);
const ARGS = parseAbiParameters([
  'CreateTokenArgs args',
  'struct CreateTokenArgs { uint256 requestId; uint256 presetId; uint256 validTimestamp; uint256 createFee; uint256 presaleQuote; bool antiSniperEnabled; address partner; TokenInitParams initParams; }',
  'struct TokenInitParams { string name; string symbol; string tokenUri; uint256 maxSupply; uint256 saleAmount; uint256 raiseAmount; address quoteAsset; bytes32 tokenSalt; bytes tokenParams; bytes vaultParams; bytes curveParams; bytes tradeParams; bytes migrateParams; bytes customDataParams; }',
]);
/** signer = the wallet that Core.signer() returns, creator = who sends createToken and becomes the token creator. */
export async function createToken(signer, creator, { name, symbol }) {
  const args = encodeAbiParameters(ARGS, [{
    requestId: BigInt(Date.now()), presetId: BONDING_V1, validTimestamp: BigInt(Math.floor(Date.now() / 1000) + 3600),
    createFee: 0n, presaleQuote: 0n, antiSniperEnabled: false, partner: zeroAddress,
    initParams: {
      name, symbol, tokenUri: '', maxSupply: parseUnits('1000000000', 18), saleAmount: parseUnits('800000000', 18), raiseAmount: parseUnits('12000', 6),
      quoteAsset: USDC, tokenSalt: zeroHash, tokenParams: '0x', vaultParams: '0x', curveParams: '0x', tradeParams: '0x', migrateParams: '0x', customDataParams: '0x',
    },
  }]);
  const digest = keccak256(encodePacked(['string', 'uint256', 'address', 'bytes32'], ['createOpenFourToken', 97n, creator.account.address, keccak256(args)]));
  const r = await send(creator, openfour.core, coreAbi, 'createToken', [args, await signer.account.signMessage({ message: { raw: digest } })]);
  const { token, vault, creator: by } = logsOf(coreAbi, r, 'TokenCreated')[0].args;
  return { address: token, vault, creator: by, name, symbol, block: Number(r.blockNumber) };
}
/** Buys exactly `amount` token wei, with fresh test USDC. The curve is a constant product pool with a fee of 1%. */
export async function buyOnCurve(w, market, token, amount) {
  const [usdc, tokens] = await read(market, artifact('OpenFourMarket').abi, 'spot', [token]);
  const most = usdc * amount / (tokens - amount) * 102n / 99n;
  await send(w, USDC, ABI.erc20, 'mint', [w.account.address, most]);
  await send(w, USDC, ABI.erc20, 'approve', [openfour.core, most]);
  await send(w, openfour.core, coreAbi, 'buy', [token, amount, most, 0n, '0x']);
}
