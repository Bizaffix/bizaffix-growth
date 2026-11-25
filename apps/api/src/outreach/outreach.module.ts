import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { OUTREACH_QUEUE } from './outreach.constants';
import { OutreachController } from './outreach.controller';
import { OutreachPublicController } from './public.controller';
import { OutreachProcessor } from './outreach.processor';
import { OutreachEngine } from './engine.service';
import { InboxService } from './inbox.service';
import { MailerService } from './mailer.service';
import { WhatsAppClient } from './whatsapp.client';
import { WriterService } from './writer.service';
import { ClassifierService } from './classifier.service';
import { SequencesService } from './sequences.service';

/** Release 2: AI email + WhatsApp outreach, sequences, approvals, reply classification, A/B tests. */
@Module({
  imports: [BullModule.registerQueue({ name: OUTREACH_QUEUE })],
  controllers: [OutreachController, OutreachPublicController],
  providers: [OutreachEngine, OutreachProcessor, InboxService, MailerService, WhatsAppClient, WriterService, ClassifierService, SequencesService],
  exports: [SequencesService, MailerService],
})
export class OutreachModule {}
