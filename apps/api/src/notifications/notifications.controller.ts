import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';

import {
  markNotificationsReadResponseSchema,
  markNotificationsReadSchema,
  notificationsQuerySchema,
  notificationsResponseSchema,
  type MarkNotificationsReadInput,
  type MarkNotificationsReadResponse,
  type NotificationsQuery,
  type NotificationsResponse,
} from './notifications.schemas.js';
import { NotificationsService } from './notifications.service.js';

@ApiTags('notifications')
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /** The signed-in user's in-app notifications, newest first, with the unread count. */
  @Get()
  @ApiOkResponse({ standardSchema: notificationsResponseSchema })
  list(
    @CurrentAuth() auth: AuthContext,
    @Query({ schema: notificationsQuerySchema }) query: NotificationsQuery,
  ): Promise<NotificationsResponse> {
    return this.notifications.list(auth, query);
  }

  /** Marks notifications read: the ones named, or every unread one. */
  @Post('read')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: markNotificationsReadResponseSchema })
  markRead(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: markNotificationsReadSchema }) body: MarkNotificationsReadInput,
  ): Promise<MarkNotificationsReadResponse> {
    return this.notifications.markRead(auth, body);
  }
}
