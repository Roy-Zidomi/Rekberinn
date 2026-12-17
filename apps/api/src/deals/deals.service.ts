import { randomBytes, randomUUID } from 'node:crypto';

import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  bytesToHex,
  enqueueJob,
  hexToBytes,
  sql,
  type Db,
  type Deals,
  type Json,
  type Selectable,
} from '@rekberin/db';
import {
  buildTerms,
  canonicalTerms,
  computeDealId,
  DEAL_PHOTO_MAX_COUNT,
  DEAL_PHOTO_MIME_TYPES,
  dealTimeParams,
  hashTerms,
  MIDR_DECIMALS,
  offerExpireIdempotencyKey,
  offerTypedDataToJson,
  rekberinDomain,
  rekberinTypedData,
  type AddDealPhotoInput,
  type CourierCode,
  type CreateDealInput,
  type DealPhotoMimeType,
  type DealTerms,
  type DealTimeParams,
  type DealWindows,
  type OfferMessage,
  type RegisterShipmentInput,
  type RekberinDomain,
} from '@rekberin/shared';
import { decryptString, encrypt, trackingHash, trackingNumberAad } from '@rekberin/shared/crypto';
import { verifyTypedData, zeroAddress, type Address, type Hex } from 'viem';

import { recordAudit } from '../audit/audit.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ApiError, type ErrorDetail } from '../common/api-error.js';
import { ENV, type Env } from '../config/env.js';
import { DB } from '../db/db.module.js';
import { StorageService } from '../storage/storage.service.js';

import { partyRoles, type DealAccessContext, type DealRole } from './deal-access.js';
import type {
  AddPhotoResponse,
  MyDealsQuery,
  MyDealsResponse,
  OfferResponse,
  PartyDealView,
  PublicDealView,
  RegisterShipmentResponse,
} from './deals.schemas.js';
import { generatePublicCode } from './public-code.js';

type DealRow = Selectable<Deals> & { seller_address: string };

type ShipmentView = NonNullable<PartyDealView['shipment']>;

interface PhotoRow {
  id: string;
  position: number;
  storage_key: string;
  mime_type: string;
  sha256: Buffer;
}

/** A clash of 8-character codes is astronomically rare; a few retries settle it. */
const PUBLIC_CODE_ATTEMPTS = 5;

const WINDOW_NAMES = ['ship', 'delivery', 'inspection'] as const;

/** Courier events shown with a shipment: the latest ones, which are the ones that matter. */
const SHIPMENT_EVENTS_SHOWN = 100;

function validationFailed(details: ErrorDetail[]): ApiError {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    'Request validation failed',
    details,
  );
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === constraint
  );
}

/** The seller's windows, defaulted and checked against the bounds of the running mode. */
function resolveWindows(
  params: DealTimeParams,
  requested: CreateDealInput['windows'],
): DealWindows {
  const windows: DealWindows = {
    ship: requested?.ship ?? params.defaultWindows.ship,
    delivery: requested?.delivery ?? params.defaultWindows.delivery,
    inspection: requested?.inspection ?? params.defaultWindows.inspection,
  };
  const details = WINDOW_NAMES.filter(
    (name) => windows[name] < params.minWindow || windows[name] > params.maxWindow,
  ).map((name) => ({
    path: `windows.${name}`,
    message: `Expected ${String(params.minWindow)} to ${String(params.maxWindow)} seconds`,
  }));
  if (details.length > 0) throw validationFailed(details);
  return windows;
}

/** Courier codes in `shipments` passed the request schema when they were written. */
function courierCodeOf(value: string): CourierCode {
  return value as CourierCode;
}

function photoMimeType(value: string): DealPhotoMimeType {
  const type = DEAL_PHOTO_MIME_TYPES.find((candidate) => candidate === value);
  if (type === undefined) throw new Error(`Unexpected photo type ${value}`);
  return type;
}

/** Terms go into jsonb as their canonical text, the exact bytes `termsHash` covers. */
function termsJson(terms: DealTerms) {
  return sql<Json>`${canonicalTerms(terms)}::jsonb`;
}

/** Addresses in `deals` pass the `eth_address` domain check, so they are well formed. */
function asAddress(value: string): Address {
  return value as Address;
}

function domainOf(deal: DealRow): RekberinDomain {
  return rekberinDomain(deal.chain_id, asAddress(deal.escrow_address));
}

/** The `Offer` exactly as the seller signs it and the escrow checks it. */
function offerMessageOf(deal: DealRow): OfferMessage {
  return {
    seller: asAddress(deal.seller_address),
    buyer: deal.offer_buyer_address === null ? zeroAddress : asAddress(deal.offer_buyer_address),
    token: asAddress(deal.token_address),
    amount: BigInt(deal.amount),
    dealRef: bytesToHex(deal.deal_ref),
    termsHash: bytesToHex(deal.terms_hash),
    shipWindow: deal.ship_window_sec,
    deliveryWindow: deal.delivery_window_sec,
    inspectionWindow: deal.inspection_window_sec,
    // Stored on a whole second, so this is exact.
    expiry: BigInt(Math.floor(deal.offer_expires_at.getTime() / 1000)),
  };
}

@Injectable()
export class DealsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly storage: StorageService,
  ) {}

  /** Creates a draft: the terms, their hash and the on-chain deal id are fixed here. */
  async create(
    auth: AuthContext,
    input: CreateDealInput,
    ip: string | null,
  ): Promise<PartyDealView> {
    const params = dealTimeParams(this.env.DEMO_MODE);
    const windows = resolveWindows(params, input.windows);
    if (input.buyerAddress === auth.walletAddress) {
      // fund() reverts with SelfDeal when the buyer is the seller.
      throw validationFailed([{ path: 'buyerAddress', message: 'The buyer cannot be the seller' }]);
    }

    const dealRef = randomBytes(32);
    const onchainDealId = computeDealId(asAddress(auth.walletAddress), bytesToHex(dealRef));
    const terms = buildTerms({
      title: input.title,
      description: input.description,
      category: input.category,
      photos: [],
    });

    for (let attempt = 1; attempt <= PUBLIC_CODE_ATTEMPTS; attempt += 1) {
      try {
        const dealId = await this.db.transaction().execute(async (trx) => {
          const { id } = await trx
            .insertInto('deals')
            .values({
              public_code: generatePublicCode(),
              seller_id: auth.userId,
              title: input.title,
              description: input.description,
              category: input.category,
              chain_id: this.env.CHAIN_ID,
              escrow_address: this.env.ESCROW_ADDRESS,
              token_address: this.env.MIDR_ADDRESS,
              token_decimals: MIDR_DECIMALS,
              amount: input.amount.toString(),
              deal_ref: dealRef,
              onchain_deal_id: hexToBytes(onchainDealId),
              offer_buyer_address: input.buyerAddress ?? null,
              terms: termsJson(terms),
              terms_hash: hexToBytes(hashTerms(terms)),
              ship_window_sec: windows.ship,
              delivery_window_sec: windows.delivery,
              inspection_window_sec: windows.inspection,
              // A whole second, so Offer.expiry (unix seconds) matches it exactly.
              offer_expires_at: sql<Date>`date_trunc('second', now()) + make_interval(secs => ${params.offerTtl})`,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await recordAudit(trx, {
            actorUserId: auth.userId,
            actorKind: 'user',
            action: 'deal.create',
            entityType: 'deal',
            entityId: id,
            data: { onchainDealId, amount: input.amount.toString() },
            ip,
          });
          return id;
        });
        return await this.partyView({ dealId, roles: ['seller'] }, auth, ip);
      } catch (error) {
        if (attempt < PUBLIC_CODE_ATTEMPTS && isUniqueViolation(error, 'deals_public_code_key')) {
          continue;
        }
        throw error;
      }
    }
    throw new Error('unreachable: the last attempt either returns or throws');
  }

  /**
   * Adds or replaces a listing photo of a draft and returns its upload URL. The photo's SHA-256
   * goes into the terms at once, and the URL only accepts bytes with that hash.
   */
  async addPhoto(dealId: string, input: AddDealPhotoInput): Promise<AddPhotoResponse> {
    const sha256 = hexToBytes(input.sha256);
    const key = `deals/${dealId}/photos/${randomUUID()}`;

    const { photo, termsHash } = await this.db.transaction().execute(async (trx) => {
      // The row lock serialises photo changes and signing for this deal.
      const deal = await trx
        .selectFrom('deals')
        .select(['id', 'status', 'title', 'description', 'category'])
        .where('id', '=', dealId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (deal.status !== 'draft') {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'DEAL_NOT_DRAFT',
          'Photos can change only while the deal is a draft',
        );
      }

      const taken = new Set(
        (
          await trx
            .selectFrom('deal_media')
            .select('position')
            .where('deal_id', '=', dealId)
            .execute()
        ).map((row) => row.position),
      );
      const position =
        input.position ??
        Array.from({ length: DEAL_PHOTO_MAX_COUNT }, (_, index) => index).find(
          (index) => !taken.has(index),
        );
      if (position === undefined) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'PHOTO_LIMIT_REACHED',
          `A deal has at most ${String(DEAL_PHOTO_MAX_COUNT)} photos`,
        );
      }

      // Re-adding a position replaces its photo, e.g. after an upload URL ran out.
      const saved = await trx
        .insertInto('deal_media')
        .values({ deal_id: dealId, position, storage_key: key, mime_type: input.mimeType, sha256 })
        .onConflict((conflict) =>
          conflict
            .columns(['deal_id', 'position'])
            .doUpdateSet({ storage_key: key, mime_type: input.mimeType, sha256 }),
        )
        .returning(['id', 'position'])
        .executeTakeFirstOrThrow();

      const photos = await trx
        .selectFrom('deal_media')
        .select(['position', 'mime_type', 'sha256'])
        .where('deal_id', '=', dealId)
        .execute();
      const terms = buildTerms({
        title: deal.title,
        description: deal.description,
        category: deal.category,
        photos: photos.map((row) => ({
          position: row.position,
          sha256: bytesToHex(row.sha256),
          mimeType: photoMimeType(row.mime_type),
        })),
      });
      const hash = hashTerms(terms);
      await trx
        .updateTable('deals')
        .set({ terms: termsJson(terms), terms_hash: hexToBytes(hash) })
        .where('id', '=', dealId)
        .execute();
      return { photo: saved, termsHash: hash };
    });

    const upload = await this.storage.presignUpload({
      key,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      sha256,
    });
    return {
      photo: {
        id: photo.id,
        position: photo.position,
        mimeType: input.mimeType,
        sha256: input.sha256,
      },
      termsHash,
      upload: { ...upload, expiresAt: upload.expiresAt.toISOString() },
    };
  }

  /** The `Offer` typed data for the seller's wallet. A draft must have every photo uploaded. */
  async offer(dealId: string): Promise<OfferResponse> {
    const deal = await this.loadDeal(dealId);
    if (deal.status === 'draft') await this.assertPhotosUploaded(dealId);
    return {
      typedData: offerTypedDataToJson(domainOf(deal), offerMessageOf(deal)),
      signature: deal.seller_signature === null ? null : bytesToHex(deal.seller_signature),
    };
  }

  /**
   * Stores the seller's signature and publishes the link. The signature must recover to the
   * seller over the offer as it stands now; the expiry job is queued in the same transaction.
   */
  async signOffer(
    dealId: string,
    auth: AuthContext,
    signature: Hex,
    ip: string | null,
  ): Promise<PartyDealView> {
    const deal = await this.loadDeal(dealId);
    const stored = deal.seller_signature === null ? null : bytesToHex(deal.seller_signature);
    if (deal.status === 'awaiting_payment' && stored === signature) {
      // The same signature again, e.g. a retried request.
      return this.partyView({ dealId, roles: ['seller'] }, auth, ip);
    }
    if (deal.status !== 'draft') {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'DEAL_NOT_DRAFT',
        'The offer is already signed or closed',
      );
    }
    if (deal.offer_expires_at.getTime() <= Date.now()) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'OFFER_EXPIRED',
        'The offer expired before it was signed',
      );
    }
    await this.assertPhotosUploaded(dealId);

    const typedData = rekberinTypedData(domainOf(deal), 'Offer', offerMessageOf(deal));
    const valid = await verifyTypedData({
      ...typedData,
      address: asAddress(deal.seller_address),
      signature,
    }).catch(() => false);
    if (!valid) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'OFFER_SIGNATURE_INVALID',
        "The signature is not the seller's signature over this offer",
      );
    }

    await this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('deals')
        .set({ seller_signature: hexToBytes(signature), status: 'awaiting_payment' })
        .where('id', '=', dealId)
        .where('status', '=', 'draft')
        // A photo added since the offer was read changes the hash: the signature no longer fits.
        .where('terms_hash', '=', deal.terms_hash)
        .where('offer_expires_at', '>', sql<Date>`now()`)
        .returning('offer_expires_at')
        .executeTakeFirst();
      if (updated === undefined) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'DEAL_CHANGED',
          'The deal changed while it was being signed; read the offer again',
        );
      }
      await enqueueJob(trx, {
        queue: 'offer.expire',
        payload: { dealId },
        idempotencyKey: offerExpireIdempotencyKey(dealId),
        runAt: new Date(updated.offer_expires_at.getTime() + 1000),
      });
      await recordAudit(trx, {
        actorUserId: auth.userId,
        actorKind: 'user',
        action: 'deal.offer_signed',
        entityType: 'deal',
        entityId: dealId,
        data: {
          termsHash: bytesToHex(deal.terms_hash),
          onchainDealId: bytesToHex(deal.onchain_deal_id),
        },
        ip,
      });
    });
    return this.partyView({ dealId, roles: ['seller'] }, auth, ip);
  }

  /**
   * Registers the parcel of a paid deal and returns the `trackingHash` for the seller's
   * `markShipped`. The tracking number is stored encrypted and bound to the deal. Until the escrow
   * records the shipment the seller may correct it, or the destination city; the same number and
   * city again is a retried request. A number another deal already used is refused, as the escrow
   * would refuse it.
   */
  async registerShipment(
    dealId: string,
    auth: AuthContext,
    input: RegisterShipmentInput,
    ip: string | null,
  ): Promise<RegisterShipmentResponse> {
    const hash = trackingHash(this.env.TRACKING_HMAC_KEY, input.courierCode, input.trackingNumber);
    try {
      await this.db.transaction().execute(async (trx) => {
        const deal = await trx
          .selectFrom('deals')
          .select('status')
          .where('id', '=', dealId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        const existing = await trx
          .selectFrom('shipments')
          .select(['tracking_hash', 'status', 'destination_city'])
          .where('deal_id', '=', dealId)
          .executeTakeFirst();
        if (
          existing !== undefined &&
          bytesToHex(existing.tracking_hash) === hash &&
          (existing.destination_city === input.destinationCity || existing.status !== 'registered')
        ) {
          return;
        }
        if (
          deal.status !== 'funded' ||
          (existing !== undefined && existing.status !== 'registered')
        ) {
          throw new ApiError(
            HttpStatus.CONFLICT,
            'DEAL_NOT_FUNDED',
            'Only a paid deal that is not shipped yet takes a tracking number',
          );
        }

        const values = {
          courier_code: input.courierCode,
          tracking_number_enc: encrypt(
            this.env.ENCRYPTION_KEY,
            input.trackingNumber,
            trackingNumberAad(dealId),
          ),
          tracking_hash: hexToBytes(hash),
          destination_city: input.destinationCity,
        };
        if (existing === undefined) {
          await trx
            .insertInto('shipments')
            .values({ deal_id: dealId, ...values })
            .execute();
        } else {
          await trx.updateTable('shipments').set(values).where('deal_id', '=', dealId).execute();
        }
        await recordAudit(trx, {
          actorUserId: auth.userId,
          actorKind: 'user',
          action: 'deal.shipment_registered',
          entityType: 'deal',
          entityId: dealId,
          // The hash only: tracking numbers never go into logs or audit data.
          data: { courierCode: input.courierCode, trackingHash: hash },
          ip,
        });
      });
      const shipment = await this.shipmentOf(dealId);
      if (shipment === null) throw new Error(`The shipment of deal ${dealId} vanished`);
      return { trackingHash: hash, shipment };
    } catch (error) {
      if (isUniqueViolation(error, 'shipments_tracking_hash_key')) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'TRACKING_ALREADY_USED',
          'Another deal already used this tracking number',
        );
      }
      throw error;
    }
  }

  /** The full deal for a party, panelist or admin. Staff views are audited. */
  async partyView(
    access: DealAccessContext,
    auth: AuthContext,
    ip: string | null,
  ): Promise<PartyDealView> {
    const deal = await this.loadDeal(access.dealId);
    const isParty = access.roles.includes('seller') || access.roles.includes('buyer');
    if (!isParty) {
      await recordAudit(this.db, {
        actorUserId: auth.userId,
        actorKind: access.roles.includes('panelist') ? 'panelist' : 'admin',
        action: 'deal.view',
        entityType: 'deal',
        entityId: deal.id,
        ip,
      });
    }
    return this.view(deal, access.roles);
  }

  /** The shared link. Drafts have no link yet; the signed offer is included while it can be paid. */
  async publicView(code: string, auth: AuthContext | undefined): Promise<PublicDealView> {
    const deal = await this.dealQuery()
      .where('d.public_code', '=', code)
      .where('d.status', '!=', 'draft')
      .executeTakeFirst();
    if (deal === undefined) {
      throw new ApiError(HttpStatus.NOT_FOUND, 'DEAL_NOT_FOUND', 'No deal has this link');
    }
    const view = await this.view(deal, auth === undefined ? [] : partyRoles(deal, auth));
    const offer =
      deal.status === 'awaiting_payment' && deal.seller_signature !== null
        ? {
            typedData: offerTypedDataToJson(domainOf(deal), offerMessageOf(deal)),
            signature: bytesToHex(deal.seller_signature),
          }
        : null;
    return { ...view, offer };
  }

  /** The user's deals, newest first: as seller, and as buyer once an offer is out. */
  async myDeals(auth: AuthContext, query: MyDealsQuery): Promise<MyDealsResponse> {
    const rows = await this.db
      .selectFrom('deals as d')
      .select([
        'd.id',
        'd.public_code',
        'd.status',
        'd.title',
        'd.category',
        'd.amount',
        'd.offer_expires_at',
        'd.created_at',
        'd.seller_id',
      ])
      .where((eb) => {
        const asSeller = eb('d.seller_id', '=', auth.userId);
        const asBuyer = eb.or([
          eb('d.buyer_id', '=', auth.userId),
          eb('d.buyer_address', '=', auth.walletAddress),
          eb.and([
            eb('d.offer_buyer_address', '=', auth.walletAddress),
            eb('d.status', '!=', 'draft'),
          ]),
        ]);
        if (query.role === 'seller') return asSeller;
        if (query.role === 'buyer') return asBuyer;
        return eb.or([asSeller, asBuyer]);
      })
      .$if(query.before !== undefined, (qb) =>
        qb.where(
          sql<boolean>`(d.created_at, d.id) < (select created_at, id from deals where id = ${query.before ?? null})`,
        ),
      )
      .orderBy('d.created_at', 'desc')
      .orderBy('d.id', 'desc')
      .limit(query.limit)
      .execute();

    return {
      deals: rows.map((row) => ({
        id: row.id,
        publicCode: row.public_code,
        role: row.seller_id === auth.userId ? 'seller' : 'buyer',
        status: row.status,
        title: row.title,
        category: row.category,
        amount: row.amount,
        offerExpiresAt: row.offer_expires_at.toISOString(),
        createdAt: row.created_at.toISOString(),
      })),
    };
  }

  private dealQuery() {
    return this.db
      .selectFrom('deals as d')
      .innerJoin('users as s', 's.id', 'd.seller_id')
      .selectAll('d')
      .select('s.wallet_address as seller_address');
  }

  private loadDeal(dealId: string): Promise<DealRow> {
    return this.dealQuery().where('d.id', '=', dealId).executeTakeFirstOrThrow();
  }

  private photosOf(dealId: string): Promise<PhotoRow[]> {
    return this.db
      .selectFrom('deal_media')
      .select(['id', 'position', 'storage_key', 'mime_type', 'sha256'])
      .where('deal_id', '=', dealId)
      .orderBy('position')
      .execute();
  }

  /** Every listed photo must be in storage with its hash before the offer can be signed. */
  private async assertPhotosUploaded(dealId: string): Promise<void> {
    const photos = await this.photosOf(dealId);
    const uploaded = await Promise.all(
      photos.map((photo) => this.storage.hasUpload(photo.storage_key, photo.sha256)),
    );
    const missing = photos.filter((_, index) => !uploaded[index]);
    if (missing.length > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'PHOTOS_NOT_UPLOADED',
        'Upload every photo before signing the offer',
        missing.map((photo) => ({
          path: `photos.${String(photo.position)}`,
          message: 'Not uploaded yet',
        })),
      );
    }
  }

  private async view(deal: DealRow, viewerRoles: DealRole[]): Promise<PartyDealView> {
    const photos = await this.photosOf(deal.id);
    const shipment = viewerRoles.length === 0 ? null : await this.shipmentOf(deal.id);
    return {
      id: deal.id,
      publicCode: deal.public_code,
      status: deal.status,
      title: deal.title,
      description: deal.description,
      category: deal.category,
      amount: deal.amount,
      token: { address: deal.token_address, decimals: deal.token_decimals },
      chainId: deal.chain_id,
      escrowAddress: deal.escrow_address,
      onchainDealId: bytesToHex(deal.onchain_deal_id),
      dealRef: bytesToHex(deal.deal_ref),
      termsHash: bytesToHex(deal.terms_hash),
      sellerAddress: deal.seller_address,
      offerBuyerAddress: deal.offer_buyer_address,
      buyerAddress: deal.buyer_address,
      windows: {
        ship: deal.ship_window_sec,
        delivery: deal.delivery_window_sec,
        inspection: deal.inspection_window_sec,
      },
      offerExpiresAt: deal.offer_expires_at.toISOString(),
      photos: await Promise.all(
        photos.map(async (photo) => ({
          id: photo.id,
          position: photo.position,
          mimeType: photoMimeType(photo.mime_type),
          sha256: bytesToHex(photo.sha256),
          url: await this.storage.presignDownload(photo.storage_key),
        })),
      ),
      shipment,
      createdAt: deal.created_at.toISOString(),
      viewerRoles,
    };
  }

  /**
   * The deal's parcel with its tracking number decrypted and the courier's history, for viewers
   * with a role only: the history may name the person who received the parcel.
   */
  private async shipmentOf(dealId: string): Promise<ShipmentView | null> {
    const row = await this.db
      .selectFrom('shipments')
      .select([
        'id',
        'courier_code',
        'tracking_number_enc',
        'status',
        'destination_city',
        'last_checked_at',
        'delivered_at',
      ])
      .where('deal_id', '=', dealId)
      .executeTakeFirst();
    if (row === undefined) return null;
    // The latest events, should a courier report an unusually long history.
    const events = await this.db
      .selectFrom('shipment_events')
      .select(['occurred_at', 'status_text', 'location'])
      .where('shipment_id', '=', row.id)
      .orderBy('occurred_at', 'desc')
      .orderBy('id', 'desc')
      .limit(SHIPMENT_EVENTS_SHOWN)
      .execute();
    return {
      courierCode: courierCodeOf(row.courier_code),
      trackingNumber: decryptString(
        this.env.ENCRYPTION_KEY,
        row.tracking_number_enc,
        trackingNumberAad(dealId),
      ),
      status: row.status,
      destinationCity: row.destination_city,
      lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
      deliveredAt: row.delivered_at?.toISOString() ?? null,
      events: events.reverse().map((event) => ({
        occurredAt: event.occurred_at.toISOString(),
        description: event.status_text,
        location: event.location,
      })),
    };
  }
}
