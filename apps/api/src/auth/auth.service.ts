import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  /** Creates a user, a new organization, and makes the user its ADMIN. */
  async register(input: { name: string; email: string; password: string; organizationName: string }) {
    const email = input.email.toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('Email already registered');
    }
    const passwordHash = await bcrypt.hash(input.password, 12);
    const user = await this.prisma.user.create({
      data: {
        email,
        name: input.name,
        passwordHash,
        memberships: {
          create: { role: 'ADMIN', organization: { create: { name: input.organizationName } } },
        },
      },
      include: { memberships: true },
    });
    const m = user.memberships[0];
    return this.issue(user.id, m.organizationId, m.role);
  }

  async login(emailRaw: string, password: string) {
    const user = await this.prisma.user.findUnique({
      where: { email: emailRaw.toLowerCase() },
      include: { memberships: { orderBy: { id: 'asc' } } },
    });
    if (!user || !(await bcrypt.compare(password, user.passwordHash)) || !user.memberships.length) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const m = user.memberships[0];
    return this.issue(user.id, m.organizationId, m.role);
  }

  async me(userId: string, organizationId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        memberships: {
          where: { organizationId },
          select: { role: true, organization: { select: { id: true, name: true } } },
        },
      },
    });
    const m = user.memberships[0];
    return { id: user.id, name: user.name, email: user.email, role: m?.role, organization: m?.organization };
  }

  private async issue(userId: string, organizationId: string, role: string) {
    const accessToken = await this.jwt.signAsync({ sub: userId, org: organizationId, role });
    return { accessToken };
  }
}
