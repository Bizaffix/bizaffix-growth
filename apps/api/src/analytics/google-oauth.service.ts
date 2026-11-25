import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { decrypt, encrypt } from '../common/crypto';

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/analytics.readonly',
  'https://www.googleapis.com/auth/webmasters.readonly',
];

/** Google OAuth 2.0 (web server flow) with offline access, plus cached access tokens. */
@Injectable()
export class GoogleOAuthService {
  private readonly tokenCache = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  get configured() {
    return !!(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET && process.env.ENCRYPTION_KEY);
  }

  private get redirectUri() {
    return process.env.GOOGLE_OAUTH_REDIRECT_URI ?? `http://localhost:${process.env.API_PORT ?? 4000}/api/integrations/google/callback`;
  }

  private assertConfigured() {
    if (!this.configured) {
      throw new ServiceUnavailableException('Google OAuth is not configured (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, ENCRYPTION_KEY)');
    }
  }

  async authUrl(organizationId: string, userId: string) {
    this.assertConfigured();
    // Signed, short-lived state ties the callback to this org/user and prevents CSRF.
    const state = await this.jwt.signAsync({ org: organizationId, sub: userId, purpose: 'google-oauth' }, { expiresIn: '10m' });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: process.env.GOOGLE_OAUTH_CLIENT_ID!,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    }).toString();
    return { url: url.toString() };
  }

  async handleCallback(code: string, state: string) {
    this.assertConfigured();
    let payload: { org: string; sub: string; purpose: string };
    try {
      payload = await this.jwt.verifyAsync(state);
    } catch {
      throw new BadRequestException('Invalid or expired OAuth state');
    }
    if (payload.purpose !== 'google-oauth') throw new BadRequestException('Invalid OAuth state');

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_OAUTH_CLIENT_ID!,
        client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET!,
        redirect_uri: this.redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    const tok: any = await res.json();
    if (!res.ok) throw new BadRequestException(`Google token exchange failed: ${tok.error_description ?? tok.error}`);
    if (!tok.refresh_token) throw new BadRequestException('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and try again.');

    const info: any = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: `Bearer ${tok.access_token}` },
    })).json();
    const email = String(info.email ?? 'unknown');

    const conn = await this.prisma.googleConnection.upsert({
      where: { organizationId_email: { organizationId: payload.org, email } },
      create: {
        organizationId: payload.org,
        email,
        refreshTokenEncrypted: encrypt(tok.refresh_token),
        scopes: tok.scope ?? GOOGLE_SCOPES.join(' '),
        connectedById: payload.sub,
      },
      update: { refreshTokenEncrypted: encrypt(tok.refresh_token), scopes: tok.scope ?? GOOGLE_SCOPES.join(' ') },
    });
    this.tokenCache.set(conn.id, { token: tok.access_token, expiresAt: Date.now() + (tok.expires_in - 60) * 1000 });
    return conn;
  }

  async accessToken(organizationId: string, connectionId: string): Promise<string> {
    const cached = this.tokenCache.get(connectionId);
    if (cached && cached.expiresAt > Date.now()) return cached.token;
    const conn = await this.prisma.googleConnection.findFirst({ where: { id: connectionId, organizationId } });
    if (!conn) throw new NotFoundException('Google connection not found');
    this.assertConfigured();

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_OAUTH_CLIENT_ID!,
        client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET!,
        refresh_token: decrypt(conn.refreshTokenEncrypted),
        grant_type: 'refresh_token',
      }),
    });
    const tok: any = await res.json();
    if (!res.ok) throw new ServiceUnavailableException(`Google token refresh failed (${tok.error}). Reconnect the Google account.`);
    this.tokenCache.set(connectionId, { token: tok.access_token, expiresAt: Date.now() + (tok.expires_in - 60) * 1000 });
    return tok.access_token;
  }

  list(organizationId: string) {
    return this.prisma.googleConnection.findMany({
      where: { organizationId },
      select: { id: true, email: true, scopes: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  async disconnect(organizationId: string, id: string) {
    const conn = await this.prisma.googleConnection.findFirst({ where: { id, organizationId } });
    if (!conn) throw new NotFoundException('Google connection not found');
    try {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: decrypt(conn.refreshTokenEncrypted) }),
      });
    } catch {
      /* revoke is best-effort */
    }
    this.tokenCache.delete(id);
    await this.prisma.googleConnection.delete({ where: { id } });
    return { disconnected: true };
  }
}
