import { HttpStatus } from '@nestjs/common';
import { verifyMessage, type Address, type Hex } from 'viem';
import { parseSiweMessage, validateSiweMessage } from 'viem/siwe';

import { ApiError } from '../common/api-error.js';

export interface SiweExpectation {
  /** Origin of the web app (`WEB_ORIGIN`): the message's domain is its host, its URI is on it. */
  origin: string;
  chainId: number;
  now: Date;
}

export interface SiweFields {
  /** The address as the message spells it, for signature recovery. */
  address: Address;
  /** The same address in lowercase, as the database stores it. */
  walletAddress: string;
  nonce: string;
}

function originOf(uri: string): string | undefined {
  try {
    return new URL(uri).origin;
  } catch {
    return undefined;
  }
}

/**
 * Checks an EIP-4361 message against this deployment before its signature is checked: the domain
 * and URI must name the web app, the chain must be ours, and the message must be within its
 * validity window. The nonce is checked later, when it is consumed.
 */
export function checkSiweMessage(message: string, expected: SiweExpectation): SiweFields {
  const fields = parseSiweMessage(message);
  const { address, chainId, domain, issuedAt, nonce, uri, version } = fields;
  if (
    address === undefined ||
    chainId === undefined ||
    domain === undefined ||
    issuedAt === undefined ||
    nonce === undefined ||
    uri === undefined ||
    version === undefined
  ) {
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      'SIWE_MESSAGE_INVALID',
      'The sign-in message is not a complete EIP-4361 message',
    );
  }

  const web = new URL(expected.origin);
  const matches =
    validateSiweMessage({
      message: fields,
      domain: web.host,
      chainId: expected.chainId,
      time: expected.now,
    }) &&
    originOf(uri) === web.origin &&
    (fields.scheme === undefined || `${fields.scheme}:` === web.protocol);
  if (!matches) {
    throw new ApiError(
      HttpStatus.UNAUTHORIZED,
      'SIWE_MESSAGE_REJECTED',
      'The sign-in message is for another site or chain, or outside its validity window',
    );
  }

  return { address, walletAddress: address.toLowerCase(), nonce };
}

/**
 * Whether an EOA signed the message (EIP-191). Smart-account signatures (ERC-1271 and ERC-6492)
 * need a chain call and are not accepted yet.
 */
export async function isSignedBy(
  address: Address,
  message: string,
  signature: Hex,
): Promise<boolean> {
  try {
    return await verifyMessage({ address, message, signature });
  } catch {
    // A malformed signature cannot be recovered, which means it was not signed by `address`.
    return false;
  }
}
