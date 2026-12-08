import { BadRequestException, ConflictException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../outreach/mailer.service';
import { hashResetToken, newResetToken, RESET_REQUEST_COOLDOWN_MS, RESET_TOKEN_TTL_MS, resetEmail, resetLink } from './password-reset';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly mailer: MailerService,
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

  /**
   * Emails a one-time reset link if the account exists. Always resolves the same way,
   * so the response never reveals whether an email is registered.
   */
  async forgotPassword(emailRaw: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: emailRaw.toLowerCase() } });
    if (!user) return;

    const recent = await this.prisma.passwordResetToken.findFirst({
      where: { userId: user.id, createdAt: { gt: new Date(Date.now() - RESET_REQUEST_COOLDOWN_MS) } },
    });
    if (recent) return;

    const token = newResetToken();
    await this.prisma.$transaction([
      // Only the newest link works.
      this.prisma.passwordResetToken.deleteMany({ where: { userId: user.id } }),
      this.prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: hashResetToken(token), expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
      }),
    ]);

    const mail = resetEmail(user.name, resetLink(token));
    // Not awaited: a slow SMTP server would otherwise reveal that the account exists.
    this.mailer
      .send({ to: user.email, ...mail, messageId: this.mailer.newMessageId() })
      .catch((e: Error) => this.logger.error(`Password reset email to user ${user.id} failed: ${e.message}`));
  }

  async resetPassword(token: string, password: string) {
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashResetToken(token) },
      include: { user: { include: { memberships: { orderBy: { id: 'asc' } } } } },
    });
    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('This reset link is invalid or has expired. Please request a new one.');
    }
    const passwordHash = await bcrypt.hash(password, 12);
    await this.prisma.$transaction(async (tx) => {
      // Claiming the token (guarded by usedAt: null) first makes it single-use even if two requests race.
      const claimed = await tx.passwordResetToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
      if (claimed.count === 0) {
        throw new BadRequestException('This reset link is invalid or has expired. Please request a new one.');
      }
      await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
      await tx.passwordResetToken.deleteMany({ where: { userId: record.userId, id: { not: record.id } } });
    });

    const m = record.user.memberships[0];
    if (!m) return { accessToken: null };
    return this.issue(record.userId, m.organizationId, m.role);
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
