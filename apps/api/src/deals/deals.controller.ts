import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  addDealPhotoSchema,
  createDealRequestSchema,
  offerSignatureSchema,
  registerShipmentSchema,
  type AddDealPhotoInput,
  type CreateDealInput,
  type RegisterShipmentInput,
} from '@rekberin/shared';
import type { Request } from 'express';
import type { z } from 'zod';

import { CurrentAuth, OptionalAuth, Public } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';

import { CurrentDeal, DealAccess, type DealAccessContext } from './deal-access.js';
import {
  addPhotoResponseSchema,
  dealIdSchema,
  myDealsQuerySchema,
  myDealsResponseSchema,
  offerResponseSchema,
  partyDealViewSchema,
  publicCodeSchema,
  publicDealViewSchema,
  registerShipmentResponseSchema,
  type AddPhotoResponse,
  type MyDealsQuery,
  type MyDealsResponse,
  type OfferResponse,
  type PartyDealView,
  type PublicDealView,
  type RegisterShipmentResponse,
} from './deals.schemas.js';
import { DealsService } from './deals.service.js';

type OfferSignatureInput = z.output<typeof offerSignatureSchema>;

@ApiTags('deals')
@Controller()
export class DealsController {
  constructor(private readonly deals: DealsService) {}

  /** A seller creates a draft. Amounts are mIDR base units as a decimal string. */
  @Post('deals')
  @ApiCreatedResponse({ standardSchema: partyDealViewSchema })
  create(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: createDealRequestSchema }) body: CreateDealInput,
    @Req() request: Request,
  ): Promise<PartyDealView> {
    return this.deals.create(auth, body, request.ip ?? null);
  }

  @Get('deals/:id')
  @DealAccess('seller', 'buyer', 'panelist', 'admin')
  @ApiOkResponse({ standardSchema: partyDealViewSchema })
  get(
    @Param('id', { schema: dealIdSchema }) _id: string,
    @CurrentAuth() auth: AuthContext,
    @CurrentDeal() access: DealAccessContext,
    @Req() request: Request,
  ): Promise<PartyDealView> {
    return this.deals.partyView(access, auth, request.ip ?? null);
  }

  /** Adds a listing photo to a draft and returns a 5-minute upload URL for it. */
  @Post('deals/:id/media')
  @DealAccess('seller')
  @ApiCreatedResponse({ standardSchema: addPhotoResponseSchema })
  addPhoto(
    @Param('id', { schema: dealIdSchema }) id: string,
    @Body({ schema: addDealPhotoSchema }) body: AddDealPhotoInput,
  ): Promise<AddPhotoResponse> {
    return this.deals.addPhoto(id, body);
  }

  /** The EIP-712 `Offer` for the seller's wallet to sign. */
  @Get('deals/:id/offer')
  @DealAccess('seller')
  @ApiOkResponse({ standardSchema: offerResponseSchema })
  offer(@Param('id', { schema: dealIdSchema }) id: string): Promise<OfferResponse> {
    return this.deals.offer(id);
  }

  /** Stores the seller's signature; the deal then waits for payment at `/d/{publicCode}`. */
  @Post('deals/:id/offer-signature')
  @HttpCode(HttpStatus.OK)
  @DealAccess('seller')
  @ApiOkResponse({ standardSchema: partyDealViewSchema })
  signOffer(
    @Param('id', { schema: dealIdSchema }) id: string,
    @Body({ schema: offerSignatureSchema }) body: OfferSignatureInput,
    @CurrentAuth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<PartyDealView> {
    return this.deals.signOffer(id, auth, body.signature, request.ip ?? null);
  }

  /**
   * Registers the courier and tracking number of a paid deal. Returns the `trackingHash` the
   * seller's wallet then sends to `markShipped`.
   */
  @Post('deals/:id/shipment')
  @HttpCode(HttpStatus.OK)
  @DealAccess('seller')
  @ApiOkResponse({ standardSchema: registerShipmentResponseSchema })
  registerShipment(
    @Param('id', { schema: dealIdSchema }) id: string,
    @Body({ schema: registerShipmentSchema }) body: RegisterShipmentInput,
    @CurrentAuth() auth: AuthContext,
    @Req() request: Request,
  ): Promise<RegisterShipmentResponse> {
    return this.deals.registerShipment(id, auth, body, request.ip ?? null);
  }

  /** The page a buyer opens from the shared link. */
  @Public()
  @Get('d/:code')
  @ApiOkResponse({ standardSchema: publicDealViewSchema })
  publicView(
    @Param('code', { schema: publicCodeSchema }) code: string,
    @OptionalAuth() auth: AuthContext | undefined,
  ): Promise<PublicDealView> {
    return this.deals.publicView(code, auth);
  }

  @Get('me/deals')
  @ApiOkResponse({ standardSchema: myDealsResponseSchema })
  myDeals(
    @CurrentAuth() auth: AuthContext,
    @Query({ schema: myDealsQuerySchema }) query: MyDealsQuery,
  ): Promise<MyDealsResponse> {
    return this.deals.myDeals(auth, query);
  }
}
