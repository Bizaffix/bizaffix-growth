import { BadRequestException, ConflictException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../outreach/mailer.service';
import { hashResetToken, newResetToken, RESET_REQUEST_COOLDOWN_MS, RESET_TOKEN_TTL_MS, resetEmail, resetLink, resetEmailHourlyLimit } from './password-reset';
import { RateLimiter } from './rate-limiter';
import { SessionVersionService } from './session-version.service';

const INVALID_LINK = 'This reset link is invalid or has expired. Please request a new one.';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Caps reset emails across all accounts so the form can't be used to burn the sending domain. */
  private readonly resetEmails = new RateLimiter(resetEmailHourlyLimit(), 60 * 60 * 1000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly mailer: MailerService,
    private readonly sessions: SessionVersionService,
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
    return this.issue(user.id, m.organizationId, m.role, user.tokenVersion);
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
    return this.issue(user.id, m.organizationId, m.role, user.tokenVersion);
  }

  /**
   * Starts emailing a one-time reset link if the account exists, and returns at once.
   * All the work, including the account lookup, happens after the response, so neither the
   * response nor its timing reveals whether an email is registered.
   */
  forgotPassword(emailRaw: string): void {
    this.sendResetLink(emailRaw.toLowerCase()).catch((e: Error) => this.logger.error(`Password reset request failed: ${e.message}`));
  }

  private async sendResetLink(email: string) {
    // Housekeeping: drop links nobody used.
    await this.prisma.passwordResetToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });

    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true, name: true, email: true } });
    if (!user) return;

    // Atomic cooldown: only one of several concurrent requests can move the timestamp forward.
    const now = new Date();
    const claimed = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        OR: [{ passwordResetRequestedAt: null }, { passwordResetRequestedAt: { lt: new Date(now.getTime() - RESET_REQUEST_COOLDOWN_MS) } }],
      },
      data: { passwordResetRequestedAt: now },
    });
    if (claimed.count === 0) return;

    if (!this.resetEmails.take('all')) {
      this.logger.warn('Hourly password reset email limit reached; request ignored (PASSWORD_RESET_HOURLY_LIMIT)');
      return;
    }

    const token = newResetToken();
    await this.prisma.$transaction([
      // Only the newest link works.
      this.prisma.passwordResetToken.deleteMany({ where: { userId: user.id } }),
      this.prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: hashResetToken(token), expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS) },
      }),
    ]);

    const mail = resetEmail(user.name, resetLink(token));
    try {
      await this.mailer.send({ to: user.email, ...mail, messageId: this.mailer.newMessageId() });
    } catch (e) {
      this.logger.error(`Password reset email to user ${user.id} failed: ${(e as Error).message}`);
    }
  }

  /** Sets a new password from a reset link, signs out every other session, and signs this one in. */
  async resetPassword(token: string, password: string) {
    const record = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash: hashResetToken(token) } });
    if (!record || record.expiresAt < new Date()) throw new BadRequestException(INVALID_LINK);

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await this.prisma.$transaction(async (tx) => {
      // Deleting the token is the claim: if two requests race, only one deletes it.
      const claimed = await tx.passwordResetToken.deleteMany({ where: { id: record.id, expiresAt: { gte: new Date() } } });
      if (claimed.count === 0) throw new BadRequestException(INVALID_LINK);
      await tx.passwordResetToken.deleteMany({ where: { userId: record.userId } });
      return tx.user.update({
        where: { id: record.userId },
        data: { passwordHash, tokenVersion: { increment: 1 } },
        include: { memberships: { orderBy: { id: 'asc' } } },
      });
    });
    this.sessions.forget(user.id);

    const m = user.memberships[0];
    if (!m) return { accessToken: null };
    return this.issue(user.id, m.organizationId, m.role, user.tokenVersion);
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

  private async issue(userId: string, organizationId: string, role: string, tokenVersion: number) {
    const accessToken = await this.jwt.signAsync({ sub: userId, org: organizationId, role, ver: tokenVersion });
    return { accessToken };
  }
}
