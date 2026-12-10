import { Global, Module } from '@nestjs/common';
import { MailerService } from '../outreach/mailer.service';

/** One shared SMTP sender (and connection pool) for outreach, booking and account emails. */
@Global()
@Module({ providers: [MailerService], exports: [MailerService] })
export class MailModule {}
