// Asks Zama to open the one public answer of a room.
import { MemoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { bscTestnet as zamaChain } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';

/** Needs no wallet: the answer is public once the contract has asked for it. */
export function createZama({ client, rpcUrl }) {
  const chain = { ...zamaChain, network: rpcUrl };
  const sdk = new ZamaSDK(createConfig({
    chains: [chain], publicClient: client, walletClient: client, storage: new MemoryStorage(),
    relayers: { [chain.id]: node({ timeout: 60_000 }) }, runtime: { numberOfThreads: 1 },
  }));
  return {
    /** The public answer behind a handle, with the signatures that the room contract checks. */
    async reveal(handle) {
      const { clearValues, decryptionProof } = await sdk.decryption.decryptPublicValues([handle]);
      return { enough: clearValues[handle], proof: decryptionProof };
    },
    isUp: () => fetch(`${chain.relayerUrl}/v2/keyurl`, { signal: AbortSignal.timeout(8_000) }).then((answer) => answer.ok, () => false),
  };
}
