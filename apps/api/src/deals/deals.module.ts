import { Module } from '@nestjs/common';

import { StorageModule } from '../storage/storage.module.js';

import { DealsController } from './deals.controller.js';
import { DealsService } from './deals.service.js';

/** Drafts, listing photos, the signed `Offer` and the shared link (docs/02, "Alur 1"). */
@Module({
  imports: [StorageModule],
  controllers: [DealsController],
  providers: [DealsService],
})
export class DealsModule {}
