import {
  applyDecorators,
  createParamDecorator,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Db, DealStatus } from '@rekberin/db';

import type { AuthContext, AuthRequest } from '../auth/auth.types.js';
import { ApiError } from '../common/api-error.js';
import { DB } from '../db/db.module.js';

export const DEAL_ROLES = ['seller', 'buyer', 'panelist', 'admin'] as const;

/** What a user is to one deal. A user can hold several roles, e.g. buyer and admin. */
export type DealRole = (typeof DEAL_ROLES)[number];

export interface DealAccessContext {
  dealId: string;
  roles: DealRole[];
}

export interface DealRequest extends AuthRequest {
  dealAccess?: DealAccessContext;
}

/** The columns that decide who a user is to a deal. */
export interface DealParties {
  status: DealStatus;
  seller_id: string;
  buyer_id: string | null;
  buyer_address: string | null;
  offer_buyer_address: string | null;
}

const DEAL_ROLES_KEY = 'rekberin:deal-roles';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Seller and buyer roles. The buyer is whoever funded the deal; before that, the wallet a
 * private offer names, but only once the offer is signed: a draft stays the seller's.
 */
export function partyRoles(deal: DealParties, auth: AuthContext): DealRole[] {
  const roles: DealRole[] = [];
  if (deal.seller_id === auth.userId) roles.push('seller');
  const isBuyer =
    deal.buyer_id === auth.userId ||
    deal.buyer_address === auth.walletAddress ||
    (deal.offer_buyer_address === auth.walletAddress && deal.status !== 'draft');
  if (isBuyer) roles.push('buyer');
  return roles;
}

/**
 * Every role the user holds on a deal, or undefined when there is no such deal. Panelists reach
 * a deal once its dispute has a panel review; admins reach every deal.
 */
export async function dealRolesOf(
  db: Db,
  dealId: string,
  auth: AuthContext,
): Promise<DealRole[] | undefined> {
  const deal = await db
    .selectFrom('deals as d')
    .select(['d.status', 'd.seller_id', 'd.buyer_id', 'd.buyer_address', 'd.offer_buyer_address'])
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom('disputes as ds')
            .innerJoin('panel_reviews as pr', 'pr.dispute_id', 'ds.id')
            .select('pr.id')
            .whereRef('ds.deal_id', '=', 'd.id'),
        )
        .as('in_panel_review'),
    )
    .where('d.id', '=', dealId)
    .executeTakeFirst();
  if (deal === undefined) return undefined;

  const roles = partyRoles(deal, auth);
  if (deal.in_panel_review && auth.roles.includes('panelist')) roles.push('panelist');
  if (auth.roles.includes('admin')) roles.push('admin');
  return roles;
}

/**
 * Route guard for `:id` routes: lets the request through only for users who hold one of the
 * roles given to {@link DealAccess}. Users with no role at all get 404, so ids do not reveal
 * which deals exist; users with another role get 403.
 */
@Injectable()
export class DealAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allowed = this.reflector.get<DealRole[] | undefined>(
      DEAL_ROLES_KEY,
      context.getHandler(),
    );
    const request = context.switchToHttp().getRequest<DealRequest>();
    const { auth } = request;
    if (auth === undefined) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Sign in first');
    }

    const param = request.params.id;
    const dealId = typeof param === 'string' && UUID.test(param) ? param.toLowerCase() : undefined;
    const roles = dealId === undefined ? undefined : await dealRolesOf(this.db, dealId, auth);
    if (dealId === undefined || roles === undefined || roles.length === 0) {
      throw new ApiError(HttpStatus.NOT_FOUND, 'DEAL_NOT_FOUND', 'No such deal');
    }
    if (allowed !== undefined && !roles.some((role) => allowed.includes(role))) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'DEAL_ROLE_REQUIRED',
        `Only the ${allowed.join(' or ')} of this deal can do this`,
      );
    }

    request.dealAccess = { dealId, roles };
    return true;
  }
}

/** Runs the route only for users who hold one of `roles` on the deal in `:id`. */
export function DealAccess(...roles: DealRole[]): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(DEAL_ROLES_KEY, roles), UseGuards(DealAccessGuard));
}

/** The deal and the user's roles on it, as {@link DealAccessGuard} found them. */
export const CurrentDeal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): DealAccessContext => {
    const access = context.switchToHttp().getRequest<DealRequest>().dealAccess;
    if (access === undefined) throw new Error('@CurrentDeal() needs @DealAccess() on the route');
    return access;
  },
);
