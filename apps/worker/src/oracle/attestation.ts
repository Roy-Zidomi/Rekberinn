/**
 * The oracle's word on a shipment (docs/03-DESAIN-KONTRAK.md, DeliveryAttestation): the message
 * typed by packages/shared, its signature by the `ORACLE_PRIVATE_KEY` account, and the arguments
 * of the `submitDeliveryAttestation` row that the relayer sends.
 */
import type { JsonObject } from '@rekberin/db';
import {
  DELIVERY_STATUS,
  rekberinDomain,
  rekberinTypedData,
  type DeliveryAttestationMessage,
} from '@rekberin/shared';
import type { Address, Hex, LocalAccount } from 'viem';

export interface AttestationDomain {
  chainId: number;
  escrowAddress: Address;
}

export interface AttestationFacts {
  /** The deal's id on chain. */
  dealId: Hex;
  trackingHash: Hex;
  status: keyof typeof DELIVERY_STATUS;
  /** When the courier reported the status. */
  observedAt: Date;
  /** Last second, in chain time, at which the escrow still accepts the signature. */
  deadline: bigint;
}

export function attestationMessage(facts: AttestationFacts): DeliveryAttestationMessage {
  return {
    dealId: facts.dealId,
    trackingHash: facts.trackingHash,
    status: DELIVERY_STATUS[facts.status],
    observedAt: BigInt(Math.max(0, Math.floor(facts.observedAt.getTime() / 1_000))),
    deadline: facts.deadline,
  };
}

/** Signs the attestation as EIP-712 typed data for the escrow of `domain`. */
export function signAttestation(
  account: LocalAccount,
  domain: AttestationDomain,
  message: DeliveryAttestationMessage,
): Promise<Hex> {
  return account.signTypedData(
    rekberinTypedData(
      rekberinDomain(domain.chainId, domain.escrowAddress),
      'DeliveryAttestation',
      message,
    ),
  );
}

/** `chain_txs.args` of the attestation: keyed by ABI name, integers as decimal strings. */
export function attestationTxArgs(message: DeliveryAttestationMessage, signature: Hex): JsonObject {
  return {
    a: {
      dealId: message.dealId,
      trackingHash: message.trackingHash,
      status: message.status,
      observedAt: message.observedAt.toString(),
      deadline: message.deadline.toString(),
    },
    oracleSig: signature,
  };
}
