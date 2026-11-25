import { Controller, Param, Post } from '@nestjs/common';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { IntelService } from './intel.service';

@Controller('leads/:id')
export class IntelController {
  constructor(private readonly intel: IntelService) {}

  @Roles('ADMIN', 'SALES')
  @Post('research')
  research(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.intel.enqueue({ kind: 'research', organizationId: user.organizationId, leadId: id, thenQualify: true });
  }

  @Roles('ADMIN', 'SALES')
  @Post('qualify')
  qualify(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.intel.enqueue({ kind: 'qualify', organizationId: user.organizationId, leadId: id });
  }
}
