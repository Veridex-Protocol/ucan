import { getAddress, verifyTypedData } from 'ethers'
import {
  command,
  DLG,
  did,
  delegation,
  id,
  open,
  requireThat,
} from './tokens.ts'
import type { KeyObject } from 'node:crypto'

// Experimental detached approval. The service separately pins the EVM account
// authorized for this owner's resource. The wallet never signs arbitrary JSON.
export function preview(proof: Uint8Array, owner: KeyObject) {
  const d = open(proof, DLG, owner, delegation)
  requireThat(
    d.cmd === command &&
      d.iss === did(owner) &&
      d.sub === d.iss &&
      d.nbf < d.exp,
    'invalid owner or window',
  )
  return {
    domain: {
      name: 'Veridex storage reservation',
      version: '0.1',
      chainId: 314159,
    },
    types: {
      StorageGrant: [
        ...[
          'owner',
          'agent',
          'executor',
          'resource',
          'command',
          'delegationCid',
        ].map((name) => ({ name, type: 'string' })),
        ...['budgetMicroUSDFC', 'validFrom', 'expiresAt'].map((name) => ({
          name,
          type: 'uint256',
        })),
      ],
    },
    value: {
      owner: d.iss,
      agent: d.aud,
      executor: d.pol[1][2],
      resource: d.pol[0][2],
      command: d.cmd,
      delegationCid: id(proof),
      budgetMicroUSDFC: d.pol[2][2],
      validFrom: d.nbf,
      expiresAt: d.exp,
    },
  }
}
export function verifyApproval(
  proof: Uint8Array,
  owner: KeyObject,
  address: string,
  signature: string,
) {
  const { domain, types, value } = preview(proof, owner)
  requireThat(
    verifyTypedData(domain, types, value, signature) === getAddress(address),
    'wallet approval',
  )
  return value
}
