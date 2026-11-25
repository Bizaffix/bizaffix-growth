import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ROLES } from '@bizaffix/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';

const AddSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email(),
  role: z.enum(ROLES),
  temporaryPassword: z.string().min(8).max(200),
});
const RoleSchema = z.object({ role: z.enum(ROLES) });

/** Team members of the current organization. Admins add people with a temporary password. */
@Controller('team')
export class TeamController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.prisma.membership.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true, role: true, user: { select: { id: true, name: true, email: true, createdAt: true } } },
      orderBy: { user: { createdAt: 'asc' } },
    });
  }

  @Roles('ADMIN')
  @Post()
  async add(@CurrentUser() user: AuthUser, @Body(new ZodPipe(AddSchema)) body: z.infer<typeof AddSchema>) {
    const email = body.email.toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email }, include: { memberships: true } });
    if (existing?.memberships.some((m) => m.organizationId === user.organizationId)) {
      throw new ConflictException('This person is already a member');
    }
    if (existing) {
      // Existing account: just grant access; never reset someone else's password.
      return this.prisma.membership.create({
        data: { userId: existing.id, organizationId: user.organizationId, role: body.role },
      });
    }
    return this.prisma.user.create({
      data: {
        email,
        name: body.name,
        passwordHash: await bcrypt.hash(body.temporaryPassword, 12),
        memberships: { create: { organizationId: user.organizationId, role: body.role } },
      },
      select: { id: true, email: true, name: true },
    });
  }

  @Roles('ADMIN')
  @Patch(':membershipId')
  async setRole(@CurrentUser() user: AuthUser, @Param('membershipId') id: string, @Body(new ZodPipe(RoleSchema)) body: { role: AuthUser['role'] }) {
    const m = await this.prisma.membership.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!m) throw new NotFoundException('Member not found');
    if (m.role === 'ADMIN' && body.role !== 'ADMIN') await this.assertAnotherAdmin(user.organizationId, id);
    return this.prisma.membership.update({ where: { id }, data: { role: body.role } });
  }

  @Roles('ADMIN')
  @Delete(':membershipId')
  async remove(@CurrentUser() user: AuthUser, @Param('membershipId') id: string) {
    const m = await this.prisma.membership.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!m) throw new NotFoundException('Member not found');
    if (m.role === 'ADMIN') await this.assertAnotherAdmin(user.organizationId, id);
    await this.prisma.membership.delete({ where: { id } });
    return { removed: true };
  }

  private async assertAnotherAdmin(orgId: string, exceptMembershipId: string) {
    const admins = await this.prisma.membership.count({
      where: { organizationId: orgId, role: 'ADMIN', id: { not: exceptMembershipId } },
    });
    if (!admins) throw new BadRequestException('The organization must keep at least one admin');
  }
}
