import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { DiscoveryService } from './discovery.service';

const SearchSchema = z.object({
  query: z.string().trim().min(2).max(200),
  location: z.string().trim().max(200).optional(),
  onlyWithoutWebsite: z.boolean().optional(),
  source: z.enum(['google_maps', 'openstreetmap']).optional(),
});
const ImportSchema = z.object({ placeIds: z.array(z.string().min(1)).min(1).max(60) });

@Controller('discovery')
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Get('status')
  status() {
    return this.discovery.status();
  }

  @Roles('ADMIN', 'SALES')
  @Post('searches')
  search(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SearchSchema)) body: z.infer<typeof SearchSchema>) {
    return this.discovery.search(user, body);
  }

  @Get('searches')
  list(@CurrentUser() user: AuthUser) {
    return this.discovery.list(user.organizationId);
  }

  @Get('searches/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.discovery.get(user.organizationId, id);
  }

  @Roles('ADMIN', 'SALES')
  @Post('searches/:id/import')
  import(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(ImportSchema)) body: z.infer<typeof ImportSchema>) {
    return this.discovery.import(user, id, body.placeIds);
  }
}
