import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const CACHE_MS = 30_000;

/**
 * Tells the JWT guard whether a login token is still current. Each token carries the user's
 * tokenVersion at sign-in; changing the password bumps it, which signs out every session.
 * Versions are cached briefly so most requests skip the database.
 */
@Injectable()
export class SessionVersionService {
  private readonly cache = new Map<string, { version: number | null; until: number }>();

  constructor(private readonly prisma: PrismaService) {}

  /** The user's current version, or null if the user no longer exists. */
  async current(userId: string): Promise<number | null> {
    const now = Date.now();
    const hit = this.cache.get(userId);
    if (hit && hit.until > now) return hit.version;
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
    const version = user?.tokenVersion ?? null;
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(userId, { version, until: now + CACHE_MS });
    return version;
  }

  /** Call after bumping a user's tokenVersion so this process stops accepting old tokens at once. */
  forget(userId: string) {
    this.cache.delete(userId);
  }
}
